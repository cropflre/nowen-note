import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { NoteEditorHandle, NoteEditorUpdatePayload } from "@/components/editors/types";
import { api } from "@/lib/api";
import type { SharedNoteContent } from "@/types";

const RETRY_MS = 2_000;
const MAX_RETRY_MS = 30_000;
/** 连接断在半路时浏览器不会报错，等这么久就当没送到。 */
const SAVE_TIMEOUT_MS = 60_000;
/** 关页面后还能送完的请求，浏览器只允许 64 KB。 */
const LEAVING_BYTES = 60_000;

/** 访客改的内容：笔记是标题和正文，思维导图是标题和图。 */
export type GuestEdit = NoteEditorUpdatePayload & { mindmapData?: string };

/** 没存上的原因：服务器给的代码和说明。 */
export interface GuestSaveProblem {
  code?: string;
  message?: string;
  /** 网络或服务器暂时不通，会自己重试。 */
  temporary?: boolean;
}

export interface GuestSave {
  status: "idle" | "saving" | "saved" | "error";
  /** 重试期间保留着，存上才清掉。 */
  problem?: GuestSaveProblem;
}

/** 访问密码的验证过期了，要重新输入。 */
export function needsSharePassword(code: string | undefined): boolean {
  return code === "SHARE_ACCESS_TOKEN_INVALID" || code === "SHARE_PASSWORD_REQUIRED";
}

interface GuestNoteEditingOptions {
  shareToken: string;
  accessToken: string | null;
  guestName: string;
  /** 服务器上确认过的内容，下一次保存以它为准；setContent 会同步更新它。 */
  contentRef: RefObject<SharedNoteContent | null>;
  setContent: (content: SharedNoteContent) => void;
  /** 存上了。othersChanged：期间别人也改过这篇笔记，页面上看到的不全是最新的。 */
  onSaved: (othersChanged: boolean) => void;
}

/** 只带改过的部分和动手时它们的样子，服务器据此分辨别人有没有改同一处；没有改动返回 null。 */
function changesSince(base: SharedNoteContent, edit: GuestEdit) {
  const titleChanged = edit.title !== base.title;
  if (edit.mindmapData !== undefined) {
    return titleChanged || edit.mindmapData !== base.mindmapData
      ? { title: edit.title, mindmapData: edit.mindmapData, expectedUpdatedAt: base.updatedAt }
      : null;
  }
  const contentChanged = edit.content !== undefined && edit.content !== base.content;
  if (!titleChanged && !contentChanged) return null;
  return {
    version: base.version,
    ...(titleChanged ? { title: edit.title, baseTitle: base.title } : {}),
    ...(contentChanged ? {
      content: edit.content,
      contentText: edit.contentText,
      contentFormat: base.contentFormat || "tiptap-json",
      contentRevision: base.contentRevision,
    } : {}),
  };
}

/**
 * 访客写的内容：同一时间只发一个保存请求，没存上的留在页面里重试，离开前把最后几个字交出去。
 */
export function useGuestNoteEditing(options: GuestNoteEditingOptions) {
  const latest = useRef(options);
  latest.current = options;
  const { accessToken } = options;
  const editorRef = useRef<NoteEditorHandle | null>(null);
  const [save, setSave] = useState<GuestSave>({ status: "idle" });
  const [loading, setLoading] = useState(false);
  /** 每次载入最新内容换一个编辑器；旧编辑器拆下来时交出的字属于已经放弃的内容。 */
  const [session, setSession] = useState(0);
  const sessionRef = useRef(0);
  /** 已经发出、还不知道结果的一份；没等到回应时它可能已经存下了。 */
  const sending = useRef<GuestEdit | null>(null);
  /** 之后又写的，等上一份有结果再发。 */
  const next = useRef<GuestEdit | null>(null);
  const running = useRef<Promise<void> | null>(null);
  const retry = useRef<{ timer?: ReturnType<typeof setTimeout>; delay: number }>({ delay: RETRY_MS });
  /** 上一次没存上；stopped 表示原样再发也不会成功，等用户处理。 */
  const failed = useRef(false);
  const stopped = useRef(false);
  const paused = useRef(false);
  const leaving = useRef(false);
  /** 用关掉页面也能送完的方式发出的那一份。 */
  const sentOnLeave = useRef<GuestEdit | null>(null);

  const deliver = useCallback(async (edit: GuestEdit) => {
    const { shareToken, accessToken: token, guestName, contentRef, setContent, onSaved } = latest.current;
    const base = contentRef.current;
    const changes = base && changesSince(base, edit);
    if (!base || !changes) return;
    setSave((shown) => ({ ...shown, status: "saving" }));
    const data = { ...changes, guestName: guestName.trim() };
    const keepalive = (leaving.current || document.visibilityState === "hidden")
      && new Blob([JSON.stringify(data)]).size < LEAVING_BYTES;
    sentOnLeave.current = keepalive ? edit : null;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), SAVE_TIMEOUT_MS);
    let result: Awaited<ReturnType<typeof api.updateSharedContent>>;
    try {
      result = await api.updateSharedContent(
        shareToken, data, token || undefined, base.permission === "edit_auth", { keepalive, signal: timeout.signal },
      );
    } finally {
      clearTimeout(timer);
    }
    if (edit.mindmapData !== undefined) {
      setContent({ ...base, title: edit.title, mindmapData: edit.mindmapData, updatedAt: result.updatedAt });
      onSaved(false);
      return;
    }
    const saved: SharedNoteContent = {
      ...base,
      title: edit.title,
      // 只存了标题时，正文编号要保持动手改时的样子：别人可能刚改过正文，不能当成自己看过了。
      ...("content" in changes ? {
        content: edit.content!, contentText: edit.contentText ?? "", contentRevision: result.contentRevision,
      } : {}),
      version: result.version,
      updatedAt: result.updatedAt,
      isLocked: 0,
    };
    editorRef.current?.acknowledgeSave?.({
      noteId: base.noteId || shareToken,
      version: result.version,
      content: saved.content,
      saveGeneration: edit._saveGeneration ?? 0,
      preserveLocalEditor: false,
    });
    setContent(saved);
    onSaved(result.version > (base.version ?? 0) + 1);
  }, []);

  const send = useCallback(() => {
    if (running.current || paused.current || !(sending.current || next.current)) return;
    clearTimeout(retry.current.timer);
    stopped.current = false;
    const run = async () => {
      try {
        while (sending.current || next.current) {
          // 没等到回应的先原样重发：它可能已经存下了，直接发后来写的会被当成和别人冲突。
          if (!sending.current) {
            sending.current = next.current;
            next.current = null;
          }
          const edit = sending.current!;
          try {
            await deliver(edit);
          } catch (cause) {
            const { code, status, message } = (cause ?? {}) as { code?: string; status?: number; message?: string };
            const temporary = !status || [408, 425, 429].includes(status) || status >= 500;
            failed.current = true;
            if (temporary) {
              retry.current.timer = setTimeout(send, retry.current.delay);
              retry.current.delay = Math.min(retry.current.delay * 2, MAX_RETRY_MS);
            } else {
              const newer = next.current;
              next.current = { ...edit, ...newer };
              sending.current = null;
              // 内容本身有问题的（例如图片还没处理好），改一改就能存上，继续跟着输入重试。
              const fixable = [400, 413, 422].includes(status!);
              if (fixable && newer) continue;
              stopped.current = !fixable;
            }
            const { contentRef, setContent } = latest.current;
            if (code === "NOTE_LOCKED" && contentRef.current) setContent({ ...contentRef.current, isLocked: 1 });
            setSave({ status: "error", problem: { code, message, temporary } });
            return;
          }
          sending.current = null;
          failed.current = false;
          retry.current.delay = RETRY_MS;
        }
        setSave({ status: "saved" });
      } finally {
        running.current = null;
      }
    };
    running.current = run();
  }, [deliver]);

  const onUpdate = useCallback((edit: GuestEdit) => {
    if (session !== sessionRef.current) return;
    next.current = { ...sending.current, ...next.current, ...edit };
    if (!stopped.current) send();
  }, [send, session]);

  /** 载入服务器上的最新内容。还有没存上的内容时先问一声；不载入返回 null，载不到时抛出原因。 */
  const loadLatest = useCallback(async (confirmDiscard: () => Promise<boolean>): Promise<SharedNoteContent | null> => {
    setLoading(true);
    editorRef.current?.flushSave?.();
    try {
      await running.current;
      if ((sending.current || next.current) && !(await confirmDiscard())) return null;
      paused.current = true;
      clearTimeout(retry.current.timer);
      await running.current;
      const { shareToken, accessToken: token, setContent } = latest.current;
      const content = await api.getSharedContent(shareToken, token || undefined);
      sending.current = null;
      next.current = null;
      failed.current = false;
      stopped.current = false;
      retry.current.delay = RETRY_MS;
      sessionRef.current += 1;
      setSession(sessionRef.current);
      setContent(content);
      setSave({ status: "idle" });
      return content;
    } finally {
      paused.current = false;
      setLoading(false);
      if (!stopped.current) send();
    }
  }, [send]);

  const reportProblem = useCallback((problem: GuestSaveProblem) => setSave({ status: "error", problem }), []);
  const isSaving = useCallback(() => running.current !== null, []);

  useEffect(() => {
    const retrying = retry.current;
    const flush = () => {
      leaving.current = true;
      try {
        editorRef.current?.flushSave?.();
        if (!stopped.current) send();
      } finally {
        leaving.current = false;
      }
    };
    const onVisibilityChange = () => { if (document.visibilityState === "hidden") flush(); };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      flush();
      if (!sending.current && !next.current) return;
      // 送不到的才拦：上一次没存上、前一个请求还没回来，或内容太大。
      const onItsWay = !next.current && sentOnLeave.current === sending.current;
      if (onItsWay && !failed.current && navigator.onLine) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const onOnline = () => { if (!stopped.current) send(); };
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", flush);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearTimeout(retrying.timer);
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [send]);

  // 重新输入访问密码后，接着把没存上的内容存好。
  useEffect(() => { if (failed.current) send(); }, [accessToken, send]);

  // 在另一个标签页重新登录后也一样。
  const needsLogin = save.problem?.code === "LOGIN_REQUIRED";
  useEffect(() => {
    if (!needsLogin) return;
    const onStorage = (event: StorageEvent) => { if (event.key === "nowen-token" && event.newValue) send(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", send);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", send);
    };
  }, [needsLogin, send]);

  useEffect(() => {
    if (save.status !== "saved") return;
    const timer = setTimeout(() => setSave({ status: "idle" }), 2_000);
    return () => clearTimeout(timer);
  }, [save]);

  return { editorRef, save, loading, session, onUpdate, retrySave: send, loadLatest, reportProblem, isSaving };
}
