// @vitest-environment jsdom
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import type { Note } from "@/types";
import type { NoteEditorHandle, NoteEditorUpdatePayload } from "@/components/editors/types";

vi.mock("react-i18next", () => ({ initReactI18next: { type: "3rdParty", init() {} }, useTranslation: () => ({
  t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue || key,
  i18n: { language: "zh-CN", on() {}, off() {} },
}) }));
vi.mock("@/lib/api", () => ({ api: {}, getServerUrl: () => "", getCurrentWorkspace: () => null }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: { markdownDefaultViewMode: "source" } }) }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ visible: false }) }));
vi.mock("@/components/MarkdownPreview", () => ({ MarkdownPreview: () => null }));
vi.mock("@/components/AttachmentLibraryPicker", () => ({ default: () => null }));
vi.mock("@/components/TagInput", () => ({ default: () => null }));
vi.mock("@/components/NoteLinkExtension", () => ({ NoteLinkMenu: () => null }));
vi.mock("@/lib/markdownAnalysisClient", () => ({
  createMarkdownAnalysisController: () => ({ analyze: () => 1, destroy() {} }),
}));
const saves = vi.hoisted(() => ({ underWay: false, queued: false }));
vi.mock("@/lib/noteSaves", () => ({ isNoteSaving: () => saves.underWay }));
vi.mock("@/lib/offlineQueue", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/offlineQueue")>(),
  hasUnsentText: () => saves.queued,
}));
const connection = vi.hoisted(() => ({ provider: undefined as unknown }));
vi.mock("@/lib/yjsProvider", () => ({ getYjsProvider: () => connection.provider }));

import MarkdownEditor from "../MarkdownEditorImpl";
import LargeMarkdownSafeEditor from "../LargeMarkdownSafeEditor";

function makeNote(id: string, content: string): Note {
  return {
    id, userId: "owner", notebookId: "book", workspaceId: null,
    title: "协同", content, contentText: content, contentFormat: "markdown",
    version: 1, tags: [], isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0,
    trashedAt: null, sortOrder: 0, createdAt: "", updatedAt: "",
  } as unknown as Note;
}

/** 服务器房间里的正文，连同本页收到的那一份。 */
function sharedText(content: string) {
  const doc = new Y.Doc();
  doc.getText("content").insert(0, content);
  return { doc, awareness: new Awareness(doc), text: doc.getText("content") };
}

/** 同事在别处改了这份正文。 */
function editElsewhere(doc: Y.Doc, change: (text: Y.Text) => void) {
  const theirs = new Y.Doc();
  Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc));
  change(theirs.getText("content"));
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(theirs), "remote");
}

describe.each([
  ["Markdown 编辑器", MarkdownEditor, 500],
  ["大文档 Markdown 编辑器", LargeMarkdownSafeEditor, 1200],
] as const)("%s 接上协同", (_name, Component, autosaveMs) => {
  let container: HTMLDivElement;
  let root: Root;
  let emitted: NoteEditorUpdatePayload[];
  let handle: NoteEditorHandle | null;
  let connect: (shared: ReturnType<typeof sharedText> | null) => Promise<void>;
  let setNote: React.Dispatch<React.SetStateAction<Note>>;

  function Host({ initial }: { initial: Note }) {
    const [note, update] = useState(initial);
    const [shared, setShared] = useState<ReturnType<typeof sharedText> | null>(null);
    setNote = update;
    connect = (next) => act(async () => setShared(next));
    return (
      <Component
        ref={(next: NoteEditorHandle | null) => { handle = next; }}
        note={note}
        onUpdate={(data) => { emitted.push(data); }}
        yDoc={shared?.doc ?? null}
        awareness={shared?.awareness ?? null}
      />
    );
  }

  const view = () => EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
  const text = () => view().state.doc.toString();
  const type = (value: string, at = view().state.doc.length) => act(async () => {
    view().dispatch({ changes: { from: at, insert: value }, selection: { anchor: at + value.length }, userEvent: "input.type" });
  });
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const savedContents = () => emitted.filter((data) => data.content !== undefined).map((data) => data.content);

  async function open(note: Note) {
    await act(async () => { root.render(<Host initial={note} />); });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  }

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    Object.assign(saves, { underWay: false, queued: false });
    connection.provider = undefined;
    emitted = [];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("DCC-002: 打开后马上写的字，协同接上以后还在，也送进了共享文档", async () => {
    await open(makeNote("early", "正文"));
    view().focus();
    const editor = view();
    await type("，刚写的一句");

    const shared = sharedText("正文");
    await connect(shared);
    expect(text()).toBe("正文，刚写的一句");
    expect(shared.text.toString()).toBe("正文，刚写的一句");
    expect(view()).toBe(editor);
    expect(document.activeElement).toBe(editor.contentDOM);
    expect(editor.state.selection.main.head).toBe(text().length);

    // 接上以后不再整篇保存，同一句话不会送两遍。
    await wait(autosaveMs + 100);
    await type("，接着写");
    await wait(autosaveMs + 100);
    expect(savedContents()).toEqual([]);
    expect(shared.text.toString()).toBe("正文，刚写的一句，接着写");
    expect(handle!.isShared?.()).toBe(true);
  });

  it("DCC-004: 别人同时写的字留着，撤销也只撤自己的", async () => {
    await open(makeNote("together", "第一行\n第二行"));
    await type("，我写的", 3);
    const shared = sharedText("第一行\n第二行，同事先写的");
    await connect(shared);
    expect(text()).toBe("第一行，我写的\n第二行，同事先写的");

    await act(async () => editElsewhere(shared.doc, (theirs) => theirs.insert(theirs.length, "，又写一句")));
    expect(text()).toBe("第一行，我写的\n第二行，同事先写的，又写一句");
    await act(async () => { undo(view()); });
    expect(text()).toBe("第一行\n第二行，同事先写的，又写一句");
    expect(shared.text.toString()).toBe(text());
  });

  it("DCC-004: 普通保存还没有结果时先不接，之后重新取一次共享正文，不会写成两遍", async () => {
    await open(makeNote("saving", "正文"));
    await type("，已经送出的");
    await wait(autosaveMs + 100);
    expect(savedContents()).toEqual(["正文，已经送出的"]);

    saves.underWay = true;
    const listeners = new Set<(status: string) => void>();
    const provider = {
      isSyncedOnce: () => true,
      requestResync: vi.fn(),
      on: (_type: string, listener: (status: string) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    };
    connection.provider = provider;
    const shared = sharedText("正文");
    await connect(shared);
    await type("，还在写");
    await wait(1_000);
    expect(handle!.isShared?.()).toBe(false);
    expect(shared.text.toString()).toBe("正文");

    // 保存送达，服务器把它放进了房间；重新取回来的共享正文里已经有这一句。
    saves.underWay = false;
    await wait(400);
    expect(provider.requestResync).toHaveBeenCalledTimes(1);
    await act(async () => {
      editElsewhere(shared.doc, (theirs) => theirs.insert(theirs.length, "，已经送出的"));
      for (const listener of [...listeners]) listener("synced");
    });
    expect(handle!.isShared?.()).toBe(true);
    expect(text()).toBe("正文，已经送出的，还在写");
    expect(shared.text.toString()).toBe("正文，已经送出的，还在写");
  });

  it("DCC-004: 离线时排着队的正文送到以前，也不接", async () => {
    saves.queued = true;
    await open(makeNote("queued", "正文"));
    const shared = sharedText("服务器上的旧正文");
    await connect(shared);
    await wait(1_000);
    expect(text()).toBe("正文");
    expect(handle!.isShared?.()).toBe(false);
    saves.queued = false;
    await wait(400);
    expect(handle!.isShared?.()).toBe(true);
  });

  it("输入法还在组字时等它写完再接", async () => {
    await open(makeNote("composing", "正文"));
    const composing = vi.spyOn(view(), "composing", "get").mockReturnValue(true);
    const shared = sharedText("正文，同事写的");
    await connect(shared);
    await wait(1_000);
    expect(text()).toBe("正文");
    composing.mockReturnValue(false);
    await wait(400);
    expect(text()).toBe("正文，同事写的");
  });

  it("协同断开后原地回到普通保存", async () => {
    await open(makeNote("leave", "正文"));
    const shared = sharedText("正文");
    await connect(shared);
    const editor = view();
    await connect(null);
    expect(view()).toBe(editor);
    await type("，断开后写的");
    await wait(autosaveMs + 100);
    expect(savedContents()).toEqual(["正文，断开后写的"]);
    expect(shared.text.toString()).toBe("正文");
  });

  it("DCC-002: 加密内容不进共享文档，逐字打出来的也走普通保存，还没写回来时接着写的字照样再存", async () => {
    await open(makeNote("encrypted", "正文\n"));
    await connect(sharedText("正文\n"));
    for (const character of "```nowen-encrypted-v1") await type(character);
    await wait(autosaveMs + 100);
    expect(savedContents()).toEqual(["正文\n```nowen-encrypted-v1"]);
    await type("\n密文");
    await wait(autosaveMs + 100);
    expect(savedContents().at(-1)).toBe("正文\n```nowen-encrypted-v1\n密文");

    // 加密区删掉以后，正文又只从共享文档走。
    const saved = savedContents().length;
    await act(async () => view().dispatch({ changes: { from: 0, to: text().length, insert: "换成普通正文" } }));
    await wait(autosaveMs + 100);
    await type("，接着写");
    await wait(autosaveMs + 100);
    expect(savedContents()).toHaveLength(saved);
  });

  it("接上以后，写回来的旧正文不会盖住共享文档", async () => {
    await open(makeNote("echo", "正文"));
    const shared = sharedText("正文");
    await connect(shared);
    await type("，新写的");
    await act(async () => setNote((note) => ({ ...note, content: "正文，服务器早先的一版", version: 2 })));
    expect(text()).toBe("正文，新写的");
    expect(shared.text.toString()).toBe("正文，新写的");
  });
});
