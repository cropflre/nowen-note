import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { hasUnsavedEditorChanges, isFetchedRemoteNoteNewer, isNoteVersionRebase, isRemoteVersionNewer } from "@/lib/editorSyncGuards";
import { replaceSharedText } from "@/lib/textChanges";
import { getCurrentEditorSnapshot } from "../editorPane/editorSnapshot";

const editorPaneSource = readFileSync(
  path.resolve(__dirname, "../EditorPane.tsx"),
  "utf8",
);
const saveSource = readFileSync(path.resolve(__dirname, "../editorPane/useEditorSave.ts"), "utf8");
const noteAiSource = readFileSync(path.resolve(__dirname, "../editorPane/useNoteAI.ts"), "utf8");
const indicatorSource = readFileSync(path.resolve(__dirname, "../editorPane/SyncIndicator.tsx"), "utf8");

const sharedNoteViewSource = readFileSync(
  path.resolve(__dirname, "../SharedNoteView.tsx"),
  "utf8",
);

const markdownEditorSource = readFileSync(
  path.resolve(__dirname, "../MarkdownEditorImpl.tsx"),
  "utf8",
);

const tiptapEditorSource = readFileSync(
  path.resolve(__dirname, "../TiptapEditor.tsx"),
  "utf8",
);

const apiSource = readFileSync(
  path.resolve(__dirname, "../../lib/api/sharing.ts"),
  "utf8",
);

const typesSource = readFileSync(
  path.resolve(__dirname, "../../types/index.ts"),
  "utf8",
);

const zhCnLocale = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../i18n/locales/zh-CN.json"), "utf8"),
);

const enLocale = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../i18n/locales/en.json"), "utf8"),
);

function sourceBetween(source: string, startNeedle: string, endNeedle: string) {
  const start = source.indexOf(startNeedle);
  const end = source.indexOf(endNeedle, start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe("EditorPane save safety", () => {
  it("sends contentFormat with normal editor content saves", () => {
    expect(editorPaneSource).toContain("useEditorSave(");
    const sendOnce = sourceBetween(
      saveSource,
      "const sendOnce = (version: number) => {",
      "return api.updateNote(currentNote.id, payload);",
    );

    expect(sendOnce).toContain("payload.contentFormat = currentNote.contentFormat");
  });

  it("keeps contentFormat in all offline fallback payloads", () => {
    const pageHideFallback = sourceBetween(
      editorPaneSource,
      "const flushToLocal = () => {",
      "const onPageHide = () => flushToLocal();",
    );
    // 自动保存和手动同步失败时都经过这一处放进待发队列。
    const saveFailureFallback = sourceBetween(
      saveSource,
      "function keepForRetry(",
      "console.warn(\"[EditorPane] enqueue offline fallback failed:\"",
    );

    expect(pageHideFallback).toContain("contentFormat: note.contentFormat");
    expect(saveFailureFallback).toContain("contentFormat: note.contentFormat");
    expect(saveSource.match(/enqueueOfflineMutation\(/g)).toHaveLength(1);
    expect(saveSource.match(/\bkeepForRetry\(currentNote, currentNote\.version, /g)).toHaveLength(3);
  });

  it("DCC-004: opening a synced native note requests a refresh without saving the rendering", () => {
    const source = sourceBetween(editorPaneSource, "useEffect(function refreshNativeNoteOnOpen", "const { presenceUsers, isConnected");
    const triggerSyncNow = vi.fn(async () => ({}));
    const run = (activeNote: {id:string} | null, native: boolean, enabled: boolean) =>
      runInNewContext(ts.transpile(source, { target: ts.ScriptTarget.ES2022 }), {
        useEffect: (effect: () => void, deps: unknown[]) => {
          expect(Array.from(deps)).toEqual([activeNote?.id]);
          effect();
        },
        activeNote, triggerSyncNow, hasNativeSyncLocalAdminAdapter: () => native, isMobileSyncEnabled: () => enabled,
      });
    run(null, true, true);
    run({id:"n"}, false, true);
    run({id:"n"}, true, false);
    expect(triggerSyncNow).not.toHaveBeenCalled();
    run({id:"n"}, true, true);
    expect(triggerSyncNow).toHaveBeenCalledTimes(1);
  });

  it("DCC-004: native manual sync flushes pending edits without writing an untouched empty rendering over a newer body", async () => {
    const source = sourceBetween(saveSource, "const handleManualSync = useCallback", "return { handleManualSync, handleUpdate };");
    const old = { id: "n", version: 7, title: "Test", content: "{}", contentText: "", contentFormat: "tiptap-json" };
    const latest = { ...old, version: 12, content: "latest body" };
    const editor = {
      getSnapshot: () => ({ content: '{"type":"doc","content":[{"type":"paragraph"}]}', contentText: "" }),
      discardPending: vi.fn(), flushSave: vi.fn(),
    };
    const api = { getNote: async () => latest, updateNoteConfirmed: vi.fn(async () => latest) };
    const triggerSyncNow = vi.fn(async () => ({ engineRunning: true }));
    const isMobileSyncEnabled = vi.fn(() => true);
    const saveInflightRef: { current: Promise<void> | null } = { current: null };
    const toast = { info: vi.fn(), error: vi.fn(), warning: vi.fn() };
    const fetchNoteSyncReceipt = vi.fn(async () => ({ phase: "conflict" }));
    const run = runInNewContext(ts.transpile(source + "\nhandleManualSync", { target: ts.ScriptTarget.ES2022 }), {
      useCallback: (fn: unknown) => fn, editorModeRef: { current: "tiptap" }, editorHandleRef: { current: editor }, activeNoteRef: { current: old },
      syncStatus: "idle", saveInflightRef, savedTimerRef: { current: null }, collabYDocRef: { current: null }, isOpen: () => true, scope: "account",
      actions: { setActiveNote: vi.fn(), updateNoteTab: vi.fn(), updateNoteInList: vi.fn(), setSyncStatus: vi.fn(), setLastSynced: vi.fn() },
      api, triggerSyncNow, isMobileSyncEnabled, fetchNoteSyncReceipt, hasNativeSyncLocalAdminAdapter: () => true,
      reconcileActiveNoteFromStore: vi.fn(), toast, t: (key: string) => key,
      setTimeout: vi.fn(), clearTimeout: vi.fn(),
    });
    await run();
    expect(api.updateNoteConfirmed).not.toHaveBeenCalled();
    expect(editor.discardPending).not.toHaveBeenCalled();
    expect(editor.flushSave).toHaveBeenCalledOnce();
    expect(triggerSyncNow).toHaveBeenCalledOnce();
    expect(toast.warning).toHaveBeenCalledWith("syncBadge.conflictHint");

    // A pending edit must reach SQLite before Push. Pausing in the meantime
    // still flushes the local edit and must not start a new sync.
    let finish!: () => void;
    editor.flushSave.mockImplementationOnce(() => {
      saveInflightRef.current = new Promise<void>((resolve) => { finish = resolve; });
    });
    const pending = run();
    expect(triggerSyncNow).toHaveBeenCalledOnce();
    isMobileSyncEnabled.mockReturnValue(false);
    finish();
    await pending;
    expect(editor.flushSave).toHaveBeenCalledTimes(2);
    expect(triggerSyncNow).toHaveBeenCalledOnce();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("manually syncs the live editor snapshot with the latest server version", () => {
    const manualSync = sourceBetween(
      saveSource,
      "const handleManualSync = useCallback(async () => {",
      "return { handleManualSync, handleUpdate };",
    );

    expect(manualSync).toContain("editorHandleRef.current?.getSnapshot?.()");
    expect(manualSync).toContain("editorHandleRef.current?.discardPending?.()");
    expect(manualSync).toContain("const persisted = await getServerNote(currentNote.id)");
    expect(manualSync).toContain("api.updateNoteConfirmed(currentNote.id");
    expect(manualSync).toContain("contentFormat: currentNote.contentFormat");
    expect(manualSync).toContain("version: persisted.version");
    expect(manualSync).toContain("syncToYjs: true");
  });

  it("does not replay normalized content with a newer version after a 409", () => {
    const normalizePersist = sourceBetween(
      editorPaneSource,
      "async function normalizeAndPersistOnSwitchRteToMd",
      "const lastActiveIdRef = useRef",
    );

    expect(normalizePersist).not.toContain("putWithReconcile({");
    expect(normalizePersist).toContain("is409Error(err)");
    expect(normalizePersist).toContain("saveDraft({");
  });

  it("does not silently retry AI title writes with latest version after a 409", () => {
    const aiTitle = sourceBetween(
      noteAiSource,
      "const handleAITitle = useCallback(async () => {",
      "const [aiTagsLoading",
    );

    expect(aiTitle).not.toContain("getNoteSlim");
    expect(aiTitle).not.toContain("doUpdate(latest.version)");
    expect(aiTitle).toContain("is409Error");
  });

  it("does not REST-save Markdown document changes while CRDT is enabled", () => {
    const updateListener = sourceBetween(
      markdownEditorSource,
      "const updateListener = EditorView.updateListener.of((update) => {",
      "// MARKDOWN-PREVIEW-MODE-01",
    );
    const emitSave = sourceBetween(
      markdownEditorSource,
      "const emitSave = useCallback(() => {",
      "const scheduleSave = useCallback",
    );

    expect(updateListener).toContain('if (!sharedText.isShared() || /nowen-encrypted/i.test(text))');
    expect(updateListener).toContain("scheduleSave();");
    expect(emitSave).toContain("title !== noteRef.current.title");
  });

  it("skips unchanged title-only editor updates before entering saving state", () => {
    const handleUpdatePrefix = sourceBetween(
      saveSource,
      "const handleUpdate = useCallback(async",
      "actions.setSyncStatus(\"saving\");",
    );

    expect(handleUpdatePrefix).toContain("shouldSkipUnchangedTitleOnlyUpdate");
    expect(handleUpdatePrefix).toContain("return;");
  });

  it("defers standalone title saves until the title input blurs", () => {
    for (const source of [markdownEditorSource, tiptapEditorSource]) {
      const titleInput = sourceBetween(
        source,
        "ref={titleRef}",
        "className=",
      );

      expect(titleInput).toContain("onBlur={handleTitleBlur}");
      expect(titleInput).not.toContain("onChange={handleTitleChange}");
      expect(source).not.toContain("scheduleTitleSave");
    }
  });

  it("wires Markdown split resizing and preview task toggles to the editor", () => {
    expect(markdownEditorSource).toContain("handleSplitResizerPointerDown");
    expect(markdownEditorSource).toContain('role="separator"');
    expect(markdownEditorSource).toContain("sourcePaneWidthPercent");
    expect(markdownEditorSource).toContain("bg-app-hover/70");
    expect(markdownEditorSource).toContain("rounded-full");
    expect(markdownEditorSource).toContain("shadow-sm");
    expect(markdownEditorSource).toContain("handlePreviewTaskCheckboxChange");
    expect(markdownEditorSource).toContain("onTaskCheckboxChange={editable ? handlePreviewTaskCheckboxChange : undefined}");
    expect(markdownEditorSource).toContain("getMarkdownTaskCheckboxChangeAtOffset");
    expect(markdownEditorSource).toContain("posAtCoords");
    expect(markdownEditorSource).toContain("applyMarkdownTaskCheckboxChange");
  });

  it("localizes the Markdown split resize tooltip", () => {
    expect(zhCnLocale.markdown.view.resizeSplit).toBe("拖拽调整分屏宽度");
    expect(enLocale.markdown.view.resizeSplit).toBe("Drag to resize split panes");
  });

  it("keeps remote active-note refresh enabled in CRDT mode", () => {
    const applyRemote = sourceBetween(
      editorPaneSource,
      "async function applyRemoteNoteUpdate",
      "async function checkActiveNoteRemoteVersion",
    );
    const checkRemote = sourceBetween(
      editorPaneSource,
      "async function checkActiveNoteRemoteVersion",
      "const { presenceUsers",
    );

    expect(applyRemote).not.toContain("if (collabYDocRef.current) return;");
    expect(checkRemote).not.toContain("if (!cur || collabYDocRef.current) return;");
    expect(applyRemote).toContain("api.getNote(msg.noteId)");
    expect(applyRemote).toContain("collabSynced");
  });

  it("uses note:list-updated to refresh a stale active note", () => {
    const listUpdated = sourceBetween(
      editorPaneSource,
      "const offListUpdated = realtime.on(\"note:list-updated\"",
      "offListUpdated();",
    );

    expect(listUpdated).toContain("actions.updateNoteInList");
    expect(listUpdated).toContain("actions.updateNoteTab");
    expect(listUpdated).toContain("isRemoteVersionNewer");
    expect(listUpdated).toContain("applyRemoteNoteUpdate");
  });

  it("labels the Android idle save indicator as saved on this device, not synced", () => {
    const indicator = sourceBetween(indicatorSource, "function SyncIndicator(", "</button>");
    // lastSyncedAt is the last local save; on Android it is not a cloud sync time.
    expect(indicator).toMatch(
      /displayStatus === "idle" && \(\s*lastSyncedAt\s*\?\s*<>\{android \? t\("coreUiI18n\.savedOnDevice"\) : t\('editor\.synced'\)\}/,
    );
  });
});

describe("正文走协同时", () => {
  const note = { id: "n", version: 3, title: "标题", content: "第一段\n\n第二段", contentText: "第一段\n\n第二段", contentFormat: "markdown" };

  /** 编辑器显示共享文档里的 text；title 是标题框里的字。 */
  function openShared({ text = note.content, title = note.title, followsNotes = true, shared = true } = {}) {
    const doc = new Y.Doc();
    const body = doc.getText("content");
    body.insert(0, text);
    const calls = {
      updateActiveNote: vi.fn(), deferRemoteReconcile: vi.fn(), recaptureCleanBaseline: vi.fn(), saveDraft: vi.fn(), enqueueOfflineMutation: vi.fn(),
      getNote: vi.fn(),
    };
    const saveInflightRef: { current: Promise<void> | null } = { current: null };
    const syncStatusRef = { current: "saving" };
    const context = {
      activeNoteRef: { current: note }, viewLockedIdsRef: { current: new Set() }, saveInflightRef, syncStatusRef,
      collabYDocRef: { current: doc }, collabSyncedRef: { current: true },
      collabProviderRef: { current: { followsNotes: () => followsNotes, requestResync: vi.fn(), getStatus: () => "synced" } },
      editorHandleRef: { current: { isShared: () => shared, getSnapshot: () => ({ content: body.toString(), contentText: body.toString(), title }) } },
      editorCleanBaselineRef: { current: null }, editorModeRef: { current: "md" },
      lastAutoAppliedRemoteRef: { current: null }, deferredRemoteRef: { current: null }, clearDeferredRemote: vi.fn(),
      actions: { updateActiveNote: calls.updateActiveNote, updateNoteInList: vi.fn(), updateNoteTab: vi.fn(), setLastSynced: vi.fn() },
      api: { getNote: calls.getNote }, normalizeToMarkdown: (content: string) => content,
      hasUnsavedEditorChanges, isFetchedRemoteNoteNewer, isNoteVersionRebase, isRemoteVersionNewer, getCurrentEditorSnapshot, replaceSharedText,
      navigator: { onLine: false }, getLocalRepository: () => null, console: { warn: vi.fn() }, Date, ...calls,
    };
    const run = <T,>(source: string, name: string) =>
      runInNewContext(ts.transpile(`${source}\n${name}`, { target: ts.ScriptTarget.ES2022 }), context) as T;
    const guards = sourceBetween(editorPaneSource, "function hasUnsavedEdits(", "function persistCurrentEditorSnapshotDraft(")
      + sourceBetween(editorPaneSource, "function hasLocalUnsavedChanges(", "/**");
    const receive = run<(message: { noteId: string; version: number }) => Promise<void>>(
      guards + sourceBetween(editorPaneSource, "function getCollabMarkdownSnapshot(", "async function checkActiveNoteRemoteVersion"),
      "applyRemoteNoteUpdate",
    );
    const leavePage = run<() => void>(guards + sourceBetween(editorPaneSource, "const flushToLocal = () => {", "const onPageHide"), "flushToLocal");
    return {
      ...calls, body, saveInflightRef, syncStatusRef, leavePage,
      /** 服务器说这篇有了新的一版。 */
      receive: async (fresh: Partial<typeof note>) => {
        calls.getNote.mockResolvedValue({ ...note, version: 4, ...fresh });
        await receive({ noteId: note.id, version: 4 });
      },
    };
  }

  it("DCC-004: 别处的修改由服务器并进共享文档，页面只换标题和版本，不拿整篇盖掉刚写的字", async () => {
    const page = openShared({ text: "第一段，正在写\n\n第二段" });
    await page.receive({ title: "别处改的标题", content: "第一段\n\n第二段，别处写的" });
    expect(page.body.toString()).toBe("第一段，正在写\n\n第二段");
    expect(page.updateActiveNote).toHaveBeenCalledWith(expect.objectContaining({ title: "别处改的标题", version: 4 }));
    expect(page.deferRemoteReconcile).not.toHaveBeenCalled();
    // 这时编辑器里的字比那一版多，不能记成“没有改过”的样子
    expect(page.recaptureCleanBaseline).not.toHaveBeenCalled();
  });

  it("DCC-004: 正在改的标题先留着，存好以后再换成服务器上的", async () => {
    const typing = openShared({ title: "标题刚改" });
    await typing.receive({ title: "别处改的标题" });
    const saving = openShared();
    saving.saveInflightRef.current = Promise.resolve();
    await saving.receive({ title: "别处改的标题" });
    for (const page of [typing, saving]) {
      expect(page.updateActiveNote).not.toHaveBeenCalled();
      expect(page.deferRemoteReconcile).toHaveBeenCalledTimes(1);
    }
  });

  it("DCC-004: 早先的服务器不会并进共享文档，由页面写进去，只改有差别的地方", async () => {
    const page = openShared({ followsNotes: false });
    const place = Y.createRelativePositionFromTypeIndex(page.body, 2);
    const theirs = "开头多一段\n\n第一段\n\n第二段，别处写的";
    await page.receive({ content: theirs });
    // 还显示着“保存中”，等它结束再换
    expect(page.deferRemoteReconcile).toHaveBeenCalledTimes(1);
    expect(page.body.toString()).toBe(note.content);

    page.syncStatusRef.current = "idle";
    await page.receive({ content: theirs });
    expect(page.body.toString()).toBe(theirs);
    expect(Y.createAbsolutePositionFromRelativePosition(place, page.body.doc!)?.index).toBe("开头多一段\n\n".length + 2);
  });

  it("DCC-004: 断网关掉页面时，共享文档里的正文不再排队送一遍；标题没存好就留作草稿", () => {
    const typed = openShared({ text: "第一段，正在写\n\n第二段" });
    typed.leavePage();
    expect(typed.saveDraft).not.toHaveBeenCalled();
    expect(typed.enqueueOfflineMutation).not.toHaveBeenCalled();

    const renamed = openShared({ title: "标题刚改" });
    renamed.leavePage();
    expect(renamed.saveDraft).toHaveBeenCalledWith(expect.objectContaining({ title: "标题刚改" }));
    expect(renamed.enqueueOfflineMutation).not.toHaveBeenCalled();

    const plain = openShared({ text: "第一段，正在写\n\n第二段", title: "标题刚改", shared: false });
    plain.leavePage();
    expect(plain.saveDraft).toHaveBeenCalledWith(expect.objectContaining({ title: "标题刚改" }));
    expect(plain.enqueueOfflineMutation.mock.calls[0][0].body).toMatchObject({ title: "标题刚改", content: "第一段，正在写\n\n第二段", version: 3 });
  });
});

describe("shared editing save safety", () => {
  it("preserves contentFormat across shared editing types and payloads", () => {
    const sharedContentType = sourceBetween(
      typesSource,
      "export interface SharedNoteContent",
      "// 版本历史",
    );
    const apiUpdateSharedContent = sourceBetween(
      apiSource,
      "updateSharedContent: async (",
      "pollSharedNote: async (",
    );
    const fakeNote = sourceBetween(
      sharedNoteViewSource,
      "const fakeNoteForEditing = useMemo<Note | null>(() => {",
      "useEffect(() => {",
    );
    const guestSave = sourceBetween(
      sharedNoteViewSource,
      "const handleGuestSave = useCallback(async",
      "// 卸载时清理定时器",
    );

    expect(sharedContentType).toContain("contentFormat?: string | null");
    expect(apiUpdateSharedContent).toContain("contentFormat?: string | null");
    expect(fakeNote).toContain("contentFormat: content.contentFormat || \"tiptap-json\"");
    expect(guestSave).toContain("contentFormat: content.contentFormat || \"tiptap-json\"");
  });
});
