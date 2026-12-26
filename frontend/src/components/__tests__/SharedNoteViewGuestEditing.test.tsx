import i18n from "@/i18n";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoteEditorHandle, NoteEditorProps } from "@/components/editors/types";

const mocks = vi.hoisted(() => {
  /** 当前打开的编辑器：测试通过它打字，也能看到页面交给它什么。 */
  const editor = {
    kind: "", opened: 0, props: {} as NoteEditorProps,
    /** 还在防抖里、没交给页面的字。 */
    pending: null as { title: string; content?: string; contentText?: string } | null,
    written: { title: "", content: "", contentText: "" },
  };
  const editorOf = (kind: string) => async () => {
    const { createElement, forwardRef, useEffect, useImperativeHandle } = await import("react");
    return {
      default: forwardRef<NoteEditorHandle, NoteEditorProps>(function FakeEditor(props, ref) {
        Object.assign(editor, { kind, props });
        useEffect(() => { editor.opened += 1; }, []);
        useImperativeHandle(ref, () => ({
          flushSave: () => {
            const pending = editor.pending;
            editor.pending = null;
            if (pending) props.onUpdate(pending);
          },
          discardPending: () => {},
          getSnapshot: () => editor.written,
        }) as unknown as NoteEditorHandle);
        return createElement("div", { "data-editor": kind });
      }),
    };
  };
  return { editor, editorOf, confirm: vi.fn(async () => true), copy: vi.fn<[string], Promise<boolean>>(async () => true) };
});
vi.mock("@/hooks/useSiteSettings", () => ({
  useSiteSettings: () => ({ siteConfig: { shareFooterText: "", sharePageWidth: "standard", shareBannerEnabled: false, shareBannerImage: "" } }),
}));
vi.mock("@/lib/sharedEditorRuntime", () => ({ initializeSharedEditorRuntime: async () => {} }));
vi.mock("@/components/ui/confirm", () => ({ confirm: mocks.confirm }));
vi.mock("@/lib/clipboard", async (original) => ({ ...await original<typeof import("@/lib/clipboard")>(), copyExactText: mocks.copy }));
vi.mock("@/components/TiptapEditor", mocks.editorOf("富文本"));
vi.mock("@/components/MarkdownEditor", mocks.editorOf("Markdown"));
vi.mock("@/components/PlainTextEditor", mocks.editorOf("纯文本"));
vi.mock("@/components/WordDocumentEditor", mocks.editorOf("Word"));

import SharedNoteView from "../SharedNoteView";

const reactEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
reactEnvironment.IS_REACT_ACT_ENVIRONMENT = true;

const { editor } = mocks;
const TOKEN = "test-token";
type Fields = { title?: string; baseTitle?: string; content?: string; contentText?: string; contentFormat?: string; contentRevision?: string; mindmapData?: string; expectedUpdatedAt?: string; guestName?: string; version?: number };
type Save = { body: Fields; headers: Headers; keepalive?: boolean };
type Answer = Response | Error | Promise<Response>;
const refuse = (status: number, code?: string, error = "服务器的说明") => new Response(JSON.stringify({ error, code }), { status });

describe("分享页访客编辑", () => {
  let host: HTMLDivElement;
  let root: Root;
  let content: Record<string, unknown> & { title: string; version: number; updatedAt: string; mindmapData?: string };
  let saves: Save[];
  /** 接下来几次保存的回应；用完后照常存下。 */
  let answers: Answer[];
  let contentAnswer: Answer | null;
  let commentsAnswer: Error | object[];
  let needPassword: boolean;

  const accept = (body: Fields) => {
    content = {
      ...content, version: (content.version ?? 1) + 1, updatedAt: `2026-12-25 00:00:0${saves.length}`,
      ...("title" in body ? { title: body.title } : {}),
      ...("content" in body ? { content: body.content, contentRevision: `编号:${body.content}` } : {}),
      ...("mindmapData" in body ? { mindmapData: body.mindmapData } : {}),
    };
    return new Response(JSON.stringify({ title: content.title, version: content.version, updatedAt: content.updatedAt, contentRevision: content.contentRevision }));
  };

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    localStorage.clear();
    localStorage.setItem("nowen-guest-name", "访客甲");
    Object.assign(editor, { kind: "", opened: 0, pending: null, written: { title: "", content: "", contentText: "" } });
    mocks.confirm.mockClear().mockResolvedValue(true);
    mocks.copy.mockClear();
    saves = [];
    answers = [];
    contentAnswer = null;
    commentsAnswer = [];
    needPassword = false;
    content = {
      noteId: "note", title: "原标题", content: "原来的正文", contentText: "原来的正文", contentFormat: "markdown", noteType: "normal",
      contentRevision: "编号:原来的正文", version: 1, permission: "edit", updatedAt: "2026-12-25 00:00:00", ownerId: "owner",
    };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "https://nas.example").pathname;
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        saves.push({ body, headers: new Headers(init.headers), keepalive: init.keepalive });
        const answer = await (answers.shift() ?? accept(body));
        if (answer instanceof Error) throw answer;
        return answer;
      }
      if (path.endsWith("/me")) return new Response(JSON.stringify({ id: "visitor", username: "visitor" }));
      if (path.endsWith("/comments")) {
        if (commentsAnswer instanceof Error) throw commentsAnswer;
        return new Response(JSON.stringify(commentsAnswer));
      }
      if (path.endsWith("/verify")) {
        const { password } = JSON.parse(String(init?.body));
        return password === "对的密码" ? new Response(JSON.stringify({ success: true, accessToken: "new-access" })) : refuse(403, "SHARE_CREDENTIAL_INVALID", "访问凭证错误");
      }
      if (path.endsWith("/poll")) return new Response(JSON.stringify({ version: content.version, updatedAt: content.updatedAt }));
      if (path.endsWith("/content")) {
        const answer = contentAnswer;
        if (answer instanceof Error) throw answer;
        return answer ?? new Response(JSON.stringify(content));
      }
      return new Response(JSON.stringify({ id: "share-1", noteTitle: "原标题", permission: content.permission, needPassword }));
    }));
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    vi.useRealTimers();
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const button = (label: string) => [...host.querySelectorAll<HTMLElement>("button, a")].find((item) => item.textContent?.includes(label));
  const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
  const press = async (label: string) => {
    const target = button(label);
    if (!target) throw new Error(`页面上没有「${label}」`);
    await act(async () => target.click());
    await settle();
  };
  const open = () => act(async () => { root.render(<SharedNoteView shareToken={TOKEN} />); });
  const enter = async (password: string) => {
    const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, password);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("确认访问");
  };
  const startEditing = async () => {
    await open();
    // 编辑器按需加载，加载完成的时机不在 act 里。
    reactEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
    button("开始编辑")!.click();
    await vi.waitFor(() => expect(host.querySelector("[data-editor], main input")).not.toBeNull(), { timeout: 4_000 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    reactEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  };
  const write = async (text: string, title = editor.props.note.title) => {
    editor.written = { title, content: text, contentText: `${text}（纯文本）` };
    await act(async () => { void editor.props.onUpdate({ ...editor.written }); });
    await settle();
  };
  const notice = () => host.querySelector('[role="alert"]')?.textContent ?? "";
  /** 返回浏览器会不会弹出离开提醒。 */
  const leave = async (type: "beforeunload" | "pagehide") => {
    const event = new Event(type, { cancelable: true });
    await act(async () => { window.dispatchEvent(event); });
    return event.defaultPrevented;
  };

  it("点开始编辑先载入最新内容，不从早先打开的旧内容改起", async () => {
    await open();
    content = { ...content, title: "主人改过的标题", content: "主人改过的正文", version: 5 };
    reactEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
    button("开始编辑")!.click();
    await vi.waitFor(() => expect(host.querySelector("[data-editor]")).not.toBeNull(), { timeout: 4_000 });
    reactEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    expect([editor.props.note.title, editor.props.note.content, editor.props.note.version]).toEqual(["主人改过的标题", "主人改过的正文", 5]);
  });

  it("保存排着队发，每次都带上动手改时的标题和正文编号", async () => {
    await startEditing();
    let answerFirst!: (response: Response) => void;
    answers.push(new Promise((resolve) => { answerFirst = resolve; }));
    await write("第一句");
    await write("第一句第二句");
    await write("第一句第二句第三句", "新标题");
    expect(saves).toHaveLength(1);
    await act(async () => answerFirst(accept(saves[0].body)));
    await settle();
    expect(saves.map(({ body }) => [body.version, body.content, body.contentRevision, body.title, body.baseTitle])).toEqual([
      [1, "第一句", "编号:原来的正文", undefined, undefined],
      [2, "第一句第二句第三句", "编号:第一句", "新标题", "原标题"],
    ]);
    expect(saves[1].body).toMatchObject({ contentText: "第一句第二句第三句（纯文本）", contentFormat: "markdown", guestName: "访客甲" });
    expect(host.textContent).toContain("已保存");
  });

  it("DCC-004: 前一次保存的回应回来时，访客刚改的标题不变回旧的", async () => {
    await startEditing();
    const hold = () => { let answer!: (response: Response) => void; answers.push(new Promise((resolve) => { answer = resolve; })); return answer; };
    const [answerFirst, answerSecond] = [hold(), hold()];
    await write("正文", "访客的标题");
    await write("正文", "访客的标题二");
    await act(async () => answerFirst(accept(saves[0].body)));
    await settle();
    // 第二次保存还没有结果，编辑器拿到的不能是第一次存下的标题。
    expect(saves[1].body).toMatchObject({ title: "访客的标题二", baseTitle: "访客的标题" });
    expect(editor.props.note.title).toBe("访客的标题二");

    // 换成服务器上的最新内容后，以服务器的标题为准。
    content = { ...content, title: "主人改的标题", version: 9 };
    await act(async () => answerSecond(refuse(409, "VERSION_CONFLICT")));
    await settle();
    await press("载入最新内容");
    expect(editor.props.note.title).toBe("主人改的标题");
  });

  it("只改标题时不把正文带回去，正文不会被清空", async () => {
    await startEditing();
    await act(async () => { void editor.props.onUpdate({ title: "只改标题" }); });
    await settle();
    expect(Object.keys(saves[0].body).sort()).toEqual(["baseTitle", "guestName", "title", "version"]);
    // 存上的标题交回给编辑器，再改回原样也发得出去。
    expect(editor.props.note.title).toBe("只改标题");
    await act(async () => { void editor.props.onUpdate({ title: "原标题" }); });
    await settle();
    expect(saves[1].body).toMatchObject({ title: "原标题", baseTitle: "只改标题" });
    expect(content.content).toBe("原来的正文");
  });

  it("保存的回应丢了，先原样重发那一份再发后来写的，不和自己冲突", async () => {
    await startEditing();
    answers.push(new TypeError("Failed to fetch"));
    await write("断网时写的");
    expect(notice()).toContain("正在自动重试");
    expect(host.querySelector("[data-editor]")).not.toBeNull();
    answers.push(new TypeError("Failed to fetch"));
    await write("断网时写的，还有后来写的");
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await settle();
    expect(saves.map(({ body }) => body.content)).toEqual(["断网时写的", "断网时写的", "断网时写的", "断网时写的，还有后来写的"]);
    expect(saves[3].body.contentRevision).toBe("编号:断网时写的");
    expect(notice()).toBe("");
    expect(content.content).toBe("断网时写的，还有后来写的");
  });

  it("服务器忙时自己隔一会儿重试，间隔逐次加长，存上后提示消失", async () => {
    await startEditing();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    answers.push(refuse(503), refuse(429));
    await write("服务器忙时写的");
    expect(saves).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(saves).toHaveLength(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(saves).toHaveLength(2);
    expect(notice()).toContain("正在自动重试");
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(saves).toHaveLength(3);
    expect(notice()).toBe("");
  });

  it("别人改过正文时留着访客写的，能复制，确认后才换成最新内容", async () => {
    await startEditing();
    answers.push(refuse(409, "VERSION_CONFLICT"));
    await write("访客写的正文", "访客写的标题");
    expect(notice()).toContain("别人改过这篇笔记");
    await write("访客写的正文，接着写", "访客写的标题");
    expect(saves).toHaveLength(1);
    await press("复制我写的内容");
    expect(mocks.copy).toHaveBeenCalledWith("访客写的标题\n\n访客写的正文，接着写");

    mocks.confirm.mockResolvedValueOnce(false);
    await press("载入最新内容");
    expect(notice()).toContain("别人改过这篇笔记");
    expect(editor.opened).toBe(1);

    content = { ...content, content: "主人的新正文", contentRevision: "编号:主人的新正文", version: 7 };
    await press("载入最新内容");
    expect(notice()).toBe("");
    expect([editor.opened, editor.props.note.content, editor.props.editable]).toEqual([2, "主人的新正文", true]);
    expect(saves).toHaveLength(1);
    await write("主人的新正文，访客补一句");
    expect(saves[1].body).toMatchObject({ version: 7, contentRevision: "编号:主人的新正文", content: "主人的新正文，访客补一句" });
  });

  it("最新内容没载到时不丢下写好的字，之后接着保存", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    await startEditing();
    answers.push(new TypeError("Failed to fetch"));
    await write("还没存上的字");
    content = { ...content, version: 3 };
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    contentAnswer = new TypeError("Failed to fetch");
    await press("有新版本");
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(editor.opened).toBe(1);
    expect(saves.map(({ body }) => body.content)).toEqual(["还没存上的字", "还没存上的字"]);
    expect(content.content).toBe("还没存上的字");
  });

  it("主人锁定笔记后写的字还在，解锁后点重试就能存上", async () => {
    await startEditing();
    answers.push(refuse(403, "NOTE_LOCKED"));
    await write("锁定前写的");
    expect(notice()).toContain("作者锁定了这篇笔记");
    expect(editor.props.editable).toBe(false);
    await press("重试");
    expect(saves[1].body.content).toBe("锁定前写的");
    expect(notice()).toBe("");
    expect(editor.props.editable).toBe(true);
    expect(editor.opened).toBe(1);
  });

  it("登录失效时不离开页面，在别的标签页登录后自动存上", async () => {
    content.permission = "edit_auth";
    localStorage.setItem("nowen-token", "old-login");
    await startEditing();
    answers.push(refuse(401, "LOGIN_REQUIRED"));
    await write("登录失效时写的");
    expect(notice()).toContain("登录已失效");
    expect(button("去登录")!.getAttribute("href")).toBe("/login?redirect=%2Fshare%2Ftest-token");
    expect(host.querySelector("[data-editor]")).not.toBeNull();
    localStorage.setItem("nowen-token", "new-login");
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: "nowen-token", newValue: "new-login" })); });
    await settle();
    expect(saves.map(({ headers }) => headers.get("X-Login-Token"))).toEqual(["old-login", "new-login"]);
    expect(notice()).toBe("");
    expect(content.content).toBe("登录失效时写的");
  });

  it("访问密码的验证过期时就地重新输入，写的字接着保存", async () => {
    await startEditing();
    answers.push(refuse(401, "SHARE_ACCESS_TOKEN_INVALID"));
    await write("密码过期时写的");
    expect(notice()).toContain("密码验证已过期");
    expect(host.querySelector('[role="alert"] input[type="password"]')).not.toBeNull();
    await enter("错的密码");
    expect(notice()).toContain("访问凭证错误");
    expect(saves).toHaveLength(1);
    await enter("对的密码");
    expect(saves[1].headers.get("Authorization")).toBe("Bearer new-access");
    expect(saves[1].body.content).toBe("密码过期时写的");
    expect(notice()).toBe("");
    expect(editor.opened).toBe(1);
  });

  it("密码对了但正文没载到时留在密码页，再试一次就能打开", async () => {
    needPassword = true;
    contentAnswer = refuse(503, undefined, "服务器忙");
    await open();
    await settle();
    await enter("对的密码");
    expect(host.textContent).toContain("服务器忙");
    contentAnswer = null;
    await enter("对的密码");
    expect(host.querySelector("main")?.textContent).toContain("原来的正文");
  });

  it("评论没载到时照样能看正文，打开评论栏再载一次", async () => {
    commentsAnswer = new TypeError("Failed to fetch");
    await open();
    await settle();
    expect(host.querySelector("main")?.textContent).toContain("原来的正文");
    commentsAnswer = [{ id: "c1", username: "访客乙", content: "写得清楚", createdAt: "2026-12-25 00:00:00" }];
    await act(async () => host.querySelector<HTMLElement>('[aria-label="显示或隐藏评论"]')!.click());
    await settle();
    expect(host.textContent).toContain("写得清楚");
  });

  it("离开页面前把最后几个字发出去，关掉页面也能送完", async () => {
    await startEditing();
    editor.pending = { title: "原标题", content: "最后几个字", contentText: "最后几个字" };
    expect(await leave("beforeunload")).toBe(false);
    await leave("pagehide");
    await settle();
    expect(saves.map(({ body, keepalive }) => [body.content, keepalive])).toEqual([["最后几个字", true]]);
    expect(await leave("beforeunload")).toBe(false);
  });

  it("有送不出去的内容时关页面会先提醒，存上后不再拦", async () => {
    await startEditing();
    answers.push(new TypeError("Failed to fetch"), new TypeError("Failed to fetch"));
    await write("没存上的字");
    expect(await leave("beforeunload")).toBe(true);
    await settle();
    await press("重试");
    expect(content.content).toBe("没存上的字");
    expect(await leave("beforeunload")).toBe(false);
  });

  it("保存期间主人也改过笔记时，提示有新版本而不是当成最新", async () => {
    await startEditing();
    content.version = 2;
    await write("访客写的");
    expect(saves[0].body.version).toBe(1);
    expect(host.textContent).toContain("有新版本");
    // 正文编号只认自己存下的那一份，主人后来改的正文不会被当成看过了。
    await act(async () => { void editor.props.onUpdate({ title: "再改标题" }); });
    await settle();
    expect(saves[1].body).not.toHaveProperty("contentRevision");
  });

  it("正在打字时不另外去问有没有新版本，停下来以后才接着问", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    await startEditing();
    const asked = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/poll")).length;
    for (const text of ["一", "一二", "一二三"]) {
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
      await write(text);
    }
    expect(saves).toHaveLength(3);
    expect(asked()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(asked()).toBe(1);
  });

  it("主人自己打开分享时，显示名再长也存得上", async () => {
    localStorage.clear();
    localStorage.setItem("nowen-token", "owner-login");
    const original = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => (String(input).endsWith("/me")
      ? Promise.resolve(new Response(JSON.stringify({ id: "owner", username: "owner", displayName: "名".repeat(40) })))
      : original(input, init))));
    await startEditing();
    await write("主人写的");
    expect(saves[0].body.guestName).toBe("名".repeat(32));
  });

  it("每种笔记用自己的编辑器打开，格式原样存回去", async () => {
    const rich = JSON.stringify({ type: "doc", content: [{ type: "paragraph" }] });
    const kinds: Array<[string, Record<string, unknown>]> = [
      ["富文本", { contentFormat: "tiptap-json", content: rich }],
      ["Markdown", { contentFormat: "markdown" }],
      ["纯文本", { contentFormat: "plaintext" }],
      ["Word", { contentFormat: "tiptap-json", noteType: "word", content: rich }],
    ];
    for (const [kind, extra] of kinds) {
      saves = [];
      content = { ...content, ...extra };
      await startEditing();
      expect(editor.kind).toBe(kind);
      expect(editor.props.isGuest).toBe(true);
      await write(`${kind}里写的`);
      expect(saves[0].body).toMatchObject({ content: `${kind}里写的`, contentFormat: extra.contentFormat });
      act(() => root.unmount());
      root = createRoot(host);
    }
    content = { ...content, contentFormat: "markdown", noteType: "normal", content: "" };
    await startEditing();
    expect(editor.props.note.content).toBe("");
  });

  it("演示文稿、表格和网页按原样显示，没有开始编辑", async () => {
    const slide = { id: "s1", layout: "title-body", title: "季度汇报", subtitle: "", bullets: ["收入增长"], rightTitle: "", rightBullets: [], quote: "", quoteAuthor: "", imageUrl: "", imageAlt: "", notes: "" };
    const deck = JSON.stringify({ version: 1, aspectRatio: "16:9", theme: "classic-light", slides: [slide, { ...slide, id: "s2", title: "下季计划" }] });
    const sheet = JSON.stringify({ version: 1, rows: [{ id: "r1", height: 32 }], columns: [{ id: "c1", title: "A", width: 120 }], cells: { "r1:c1": "单价" } });
    const cases: Array<[Record<string, unknown>, string[]]> = [
      [{ contentFormat: "ppt-json", noteType: "ppt", content: deck }, ["季度汇报", "收入增长", "下季计划"]],
      [{ contentFormat: "ppt-json", noteType: "ppt", content: "" }, ["这份演示文稿没有可以显示的内容"]],
      [{ contentFormat: "tiptap-json", noteType: "sheet", content: "", sheetData: sheet }, ["单价"]],
      [{ contentFormat: "html", content: "<h1>网页标题</h1><p>网页正文</p>" }, ["网页标题", "网页正文"]],
    ];
    for (const [extra, texts] of cases) {
      content = { ...content, permission: "comment", sheetData: undefined, ...extra };
      reactEnvironment.IS_REACT_ACT_ENVIRONMENT = false;
      root.render(<SharedNoteView shareToken={TOKEN} />);
      await vi.waitFor(() => { for (const text of texts) expect(host.querySelector("main")?.textContent).toContain(text); }, { timeout: 4_000 });
      reactEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
      expect(host.querySelector("main")!.textContent).not.toContain('"slides"');
      expect(button("开始编辑")).toBeUndefined();
      act(() => root.unmount());
      root = createRoot(host);
    }
  });

  describe("思维导图", () => {
    const map = (text: string) => JSON.stringify({ root: { id: "root", text, children: [] } });
    const nodeInput = () => [...host.querySelectorAll<HTMLInputElement>("main input")].at(-1)!;
    const rename = (text: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(nodeInput(), text);
      nodeInput().dispatchEvent(new Event("input", { bubbles: true }));
    });
    const saveButton = () => [...host.querySelectorAll<HTMLButtonElement>("main button")].find((item) => /保存/.test(item.textContent ?? ""))!;
    beforeEach(() => { content = { ...content, resourceType: "mindmap", mindmapData: map("旧节点"), content: "", version: 1 }; });

    it("导图没存上时不显示已保存，改动还在，重试后才算存上", async () => {
      await startEditing();
      await rename("访客改的节点");
      answers.push(new TypeError("Failed to fetch"));
      await press("保存修改");
      expect(saveButton().textContent).toContain("保存修改");
      expect(notice()).toContain("正在自动重试");
      expect(nodeInput().value).toBe("访客改的节点");
      answers.push(new TypeError("Failed to fetch"));
      expect(await leave("beforeunload")).toBe(true);
      await settle();
      await press("重试");
      expect(JSON.parse(content.mindmapData!).root.text).toBe("访客改的节点");
      expect(saveButton().textContent).toContain("已保存");
      expect(notice()).toBe("");
      expect(await leave("beforeunload")).toBe(false);
    });

    it("访客改了节点的字，原来的重点标记仍落在原来的字上", async () => {
      content.mindmapData = JSON.stringify({ root: { id: "root", text: "二次函数", children: [], textMarks: [{ start: 2, end: 4, bold: true }] } });
      await startEditing();
      await rename("复习二次函数");
      await press("保存修改");
      const root = JSON.parse(content.mindmapData!).root;
      expect(root).toMatchObject({ text: "复习二次函数", textMarks: [{ start: 4, end: 6, bold: true }] });
    });

    it("导图保存期间接着改的不会丢，存完还能再存一次", async () => {
      await startEditing();
      await rename("第一次改");
      let answerFirst!: (response: Response) => void;
      answers.push(new Promise((resolve) => { answerFirst = resolve; }));
      await press("保存修改");
      await rename("保存期间又改");
      await act(async () => answerFirst(accept(saves[0].body)));
      await settle();
      expect(nodeInput().value).toBe("保存期间又改");
      const afterFirst = content.updatedAt;
      await press("保存修改");
      expect(saves[1].body.expectedUpdatedAt).toBe(afterFirst);
      expect(JSON.parse(content.mindmapData!).root.text).toBe("保存期间又改");
    });

    it("别人改过导图时说明原因，载入最新内容后可以接着改", async () => {
      await startEditing();
      await rename("访客改的节点");
      answers.push(refuse(409, "VERSION_CONFLICT"));
      await press("保存修改");
      expect(notice()).toContain("别人改过这张导图");
      expect(button("复制我写的内容")).toBeUndefined();
      expect(nodeInput().value).toBe("访客改的节点");
      content = { ...content, mindmapData: map("主人改的节点"), updatedAt: "2026-12-25 09:00:00" };
      await press("载入最新内容");
      expect(nodeInput().value).toBe("主人改的节点");
      expect(notice()).toBe("");
      await rename("在主人的基础上改");
      await press("保存修改");
      expect(saves[1].body).toMatchObject({ expectedUpdatedAt: "2026-12-25 09:00:00" });
    });

    it("主人改了导图后，正在看的人会看到有新版本", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      await open();
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(host.textContent).not.toContain("有新版本");
      content = { ...content, mindmapData: map("主人改的节点"), updatedAt: "2026-12-25 09:00:00" };
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(host.textContent).toContain("有新版本");
    });
  });
});
