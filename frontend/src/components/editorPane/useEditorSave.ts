import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { NoteEditorUpdatePayload, NoteEditorHandle } from "@/components/editors/types";
import type { useAppActions, SyncStatus } from "@/store/AppContext";
import { api } from "@/lib/api";
import { confirmMediaNotePersistence } from "@/lib/mediaInsertionCommit";
import { fetchNoteSyncReceipt, hasNativeSyncLocalAdminAdapter, triggerSyncNow } from "@/lib/syncLocalApi";
import { isMobileSyncEnabled, type MobileSyncAppliedDetail } from "@/lib/mobileSyncStatus";
import { applyEditorUpdateToNote } from "@/lib/editorSplitMirror";
import type { Note } from "@/types";
import { toast } from "@/lib/toast";
import { emitEditorEvent } from "@/lib/editorPluginRegistry";
import type { EditorMode } from "@/lib/editorMode";
import { putWithReconcile, makeFetchLatestNoteVersion, is409Error, isAborted } from "@/lib/optimisticLockApi";
import { getYjsProvider } from "@/lib/yjsProvider";
import { enqueue as enqueueOfflineMutation, getQueue, isWaitingForCreate, subscribe as subscribeOfflineQueue } from "@/lib/offlineQueue";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import {
  discardSupersededNoteUpdates,
  getQueuedNoteUpdates,
  hasPendingNoteSyncConflict,
  isServerBodyUntouched,
  preserveNoteSyncConflictSnapshot,
} from "@/lib/noteSyncSafety";
import { sameNoteBody } from "@/lib/noteBody";
import { isUnconfirmedSave } from "@/lib/noteSaves";
import { saveDraft, clearDraft } from "@/lib/draftStorage";
import { isDeviceStorageFull } from "@/lib/deviceStorage";
import { getLocalRepository } from "@/lib/localRepository";
import { isCurrentlyOffline } from "@/lib/offlineRead";
import { getServerNote } from "@/lib/serverNote";
import { describeUnsentEdit } from "@/lib/unsentEdits";
import { reportTransientNoteImageSource, stabilizeNoteContentForPersistence } from "@/lib/noteContentPersistence";
import {
  baselineAfterSave,
  resolveConfirmedTiptapContent,
  shouldSkipUnchangedTitleOnlyUpdate,
  type EditorCleanBaseline,
} from "@/lib/editorSyncGuards";
import type { TFunction } from "i18next";
import type * as Y from "yjs";
import { getCurrentEditorSnapshot } from "./editorSnapshot";

/** 手机本机库写不进去时，隔这么久再存一次。 */
const LOCAL_RETRY_MS = 10_000;

/** 手动同步等协同修改送达，最多等这么久。 */
const COLLAB_DELIVERY_LIMIT_MS = 10_000;

interface UnsentEdit {
  title: string;
  /** 改标题之前的标题，见 titleBase。 */
  baseTitle?: string;
  content?: string;
  contentText?: string;
}

/** 没能送到服务器的修改留在它那个账号（scope）的待发队列里，恢复后自动送出。没有正文时只送标题。 */
function keepForRetry(
  note: Note,
  version: number,
  { title, baseTitle, content, contentText }: UnsentEdit,
  { scope, sent = true }: { scope: string; sent?: boolean },
): void {
  try {
    enqueueOfflineMutation({
      type: "updateNote",
      noteId: note.id,
      url: `/notes/${note.id}`,
      method: "PUT",
      body: {
        title,
        ...(baseTitle === undefined ? {} : { baseTitle }),
        ...(content === undefined ? {} : { content, contentText }),
        contentFormat: note.contentFormat,
        version,
      },
    }, { sent, scope });
    if (content !== undefined) confirmMediaNotePersistence(note.id, content, "queued");
  } catch (error) {
    console.warn("[EditorPane] enqueue offline fallback failed:", error);
  }
}

const unsentItem = (noteId: string) => getQueue().find((item) => item.noteId === noteId);

interface EditorSaveOptions {
  activeNoteId: string | null;
  activeNoteRef: React.MutableRefObject<Note | null>;
  viewLockedIdsRef: React.MutableRefObject<Set<string>>;
  actions: ReturnType<typeof useAppActions>;
  editorModeRef: React.MutableRefObject<EditorMode>;
  flagEditing: () => void;
  editorHandleRef: React.MutableRefObject<NoteEditorHandle | null>;
  savedTimerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
  saveInflightRef: React.MutableRefObject<Promise<void> | null>;
  handleUpdateRef: React.MutableRefObject<((data: NoteEditorUpdatePayload) => Promise<void>) | null>;
  syncStatus?: SyncStatus;
  getSyncStatus?: () => SyncStatus;
  t: TFunction;
  reconcileActiveNoteFromStore: (reason: string, resolved?: MobileSyncAppliedDetail["resolvedNote"]) => Promise<void>;
  /** 编辑器绑定的协同文档；为空时正文走 REST 保存。 */
  collabYDocRef: React.MutableRefObject<Y.Doc | null>;
  /** 存下的正文在编辑器里的样子，见 hasUnsavedEditorChanges。 */
  cleanBaselineRef: React.MutableRefObject<EditorCleanBaseline | null>;
}

export function useEditorSave({
  activeNoteId,
  activeNoteRef,
  viewLockedIdsRef,
  actions,
  editorModeRef,
  flagEditing,
  editorHandleRef,
  savedTimerRef,
  saveInflightRef,
  handleUpdateRef,
  syncStatus,
  getSyncStatus,
  t,
  reconcileActiveNoteFromStore,
  collabYDocRef,
  cleanBaselineRef,
}: EditorSaveOptions) {
  // 编辑器拆下来时还会交出最后几个字，那时笔记可能已经关掉。
  const openedNoteRef = useRef(activeNoteRef.current);
  if (activeNoteRef.current) openedNoteRef.current = activeNoteRef.current;
  const closedRef = useRef(false);
  // 要赶在编辑器拆下来之前记下，所以用布局阶段的清理。
  useLayoutEffect(() => {
    closedRef.current = false;
    return () => {
      closedRef.current = true;
      // 同步状态是全局的，这里的计时到点时显示的已经是别的笔记。
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    };
  }, [savedTimerRef]);
  const [scope] = useState(getOfflineQueueStorageKey);
  /** 这篇还开在这个编辑区里。离开以后才回来的结果不能再动页面和它的同步状态。 */
  const isOpen = useCallback((noteId: string) => !closedRef.current && activeNoteRef.current?.id === noteId, [activeNoteRef]);

  // 手机的保存先进本机库。写不进去时文字还在编辑器和草稿里，隔一会儿带上最新内容再存，不用等用户再打字。
  const localRetryRef = useRef<{ noteId: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const stopLocalRetry = useCallback(() => {
    if (localRetryRef.current) clearTimeout(localRetryRef.current.timer);
    localRetryRef.current = null;
  }, []);
  useEffect(() => stopLocalRetry, [activeNoteId, stopLocalRetry]);
  const retryLocalSave = useCallback((noteId: string, error: unknown) => {
    if (isDeviceStorageFull(error) && localRetryRef.current?.noteId !== noteId) toast.error(t("editor.saveStorageFull"), 8000);
    if (localRetryRef.current) clearTimeout(localRetryRef.current.timer);
    localRetryRef.current = { noteId, timer: setTimeout(() => {
      const note = activeNoteRef.current;
      const snapshot = getCurrentEditorSnapshot(editorHandleRef);
      if (note?.id !== noteId || !snapshot) return;
      void handleUpdateRef.current?.({ title: snapshot.title ?? note.title, content: snapshot.content, contentText: snapshot.contentText, _noteId: noteId });
    }, LOCAL_RETRY_MS) };
  }, [activeNoteRef, editorHandleRef, handleUpdateRef, t]);

  const handleUpdate = useCallback(async (data: NoteEditorUpdatePayload) => {
    const closedNote = activeNoteRef.current ? null : openedNoteRef.current;
    const currentNote = closedNote && closedNote.id === data._noteId ? closedNote : activeNoteRef.current;
    if (!currentNote || currentNote.isLocked || viewLockedIdsRef.current.has(currentNote.id)) return;


    if (typeof data.content === "string") {
      try {
        const content = stabilizeNoteContentForPersistence(data.content, currentNote.contentFormat);
        if (content !== data.content) data = { ...data, content };
      } catch (error) {
        reportTransientNoteImageSource(error, {
          operation: "handleEditorUpdate",
          noteId: currentNote.id,
        });
        return;
      }
    }

    // P0: 如果调度时的 noteId 与当前 activeNote 不一致，说明已切换笔记，跳过保存
    if (data._noteId && data._noteId !== currentNote.id) {
      console.warn("[handleUpdate] noteId mismatch, skipping save", { scheduled: data._noteId, current: currentNote.id });
      return;
    }

    if (shouldSkipUnchangedTitleOnlyUpdate(currentNote.title, data)) {
      return;
    }

    // Keep the app state on the editor's latest local snapshot. The duplicate split pane uses
    // this state as its live read-only mirror, and a remounted primary editor must never
    // initialize from the last server acknowledgement while a newer save is still in flight.
    const localNote = applyEditorUpdateToNote(currentNote, data);
    if (localNote !== currentNote) {
      if (!closedNote) activeNoteRef.current = localNote;
      actions.updateActiveNote(localNote);
    }

    // P0: 空内容防护已移至后端（notes.ts suspicious_empty_update 拦截）。
    // 前端不拦截空内容保存，因为：
    //   1. Tiptap 空文档 JSON 不是空字符串，前端 guard 实际上不拦截 RTE 模式
    //   2. Markdown 空文档是空字符串，前端 guard 会错误拦截用户主动清空
    //   3. 后端 guard 同时检查 content 和 contentText，更准确

    if (data.content !== undefined) {
      emitEditorEvent("before.save", { noteId: currentNote.id, content: data.content, contentText: data.contentText || "" });
      try {
        saveDraft({
          noteId: currentNote.id,
          editorMode: editorModeRef.current,
          ...(currentNote.contentFormat === "plaintext" ? { contentFormat: "plaintext" as const } : {}),
          content: data.content,
          contentText: data.contentText || "",
          title: data.title,
          baseVersion: currentNote.version,
          savedAt: Date.now(),
        });
      } catch { /* 本地存储不可用时继续保存 */ }
    }

    // 协同写回正文会推进版本号而不通知编辑器；带上改之前的标题，才不会把自己的正文误判成别人的改动。
    const titleBase = data.content === undefined && collabYDocRef.current ? currentNote.title : undefined;

    // 退出登录先清掉令牌，再拆编辑区。这时交出来的字属于原来的账号，不能用现在的身份送出去。
    if (scope !== getOfflineQueueStorageKey()) {
      if (!getLocalRepository()) keepForRetry(currentNote, currentNote.version, { ...data, baseTitle: titleBase }, { scope, sent: false });
      return;
    }

    if (isOpen(currentNote.id)) {
      try { flagEditing(); } catch {}
      actions.setSyncStatus("saving");
    }

    // 重试时若有更新的编辑器快照，优先提交该快照。
    let attemptCount = 0;
    let lastSentData: { content?: string; contentText?: string; title: string } = data;
    const sendOnce = (version: number) => {
      attemptCount++;
      let effectiveData = data;
      if (data.content !== undefined && attemptCount > 1) {
        try {
          const snap = editorHandleRef.current?.getSnapshot?.();
          if (snap && typeof snap.content === "string") {
            effectiveData = {
              title: data.title,
              content: snap.content,
              contentText: snap.contentText,
            };
          }
        } catch {
          // 编辑器可能已经卸载，沿用本次提交的数据。
        }
      }
      lastSentData = effectiveData;
      const payload: any = { title: effectiveData.title, version };
      if (titleBase !== undefined) payload.baseTitle = titleBase;
      payload.writeSource = "live-autosave";
      payload.contentFormat = currentNote.contentFormat;
      if (effectiveData.content !== undefined) payload.content = effectiveData.content;
      if (effectiveData.contentText !== undefined) payload.contentText = effectiveData.contentText;
      return api.updateNote(currentNote.id, payload);
    };

    const inflight = (async () => {
      try {
        let updated;
        if (data.content !== undefined) {
          try {
            updated = await sendOnce(currentNote.version);
          } catch (err: any) {
            // 正文冲突时保留本地草稿，不能用新版本号静默覆盖远端。
            if (!is409Error(err)) throw err;
            if (activeNoteRef.current?.id !== currentNote.id) return;
            let latestVersion = typeof err?.currentVersion === "number" ? err.currentVersion : undefined;
            try {
              const fresh = await getServerNote(currentNote.id);
              latestVersion = fresh.version;
              actions.updateNoteInList({
                id: fresh.id,
                title: fresh.title,
                contentText: fresh.contentText,
                updatedAt: fresh.updatedAt,
                version: fresh.version,
              } as any);
            } catch {
              // 刷新失败时仍用已知版本保留下方的本地草稿。
            }
            const snap = getCurrentEditorSnapshot(editorHandleRef);
            if (snap) {
              try {
                saveDraft({
                  noteId: currentNote.id,
                  editorMode: editorModeRef.current,
                  ...(currentNote.contentFormat === "plaintext" ? { contentFormat: "plaintext" as const } : {}),
                  content: snap.content,
                  contentText: snap.contentText,
                  title: data.title,
                  baseVersion: latestVersion ?? currentNote.version,
                  savedAt: Date.now(),
                });
              } catch { /* ignore */ }
            }
            if (isOpen(currentNote.id)) actions.setSyncStatus("error");
            return;
          }
        } else {
          updated = await putWithReconcile({
            initialVersion: currentNote.version,
            send: sendOnce,
            fetchLatestVersion: makeFetchLatestNoteVersion(currentNote.id),
            onAbort: () => activeNoteRef.current?.id !== currentNote.id,
          });
        }

        stopLocalRetry();
        if (updated && typeof lastSentData.content === "string") {
          const committedContent = typeof updated.content === "string" ? updated.content : lastSentData.content;
          confirmMediaNotePersistence(
            currentNote.id,
            committedContent,
            isUnconfirmedSave(updated) ? "queued" : "saved",
          );
        }

        actions.updateNoteInList({ id: updated.id, title: updated.title, contentText: updated.contentText, updatedAt: updated.updatedAt });
        actions.updateNoteTab({
          id: updated.id,
          title: updated.title,
          updatedAt: updated.updatedAt,
          contentFormat: currentNote.contentFormat,
          isLocked: currentNote.isLocked,
          isTrashed: currentNote.isTrashed,
        });

        // Queued on this device is not confirmed by the server: say so, and keep the draft until it is.
        const confirmed = !isUnconfirmedSave(updated);
        const activeNoteForAck = activeNoteRef.current;
        if (activeNoteForAck && isOpen(updated.id)) {
          // 走协同时只存标题，回来的是服务器那一版的正文，和版本号配套；编辑器里的正文由共享文档管，不受影响。
          let { content: nextContent, contentText: nextContentText } =
            editorHandleRef.current?.isShared?.() && typeof updated.content === "string" ? updated : activeNoteForAck;
          let preserveLocalEditor = false;
          if (lastSentData.content !== undefined) {
            let editorSnap: { content: string; contentText: string } | null = null;
            try {
              const snap = editorHandleRef.current?.getSnapshot?.();
              if (snap && typeof snap.content === "string") editorSnap = snap as any;
            } catch { /* ignore */ }
            const settled = resolveConfirmedTiptapContent({
              serverContent: typeof updated.content === "string" ? updated.content : undefined,
              serverContentText: typeof updated.contentText === "string" ? updated.contentText : undefined,
              sentContent: lastSentData.content,
              sentContentText: lastSentData.contentText,
              editorSnapshot: editorSnap,
              fallbackContentText: activeNoteForAck.contentText,
            });
            nextContent = settled.content;
            nextContentText = settled.contentText;
            preserveLocalEditor = settled.preserveLocalEditor;
          }
          if (data._saveGeneration && lastSentData.content !== undefined) {
            editorHandleRef.current?.acknowledgeSave?.({
              noteId: updated.id,
              version: updated.version,
              content: nextContent,
              saveGeneration: data._saveGeneration,
              preserveLocalEditor,
            });
          }
          cleanBaselineRef.current = baselineAfterSave(
            cleanBaselineRef.current, { id: updated.id, title: data.title, content: nextContent }, lastSentData.content, editorModeRef.current,
          );
          actions.updateActiveNote({
            id: updated.id,
            version: updated.version,
            updatedAt: updated.updatedAt,
            title: data.title,
            content: nextContent,
            contentText: nextContentText,
          });
          if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
          // 正文走协同时，标题存好了不等于正文也送到了。
          const body = collabYDocRef.current ? getYjsProvider(collabYDocRef.current)?.getDurabilityState() : undefined;
          if (!confirmed || body?.dirty) {
            actions.setSyncStatus(confirmed && body?.status !== "local" ? "saving" : "queued");
          } else {
            actions.setSyncStatus("saved");
            actions.setLastSynced(new Date().toISOString());
            savedTimerRef.current = setTimeout(() => actions.setSyncStatus("idle"), 2000);
          }
        }
        if (confirmed) {
          try { clearDraft(currentNote.id); } catch { /* ignore */ }
        }
      } catch (err) {
        if (isAborted(err)) return;
        console.warn("[EditorPane] save failed:", err);

        // 手机不排进网页版队列：那里的内容不经过本机库，会一直留着，还会让别处以为有修改没同步。
        if (getLocalRepository()) {
          if (!isOpen(currentNote.id)) return;
          actions.setSyncStatus("error");
          // 服务器明确拒绝的，重复提交也没用。
          if (typeof (err as { status?: unknown } | null)?.status !== "number") retryLocalSave(currentNote.id, err);
          return;
        }

        // 正文走协同时另有去处，这里只剩标题没送到；离开以后没有编辑器可看，就用刚才送的那一份。
        const { content, contentText } = (editorHandleRef.current?.isShared?.() ? null : getCurrentEditorSnapshot(editorHandleRef)) ?? lastSentData;
        keepForRetry(currentNote, currentNote.version, { title: data.title, baseTitle: titleBase, content, contentText }, { scope });

        if (isOpen(currentNote.id)) actions.setSyncStatus("error");
      }
    })();

    saveInflightRef.current = inflight;
    try {
      await inflight;
    } finally {
      if (saveInflightRef.current === inflight) {
        saveInflightRef.current = null;
      }
    }
  }, [
    actions,
    flagEditing,
    activeNoteRef,
    editorHandleRef,
    editorModeRef,
    saveInflightRef,
    savedTimerRef,
    viewLockedIdsRef,
    collabYDocRef,
    cleanBaselineRef,
    isOpen,
    retryLocalSave,
    scope,
    stopLocalRetry,
  ]);

  useEffect(() => {
    handleUpdateRef.current = handleUpdate;
  }, [handleUpdate, handleUpdateRef]);

  const syncStatusRef = useRef<SyncStatus>(syncStatus ?? "idle");
  syncStatusRef.current = syncStatus ?? "idle";
  const readSyncStatus = useCallback(
    () => (getSyncStatus ? getSyncStatus() : syncStatusRef.current),
    [getSyncStatus],
  );

  // The queue, not the last request, knows whether this note still waits for upload.
  const queuedNoteIdRef = useRef<string | null>(null);
  const shownNoteIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (shownNoteIdRef.current !== activeNoteId) {
      // The status is shared by all notes: at this point it still describes the note that was left.
      shownNoteIdRef.current = activeNoteId;
      queuedNoteIdRef.current = null;
      if (readSyncStatus() !== "idle") actions.setSyncStatus("idle");
    }
    if (!activeNoteId) return;
    const showQueueState = () => {
      const currentStatus = readSyncStatus();
      if (getQueue().some((item) => item.noteId === activeNoteId)) {
        queuedNoteIdRef.current = activeNoteId;
        if (currentStatus === "idle" || currentStatus === "saved") actions.setSyncStatus("queued");
      } else if (queuedNoteIdRef.current === activeNoteId) {
        queuedNoteIdRef.current = null;
        if (currentStatus === "queued") {
          actions.setSyncStatus("idle");
          actions.setLastSynced(new Date().toISOString());
        }
      }
    };
    showQueueState();
    return subscribeOfflineQueue(showQueueState);
  }, [activeNoteId, actions, readSyncStatus]);

  const handleManualSync = useCallback(async () => {
    const currentNote = activeNoteRef.current;
    if (!currentNote || readSyncStatus() === "saving") return;

    if (hasNativeSyncLocalAdminAdapter()) {
      // Native getNote reads SQLite. Never write a stale rendering back against
      // a newer SQLite version just because the user requested a Pull.
      try {
        editorHandleRef.current?.flushSave();
        if (saveInflightRef.current) await saveInflightRef.current;
        if (!isMobileSyncEnabled() || !hasNativeSyncLocalAdminAdapter()) return;
        const [, receipt] = await Promise.all([
          triggerSyncNow(),
          fetchNoteSyncReceipt(currentNote.id).catch(() => null),
        ]);
        if (activeNoteRef.current?.id !== currentNote.id) return;
        if (receipt?.phase === "conflict") toast.warning(t("syncBadge.conflictHint"));
        else toast.info(t("mobileSync.requestingSync"));
        // A previous Apply may have finished before the editor mounted.
        await reconcileActiveNoteFromStore("manual-sync");
      } catch {
        toast.error(t("mobileSync.startFailed"));
      }
      return;
    }

    const collabDoc = collabYDocRef.current;
    if (collabDoc && editorHandleRef.current?.isShared?.()) {
      // 正文由协同送出；再走一遍普通保存，同一段字会写成两份。
      actions.setSyncStatus("saving");
      editorHandleRef.current.flushSave();
      const [delivered] = await Promise.all([getYjsProvider(collabDoc)?.deliver(COLLAB_DELIVERY_LIMIT_MS), saveInflightRef.current]);
      if (!isOpen(currentNote.id)) return;
      actions.setSyncStatus(delivered ? "saved" : "queued");
      if (delivered) actions.setLastSynced(new Date().toISOString());
      else toast.info(t("editor.queued"));
      return;
    }

    // Manual sync must submit what is visible in the editor.
    const snapshot = editorHandleRef.current?.getSnapshot?.();
    editorHandleRef.current?.discardPending?.();
    const title = snapshot?.title ?? currentNote.title;
    const content = snapshot?.content ?? currentNote.content;
    const contentText = snapshot?.contentText ?? currentNote.contentText;

    actions.setSyncStatus("saving");
    let baseVersion = currentNote.version;
    try {
      const queuedBeforeSave = getQueuedNoteUpdates(currentNote.id);
      // GET flushes an active server-side Y.Doc first and gives this explicit save the
      // current optimistic-lock version. If the Y update already arrived, avoid a
      // redundant PUT/version bump; otherwise persist the editor snapshot and align Y.Doc.
      const persisted = await getServerNote(currentNote.id);
      const alreadyPersisted = sameNoteBody(persisted, { title, content, contentFormat: currentNote.contentFormat });
      if (isCurrentlyOffline() || isWaitingForCreate(currentNote.id)) {
        // 读到的只是本机缓存，说明不了服务器收到了什么，不能当成已经存好。
        if (!alreadyPersisted || unsentItem(currentNote.id)) keepForRetry(currentNote, currentNote.version, { title, content, contentText }, { scope });
        const queued = unsentItem(currentNote.id);
        if (queued) await (await import("@/lib/syncEngine")).retryUnsentEdits(queued.id);
        const waiting = unsentItem(currentNote.id);
        if (activeNoteRef.current?.id === currentNote.id) actions.setSyncStatus(waiting ? "queued" : "idle");
        if (waiting) toast.info(describeUnsentEdit(waiting));
        else if (isCurrentlyOffline()) toast.info(t("editor.offline"));
        return;
      }
      // Taking over the server's version number below is only right when nobody else changed the body.
      const changedElsewhere = persisted.version > currentNote.version
        && !isServerBodyUntouched(currentNote.id, currentNote.version, persisted);
      if (!alreadyPersisted && (hasPendingNoteSyncConflict(currentNote.id) || changedElsewhere)) {
        preserveNoteSyncConflictSnapshot(currentNote.id, {
          title,
          content,
          contentText,
          contentFormat: currentNote.contentFormat,
          version: currentNote.version,
        }, currentNote.version, persisted);
        const { syncNow } = await import("@/lib/syncEngine");
        await syncNow({ retryNow: true });
        if (hasPendingNoteSyncConflict(currentNote.id)) {
          if (activeNoteRef.current?.id === currentNote.id) actions.setSyncStatus("queued");
          toast.warning(t("editor.conflictUnresolved"));
        } else {
          if (activeNoteRef.current?.id === currentNote.id) actions.setSyncStatus("idle");
          toast.info(t("editor.conflictCopySaved"));
        }
        return;
      }
      baseVersion = persisted.version;
      const updated = alreadyPersisted
        ? persisted
        : await api.updateNoteConfirmed(currentNote.id, {
          title,
          content,
          contentText,
          contentFormat: currentNote.contentFormat,
          version: persisted.version,
          syncToYjs: true,
          writeSource: "manual-save",
        } as any);
      discardSupersededNoteUpdates(queuedBeforeSave, { title, content, contentText, contentFormat: currentNote.contentFormat }, persisted.version);
      // 请求期间可能又有输入：让编辑器认出服务端返回的正文，别用它覆盖。代次 0 不对应任何自动保存。
      editorHandleRef.current?.acknowledgeSave?.({
        noteId: updated.id,
        version: updated.version,
        content: updated.content,
        saveGeneration: 0,
        preserveLocalEditor: false,
      });
      if (isOpen(updated.id)) {
        activeNoteRef.current = updated;
        cleanBaselineRef.current = baselineAfterSave(cleanBaselineRef.current, updated, content, editorModeRef.current);
      }
      actions.updateActiveNote(updated);
      actions.updateNoteInList({
        id: updated.id,
        title: updated.title,
        contentText: updated.contentText,
        updatedAt: updated.updatedAt,
        version: updated.version,
      });
      actions.updateNoteTab({
        id: updated.id,
        title: updated.title,
        updatedAt: updated.updatedAt,
        contentFormat: updated.contentFormat,
        isLocked: updated.isLocked,
        isTrashed: updated.isTrashed,
      });
      if (!isOpen(updated.id)) return;
      actions.setSyncStatus("saved");
      actions.setLastSynced(new Date().toISOString());
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
      savedTimerRef.current = setTimeout(() => actions.setSyncStatus("idle"), 2000);
    } catch (error) {
      console.warn("[EditorPane] manual sync failed:", error);
      // 编辑器自己的那次保存上面已经取消，内容要留在待发队列里。
      if (!hasPendingNoteSyncConflict(currentNote.id)) keepForRetry(currentNote, baseVersion, { title, content, contentText }, { scope });
      if (isOpen(currentNote.id)) actions.setSyncStatus("error");
    }
  }, [readSyncStatus, actions, t, activeNoteRef, editorHandleRef, saveInflightRef, savedTimerRef, collabYDocRef, cleanBaselineRef, isOpen, scope]);

  return { handleManualSync, handleUpdate };
}
