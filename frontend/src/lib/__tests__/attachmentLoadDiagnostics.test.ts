// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@capacitor/core", () => ({
  CapacitorHttp: { request: vi.fn() },
}));

vi.mock("@/lib/toast", () => ({
  toast: { error: vi.fn() },
}));

import {
  _resetAttachmentLoadDiagnosticsForTests,
  installAttachmentLoadDiagnostics,
  recordSlowAttachmentImage,
  rememberAttachmentResourceEntries,
} from "@/lib/attachmentLoadDiagnostics";
import { _resetClientErrorLogsForTests, getClientErrorLogs } from "@/lib/clientErrorLog";
import { primeNoteAttachmentAccess } from "@/lib/noteAttachmentAccessPriming";
import { resetAttachmentAccessStateForTests } from "@/lib/noteAttachmentAccessBridge";

const NOTE = "5a7d3c1e-7f00-4c4b-9a52-0d6c2f1b9e11";
const ATTACHMENT = "123e4567-e89b-42d3-a456-426614174216";
const SECRET_SIG = "sig-value-that-must-not-be-logged";
const TOKEN = "jwt-token-that-must-not-be-logged";
const SIGNED = `http://localhost:3000/api/attachments/${ATTACHMENT}?exp=2000000000&sig=${SECRET_SIG}&scope=v2.scope`;

function entry(name: string, startTime: number, phases: { queued: number; ttfb: number; download: number }, extra: Partial<PerformanceResourceTiming> = {}) {
  const requestStart = startTime + phases.queued;
  const responseStart = requestStart + phases.ttfb;
  return {
    entryType: "resource",
    name,
    startTime,
    requestStart,
    responseStart,
    responseEnd: responseStart + phases.download,
    encodedBodySize: 1_200_000,
    decodedBodySize: 1_200_000,
    transferSize: 1_200_300,
    nextHopProtocol: "http/1.1",
    responseStatus: 200,
    ...extra,
  } as unknown as PerformanceResourceTiming;
}

function diagnostics() {
  return getClientErrorLogs().filter((log) => log.module === "attachment-diagnostics");
}

describe("attachmentLoadDiagnostics", () => {
  let clock = 0;

  beforeEach(() => {
    vi.useFakeTimers();
    clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    localStorage.clear();
    _resetClientErrorLogsForTests();
    _resetAttachmentLoadDiagnosticsForTests();
    resetAttachmentAccessStateForTests();
    window.history.replaceState({}, "", "/notes/test");
    installAttachmentLoadDiagnostics();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("records where a slow body image spent its time without the signed URL or ids", () => {
    rememberAttachmentResourceEntries([
      entry(`http://localhost:3000/api/notes/${NOTE}`, 100, { queued: 5, ttfb: 40, download: 10 }),
      entry(`http://localhost:3000/api/attachments/access/urls?noteId=${NOTE}`, 150, { queued: 3, ttfb: 30, download: 2 }),
      entry(`http://localhost:3000/api/attachments/223e4567-e89b-42d3-a456-426614174217?exp=1&sig=other`, 300, { queued: 2, ttfb: 30, download: 6_000 }),
      entry(SIGNED, 400, { queued: 2_500, ttfb: 50, download: 4_000 }),
    ]);
    clock = 7_000;

    recordSlowAttachmentImage({ noteId: NOTE, attachmentId: ATTACHMENT, renderSrc: SIGNED, shownAt: 200, outcome: "load" });
    expect(diagnostics()).toHaveLength(0);
    vi.advanceTimersByTime(5_000);

    const [log] = diagnostics();
    expect(log).toMatchObject({ level: "warn", message: "正文图片显示慢", errorCode: "image-slow", httpStatus: 200 });
    const details = JSON.parse(log.details);
    expect(details).toMatchObject({
      note: NOTE.slice(0, 8),
      attachment: ATTACHMENT.slice(0, 8),
      shownToDoneMs: 6_800,
      image: { startMs: 200, queuedMs: 2_500, ttfbMs: 50, downloadMs: 4_000, status: 200, protocol: "http/1.1" },
      access: { startMs: -50, ttfbMs: 30 },
      noteGet: { startMs: -100 },
      decodeMs: 50,
      concurrentAttachmentDownloads: { count: 1, bytes: 1_200_000 },
    });
    const serialized = JSON.stringify(getClientErrorLogs());
    expect(serialized).not.toContain(SECRET_SIG);
    expect(serialized).not.toContain("sig=");
    expect(serialized).not.toContain(NOTE);
    expect(serialized).not.toContain(ATTACHMENT);
  });

  it("does not record fast images or lazy images that only start when scrolled into view", () => {
    rememberAttachmentResourceEntries([
      entry(`http://localhost:3000/api/attachments/access/urls?noteId=${NOTE}`, 150, { queued: 3, ttfb: 30, download: 2 }),
      entry(SIGNED, 20_000, { queued: 5, ttfb: 40, download: 300 }),
    ]);
    clock = 20_400;

    recordSlowAttachmentImage({ noteId: NOTE, attachmentId: ATTACHMENT, renderSrc: SIGNED, shownAt: 200, outcome: "load" });
    vi.advanceTimersByTime(10_000);

    expect(diagnostics()).toHaveLength(0);
  });

  it("records an image that waited for a slow access response, once per note per minute", () => {
    rememberAttachmentResourceEntries([
      entry(`http://localhost:3000/api/attachments/access/urls?noteId=${NOTE}`, 150, { queued: 3, ttfb: 9_000, download: 2 }),
      entry(SIGNED, 9_200, { queued: 5, ttfb: 40, download: 300 }),
    ]);
    clock = 9_600;

    recordSlowAttachmentImage({ noteId: NOTE, attachmentId: ATTACHMENT, renderSrc: SIGNED, shownAt: 200, outcome: "load" });
    recordSlowAttachmentImage({ noteId: NOTE, attachmentId: ATTACHMENT, renderSrc: SIGNED, shownAt: 200, outcome: "error" });
    vi.advanceTimersByTime(5_000);

    expect(diagnostics()).toHaveLength(1);
    expect(JSON.parse(diagnostics()[0].details).access).toMatchObject({ ttfbMs: 9_000 });
  });

  it("records why an access request ended when it times out, without the token", async () => {
    const fetchImpl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("signal is aborted without reason", "AbortError")));
    }));

    const pending = primeNoteAttachmentAccess(NOTE, "http://localhost:3000/api", { token: TOKEN, fetchImpl, timeoutMs: 2_500 });
    const settled = pending.catch((error: unknown) => error);
    clock = 2_500;
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await settled).toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(5_000);

    const [log] = diagnostics();
    expect(log).toMatchObject({ message: "正文图片授权请求超过 2500ms 被取消", errorCode: "timeout" });
    expect(JSON.parse(log.details)).toMatchObject({ note: NOTE.slice(0, 8), reason: "timeout", elapsedMs: 2_500, timeoutMs: 2_500 });
    expect(JSON.stringify(getClientErrorLogs())).not.toContain(TOKEN);
  });

  it("can be switched off and stays silent on entries that never installed it", () => {
    const slow = () => {
      rememberAttachmentResourceEntries([entry(SIGNED, 400, { queued: 2_500, ttfb: 50, download: 4_000 })]);
      clock = 7_000;
      recordSlowAttachmentImage({ noteId: NOTE, attachmentId: ATTACHMENT, renderSrc: SIGNED, shownAt: 200, outcome: "error" });
      vi.advanceTimersByTime(5_000);
    };

    localStorage.setItem("nowen-attachment-diagnostics", "off");
    slow();
    expect(diagnostics()).toHaveLength(0);

    localStorage.clear();
    _resetAttachmentLoadDiagnosticsForTests();
    slow();
    expect(diagnostics()).toHaveLength(0);
  });
});
