export interface VersionedSaveResult {
  version: number;
  /**
   * The original note was not committed, but the latest local snapshot was durably
   * preserved in the conflict queue. This is a pending state rather than a transport error.
   */
  __syncPending?: boolean;
}

export interface VersionedSaveEnvelope<TPayload, TResult extends VersionedSaveResult> {
  noteId: string;
  baseVersion: number;
  payload: TPayload;
  result: TResult;
}

interface SaveWaiter<TPayload, TResult extends VersionedSaveResult> {
  resolve: (value: VersionedSaveEnvelope<TPayload, TResult>) => void;
  reject: (reason: unknown) => void;
}

type SaveSender<TResult extends VersionedSaveResult> = (version: number) => Promise<TResult>;

interface PendingBatch<TPayload, TResult extends VersionedSaveResult> {
  payload: TPayload;
  /**
   * Own way of sending exactly this payload, e.g. as a block patch. Dropped once another payload is merged in
   * or the attempt fails; the payload is sent as a whole then.
   */
  send?: SaveSender<TResult>;
  waiters: Array<SaveWaiter<TPayload, TResult>>;
}

interface QueueState<TPayload, TResult extends VersionedSaveResult> {
  confirmedVersion: number;
  sending: PendingBatch<TPayload, TResult> | null;
  pending: PendingBatch<TPayload, TResult> | null;
  running: Promise<void> | null;
}

function tagSaveError(error: unknown, baseVersion: number): Error & {
  code?: string;
  saveBaseVersion?: number;
} {
  const tagged = error instanceof Error ? error : new Error(String(error));
  try {
    if ((tagged as any).saveBaseVersion === undefined) {
      (tagged as any).saveBaseVersion = baseVersion;
    }
  } catch {
    // A non-extensible Error can still be rejected safely.
  }
  return tagged as Error & { code?: string; saveBaseVersion?: number };
}

/**
 * Per-key, latest-only versioned write queue.
 *
 * Different keys may run concurrently. For one key, at most one request is in flight;
 * later payloads are merged into one pending snapshot and use the preceding ACK version.
 */
export class LatestOnlyVersionedSaveQueue<TPayload, TResult extends VersionedSaveResult> {
  private readonly states = new Map<string, QueueState<TPayload, TResult>>();

  constructor(
    private readonly send: (key: string, payload: TPayload, version: number) => Promise<TResult>,
    private readonly mergePayload: (previous: TPayload, next: TPayload) => TPayload = (_previous, next) => next,
  ) {}

  enqueue(input: {
    key: string;
    baseVersion: number;
    payload: TPayload;
    send?: SaveSender<TResult>;
  }): Promise<VersionedSaveEnvelope<TPayload, TResult>> {
    let state = this.states.get(input.key);
    if (!state) {
      state = { confirmedVersion: input.baseVersion, sending: null, pending: null, running: null };
      this.states.set(input.key, state);
    } else if (!state.running && !state.pending) {
      state.confirmedVersion = Math.max(state.confirmedVersion, input.baseVersion);
    }

    return new Promise((resolve, reject) => {
      const waiter: SaveWaiter<TPayload, TResult> = { resolve, reject };
      if (state!.pending) {
        state!.pending.payload = this.mergePayload(state!.pending.payload, input.payload);
        state!.pending.send = undefined;
        state!.pending.waiters.push(waiter);
      } else {
        state!.pending = { payload: input.payload, send: input.send, waiters: [waiter] };
      }
      this.start(input.key, state!);
    });
  }

  getConfirmedVersion(key: string): number | undefined {
    return this.states.get(key)?.confirmedVersion;
  }

  /** What was handed over but not confirmed yet, together with the version it is built on. */
  getUnconfirmed(key: string): { version: number; payload: TPayload } | null {
    const state = this.states.get(key);
    const batches = [state?.sending, state?.pending].filter((batch) => !!batch);
    if (!state || batches.length === 0) return null;
    return {
      version: state.confirmedVersion,
      payload: batches.map((batch) => batch!.payload).reduce(this.mergePayload),
    };
  }

  /** Resolves once nothing handed over for this key is on its way any more, whatever became of it. */
  async whenIdle(key: string): Promise<void> {
    const state = this.states.get(key);
    while (state?.running) await state.running;
  }

  private failedBatches = 0;

  async whenAllIdle(): Promise<void> {
    const before = this.failedBatches;
    while (true) {
      const running = Array.from(this.states.values(), state => state.running).filter(Boolean);
      if (!running.length) {
        if (before !== this.failedBatches) throw new Error("SAVE_NOT_CONFIRMED");
        return;
      }
      await Promise.all(running);
    }
  }

  private start(key: string, state: QueueState<TPayload, TResult>): void {
    if (state.running) return;
    state.running = this.drain(key, state).finally(() => {
      state.running = null;
      if (state.pending) this.start(key, state);
    });
  }

  private readPending(state: QueueState<TPayload, TResult>): PendingBatch<TPayload, TResult> | null {
    return state.pending;
  }

  private rejectBatch(batch: PendingBatch<TPayload, TResult>, error: unknown, baseVersion: number): void {
    this.failedBatches++;
    const tagged = tagSaveError(error, baseVersion);
    for (const waiter of batch.waiters) waiter.reject(tagged);
  }

  private async drain(key: string, state: QueueState<TPayload, TResult>): Promise<void> {
    while (state.pending) {
      const batch = state.pending;
      state.pending = null;
      state.sending = batch;
      const baseVersion = state.confirmedVersion;

      let result: TResult;
      try {
        result = await (batch.send ? batch.send(baseVersion) : this.send(key, batch.payload, baseVersion));
      } catch (error) {
        state.sending = null;
        if (batch.send) {
          // Nothing else may overtake it: put it back in front, now as a whole save.
          const next = this.readPending(state);
          state.pending = next
            ? { payload: this.mergePayload(batch.payload, next.payload), waiters: [...batch.waiters, ...next.waiters] }
            : { payload: batch.payload, waiters: batch.waiters };
          continue;
        }
        this.rejectBatch(batch, error, baseVersion);
        const pending = this.readPending(state);
        if (pending) {
          this.rejectBatch(pending, error, baseVersion);
          state.pending = null;
        }
        return;
      }

      state.sending = null;
      const locallyPreserved = result.__syncPending === true;
      if (!Number.isFinite(result.version) || (!locallyPreserved && result.version <= baseVersion)) {
        const error = new Error("Server did not confirm a newer version") as Error & {
          code?: string;
          saveBaseVersion?: number;
        };
        error.code = "SAVE_NOT_CONFIRMED";
        error.saveBaseVersion = baseVersion;
        this.rejectBatch(batch, error, baseVersion);
        const pending = this.readPending(state);
        if (pending) {
          this.rejectBatch(pending, error, baseVersion);
          state.pending = null;
        }
        return;
      }

      // Pending-conflict responses carry the latest known server revision without
      // acknowledging the local body. Keep the queue rebased while draft cleanup stays off.
      state.confirmedVersion = Math.max(state.confirmedVersion, result.version);
      const pending = this.readPending(state);
      if (pending) {
        pending.waiters.unshift(...batch.waiters);
        continue;
      }

      const envelope: VersionedSaveEnvelope<TPayload, TResult> = {
        noteId: key,
        baseVersion,
        payload: batch.payload,
        result,
      };
      for (const waiter of batch.waiters) waiter.resolve(envelope);
    }
  }
}
