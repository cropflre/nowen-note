import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoteEditorHandle } from "@/components/editors/types";
import { zhCNNovelStudioTranslations } from "@/i18n/novelStudioTranslations";
import { notifyEditorContentChanged } from "@/lib/editorContentEvents";
import { applyLineEditsToText, type EditorLineEdit, type EditorLineRange } from "@/lib/editorLineModel";
import { consumeMobileBack } from "@/lib/mobileBackNavigation";
import { parseMarkdownLines, type ForeshadowingStatus, type NovelCharacter, type NovelForeshadowing } from "@/lib/novelEngine";
import type { NovelActionInput, NovelProjectDetail } from "@/lib/novelStudioApi";
import type { Note } from "@/types";

const mocks = vi.hoisted(() => ({
  server: vi.fn(),
  aiAvailable: true,
  confirm: vi.fn(async () => true),
  choose: vi.fn(async () => "merge"),
  copyText: vi.fn<[string], Promise<boolean>>(async () => true),
  saveAs: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/lib/api", () => ({ getBaseUrl: () => "/api" }));
vi.mock("@/lib/authSession", () => ({ getAccessToken: () => "session", fetchWithAuthRefresh: mocks.server }));
vi.mock("@/lib/aiConnection", () => ({ useAIConnectionAvailable: () => mocks.aiAvailable }));
vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));
vi.mock("@/lib/clipboard", () => ({ copyText: mocks.copyText }));
vi.mock("@/lib/nativeImageSave", () => ({ isAndroidNative: () => false, saveBlobToSystemFile: vi.fn() }));
vi.mock("@/components/ui/confirm", () => ({ confirm: mocks.confirm, choose: mocks.choose }));
vi.mock("@/store/AppContext", () => ({ useApp: () => ({ state: { notebooks: [{ id: "nb-book", name: "长夜行" }] } }) }));
vi.mock("file-saver", () => ({ saveAs: mocks.saveAs }));

import { NovelStudioHost, NovelStudioSlot, useNovelStudioHost } from "../NovelStudioHost";
import NovelStudioPanel from "../NovelStudioPanel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const CHAPTER = [
  "# 第十二章 夜探当铺", // 1
  "",
  "沈砚嘴角勾起一抹冷笑，不禁握紧了刀。", // 3
  "",
  "“你来得太早。”沈砚说。", // 5
  "",
  "柳七心中涌起一阵寒意，缓缓退到门边。", // 7
  "",
  "“换言之，铜钱在你手上。”柳七道。", // 9
  "",
  "雨停了。这仅仅是开始。", // 11
].join("\n");

/* ------------------------------------------------------------------ 编辑器 */

/** 只有正文和一步撤销的编辑器，行编辑走真实的换算逻辑 */
function createEditor(initial: string) {
  let text = initial;
  let previous: string | null = null;
  let readOnly = false;
  const write = (next: string) => {
    previous = text;
    text = next;
    notifyEditorContentChanged("note");
  };
  return {
    get text() { return text; },
    set readOnly(value: boolean) { readOnly = value; },
    type: (next: string) => write(next),
    handle: {
      flushSave: vi.fn(),
      getSnapshot: () => ({ content: text, contentText: text }),
      getDocumentLines: () => parseMarkdownLines(text),
      revealLineRange: vi.fn<[EditorLineRange], boolean>(() => true),
      applyLineEdits: vi.fn((edits: readonly EditorLineEdit[]) => {
        const next = applyLineEditsToText(text, edits);
        if (next === null || readOnly) return false;
        write(next);
        return true;
      }),
      insertMarkdownAtCursor: vi.fn((markdown: string) => { write(`${markdown}\n\n${text}`); return true; }),
      appendMarkdown: vi.fn((markdown: string) => { write(`${text}\n\n${markdown}`); return true; }),
      undoLastEdit: vi.fn(() => {
        if (previous === null || readOnly) return false;
        write(previous);
        previous = null;
        return true;
      }),
    } satisfies Partial<NoteEditorHandle>,
  };
}

/* ------------------------------------------------------------------ 后端 */

const character = (id: string, name: string, patch: Partial<NovelCharacter> = {}): NovelCharacter => ({
  id, name, aliases: [], goal: "", flaw: "", stressResponse: "", maxSentenceChars: null, maxTurnChars: null,
  bannedWords: [], catchphrases: [], state: { injury: "", resources: "", location: "", relations: "" }, ...patch,
});
const foreshadowing = (id: string, title: string, patch: Partial<NovelForeshadowing> = {}): NovelForeshadowing => ({
  id, title, detail: "", plantedChapter: 1, status: "open", expectedChapter: null, resolvedChapter: null,
  progressNotes: "", characterIds: [], ...patch,
});
const book = (): NovelProjectDetail => ({
  project: {
    id: "p1", title: "长夜行", synopsis: "翻案", currentChapter: 11, rules: {}, prompts: {}, revision: 7,
    workspaceId: null, notebookId: "nb-book", tagId: null, canEdit: true, canDelete: true,
  },
  characters: [
    character("c1", "沈砚", { maxSentenceChars: 4, bannedWords: ["太早"], state: { injury: "左臂刀伤", resources: "", location: "当铺", relations: "" } }),
    character("c2", "柳七"),
  ],
  foreshadowings: [
    foreshadowing("f1", "半枚铜钱", { expectedChapter: 10 }),
    foreshadowing("f2", "哑巴掌柜", { expectedChapter: 30 }),
  ],
  styleAnchors: [{ id: "s1", title: "雨夜", notes: "短句", content: "雨下了一夜，瓦上全是响。" }],
});

interface SentRequest { method: string; path: string; body: unknown }
let detail: NovelProjectDetail | null;
let requests: SentRequest[];
let offline: boolean;
/** AI 的一次输出；可换成自己控制节奏的流 */
let reply: () => Response | Promise<Response>;

const sent = (method: string, path: string) => requests.filter((item) => item.method === method && item.path === path);
const aiRequest = (index: number) => sent("POST", "/ai/stream")[index].body as NovelActionInput;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const sse = (text: string) => new Response(`data: ${JSON.stringify({ t: text })}\n\nevent: done\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });

async function server(url: string, init: RequestInit): Promise<Response> {
  const path = url.replace("/api/novel-studio", "").split("?")[0];
  const method = init.method || "GET";
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  requests.push({ method, path, body });
  if (offline) throw new TypeError("Failed to fetch");
  if (path === "/ai/stream") {
    const response = await reply();
    if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    return response;
  }
  if (path === "/projects" && method === "GET") {
    return json(detail
      ? { projects: [{ ...detail.project, counts: { characters: 2, foreshadowings: 2, overdue: 1, styleAnchors: 1 } }], matchedProjectId: detail.project.id }
      : { projects: [], matchedProjectId: null });
  }
  if (path === "/projects" && method === "POST") {
    const base = book();
    detail = { ...base, project: { ...base.project, ...body, id: "p-new", rules: {}, prompts: {} }, characters: [], foreshadowings: [], styleAnchors: [] };
    return json(detail, 201);
  }
  if (!detail || path.indexOf(`/projects/${detail.project.id}`) !== 0) return json({ error: "作品不存在", code: "NOVEL_PROJECT_NOT_FOUND" }, 404);
  const [, , , kind, itemId, extra] = path.split("/");
  detail = { ...detail, project: { ...detail.project, revision: detail.project.revision + (method === "GET" ? 0 : 1) } };
  if (!kind) {
    if (method === "PUT") detail = { ...detail, project: { ...detail.project, ...body } };
    return json(detail);
  }
  if (kind === "characters") {
    if (method === "POST") detail = { ...detail, characters: detail.characters.concat(character("c-new", body.name, body)) };
    if (method === "PUT") detail = { ...detail, characters: detail.characters.map((item) => (item.id === itemId ? { ...item, ...body } : item)) };
    if (method === "DELETE") detail = { ...detail, characters: detail.characters.filter((item) => item.id !== itemId) };
    return json({ success: true });
  }
  if (kind === "foreshadowings" && extra === "status") {
    const status = body.status as ForeshadowingStatus;
    detail = { ...detail, foreshadowings: detail.foreshadowings.map((item) => (item.id === itemId ? { ...item, status } : item)) };
    return json({ success: true });
  }
  if (kind === "state-diff") return json({ ...detail, plan: {} });
  return json({ error: "未实现" }, 500);
}

/* ------------------------------------------------------------------ 页面操作 */

let host: HTMLDivElement;
let root: Root;
let editor: ReturnType<typeof createEditor>;
let open: boolean;
let canWrite: boolean;
let note: Note;
const onOpenChange = vi.fn((next: boolean) => { open = next; });

const getEditor = () => editor.handle as unknown as NoteEditorHandle;
const writeDirectly = (write: () => boolean) => write();
let runWrite: typeof writeDirectly;
const render = () => act(async () => {
  root.render(<NovelStudioPanel open={open} note={note} editor={getEditor} runWrite={runWrite} canWrite={canWrite} onOpenChange={onOpenChange} />);
});
const until = (check: () => void) => act(async () => { await vi.waitFor(check, { interval: 5 }); });
/** 面板打开、作品设定读完 */
async function openPanel() {
  await render();
  await until(() => expect(document.body.textContent).not.toContain("正在读取设定"));
}

const visible = (element: Element) => !element.closest("[hidden]");
const nameOf = (element: Element) => element.getAttribute("aria-label") || (element.textContent || "").trim();
function buttons(name: string | RegExp, scope: ParentNode = document) {
  return Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).filter((element) => visible(element)
    && (typeof name === "string" ? nameOf(element) === name : name.test(nameOf(element))));
}
function button(name: string | RegExp, scope?: ParentNode) {
  const found = buttons(name, scope);
  if (found.length !== 1) throw new Error(`找到 ${found.length} 个按钮：${name}`);
  return found[0];
}
const click = (element: HTMLElement) => act(async () => { element.click(); });
function field<T extends HTMLElement = HTMLInputElement>(label: string, scope: ParentNode = document): T {
  const found = Array.from(scope.querySelectorAll("label")).filter((element) => visible(element) && element.firstElementChild?.textContent === label);
  if (found.length !== 1) throw new Error(`找到 ${found.length} 个输入框：${label}`);
  return found[0].querySelector("input, textarea, select") as unknown as T;
}
const fill = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
});
const tab = (name: string) => click(Array.from(document.querySelectorAll<HTMLElement>("[role=tab]")).filter((element) => visible(element) && element.textContent?.indexOf(name) === 0)[0]);
const panelText = () => Array.from(document.querySelectorAll("[role=tabpanel]")).filter(visible).map((element) => element.textContent).join("");
const issues = () => Array.from(document.querySelectorAll("[role=tabpanel] li")).filter(visible);
const score = () => document.querySelector("[data-testid=novel-score]")?.textContent;
const statusBar = () => document.querySelector("aside > [role=status]");

beforeAll(async () => {
  await i18next.use(initReactI18next).init({
    lng: "zh-CN",
    resources: { "zh-CN": { translation: zhCNNovelStudioTranslations } },
    interpolation: { escapeValue: false },
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.server.mockImplementation(server);
  mocks.aiAvailable = true;
  detail = null;
  requests = [];
  offline = false;
  open = true;
  canWrite = true;
  runWrite = writeDirectly;
  reply = () => sse("");
  editor = createEditor(CHAPTER);
  note = { id: "note", title: "第十二章 夜探当铺", notebookId: "nb-book", workspaceId: null, contentFormat: "markdown", content: CHAPTER, contentText: CHAPTER } as unknown as Note;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  Reflect.deleteProperty(window, "matchMedia");
});

/* ------------------------------------------------------------------ 质检 */

describe("本地质检", () => {
  it("停笔 800 毫秒才重扫，连续输入会重新计时，别的笔记变化不影响", async () => {
    await openPanel();
    const before = score();
    expect(Number(before)).toBeGreaterThan(30);
    expect(issues()).toHaveLength(6);

    vi.useFakeTimers();
    act(() => editor.type("沈砚推开门，灯灭了。"));
    expect(score()).toBe(before);
    expect(panelText()).toContain("停笔后自动重新扫描");
    act(() => { vi.advanceTimersByTime(799); });
    expect(score()).toBe(before);
    act(() => editor.type("沈砚推开门，灯灭了。他没有回头。"));
    act(() => { vi.advanceTimersByTime(799); });
    expect(score(), "又敲了字就重新等").toBe(before);
    act(() => { vi.advanceTimersByTime(1); });
    expect(score()).toBe("0");
    expect(panelText()).toContain("没有发现问题");

    act(() => notifyEditorContentChanged("other"));
    expect(panelText()).not.toContain("停笔后自动重新扫描");
    expect(requests.some((item) => item.path === "/lint"), "质检不联网").toBe(false);
  });

  it("关着的时候不扫描，重新打开立即给出最新结果", async () => {
    await openPanel();
    open = false;
    await render();
    vi.useFakeTimers();
    act(() => editor.type("沈砚推开门，灯灭了。"));
    act(() => { vi.advanceTimersByTime(5000); });
    expect(score()).not.toBe("0");
    vi.useRealTimers();
    open = true;
    await render();
    expect(score()).toBe("0");
  });

  it("按严重度和维度筛选，计数随另一维联动，再点一次取消", async () => {
    await openPanel();
    const filter = (name: string) => button(new RegExp(`^${name}\\d+$`), document.querySelector("[aria-label=筛选问题]") as HTMLElement);
    expect(filter("高").textContent).toBe("高4");
    expect(filter("虚词").textContent).toBe("虚词3");
    await click(filter("虚词"));
    expect(issues()).toHaveLength(3);
    expect(filter("高").textContent, "只数虚词里的高危").toBe("高1");
    await click(filter("低"));
    expect(issues().map((item) => item.querySelector("mark")?.textContent)).toEqual(["不禁", "缓缓"]);
    await click(filter("中"));
    expect(panelText()).toContain("没有符合筛选条件的问题");
    await click(filter("中"));
    await click(filter("虚词"));
    expect(issues()).toHaveLength(6);
  });

  it("点问题滚动到原文并选中命中片段；正文变过就先重扫，不跳错地方", async () => {
    await openPanel();
    const surge = issues().filter((item) => item.textContent?.indexOf("情绪播报") === 0)[0];
    expect(surge.textContent).toContain("第 7 行");
    await click(surge.querySelector("button") as HTMLElement);
    expect(editor.handle.revealLineRange).toHaveBeenLastCalledWith({ startLine: 7, endLine: 7, column: 3, length: "心中涌起一阵寒意".length });

    editor.handle.revealLineRange.mockClear();
    act(() => editor.type(`新加一行\n${editor.text}`));
    await click(issues().filter((item) => item.textContent?.indexOf("情绪播报") === 0)[0].querySelector("button") as HTMLElement);
    expect(editor.handle.revealLineRange).not.toHaveBeenCalled();
    expect(mocks.toast.info).toHaveBeenLastCalledWith("正文刚改过，已重新扫描，请再点一次");
    const moved = issues().filter((item) => item.textContent?.indexOf("情绪播报") === 0)[0];
    expect(moved.textContent).toContain("第 8 行");
    await click(moved.querySelector("button") as HTMLElement);
    expect(editor.handle.revealLineRange).toHaveBeenCalledTimes(1);
  });

  it("水词可以逐条删，也可以一次清除；每次都是一步写入，能整体撤回", async () => {
    await openPanel();
    await click(button(/^一键清除 2 处/));
    expect(editor.handle.applyLineEdits).toHaveBeenCalledTimes(1);
    expect(editor.text).toContain("沈砚嘴角勾起一抹冷笑，握紧了刀。");
    expect(editor.text).toContain("柳七心中涌起一阵寒意，退到门边。");
    expect(editor.handle.flushSave).toHaveBeenCalledTimes(1);
    expect(statusBar()?.textContent).toContain("已清除 2 处水词");
    expect(issues().some((item) => item.querySelector("mark")?.textContent === "不禁"), "写入后立刻重扫").toBe(false);

    await click(button("撤回"));
    expect(editor.text).toBe(CHAPTER);
    expect(statusBar()).toBeNull();

    await click(buttons("删除虚词")[0]);
    expect(editor.text).toBe(CHAPTER.replace("不禁", ""));
    expect(statusBar()?.textContent).toContain("已删除“不禁”");
  });

  it("写入之后又打了字，就不再提供撤回", async () => {
    await openPanel();
    await click(buttons("删除虚词")[0]);
    vi.useFakeTimers();
    act(() => editor.type(`${editor.text}又写了一句。`));
    act(() => { vi.advanceTimersByTime(800); });
    expect(statusBar()).toBeNull();
    expect(editor.handle.undoLastEdit).not.toHaveBeenCalled();
  });

  it("正文已变导致对不上时什么都不写", async () => {
    await openPanel();
    act(() => editor.type(CHAPTER.replace("不禁", "忍不住")));
    const changed = editor.text;
    await click(button(/^一键清除 2 处/));
    expect(editor.text).toBe(changed);
    expect(editor.handle.flushSave).not.toHaveBeenCalled();
    expect(mocks.toast.warning).toHaveBeenLastCalledWith("正文已经改动，没有写入，请重新核对");
  });

  it("只读笔记照样质检和定位，但不给任何写入按钮", async () => {
    canWrite = false;
    await openPanel();
    expect(issues()).toHaveLength(6);
    expect(buttons(/删除虚词|一键清除|AI 改写/)).toHaveLength(0);
  });

  it("没有作品时规则存在本机，下次打开仍然有效", async () => {
    await openPanel();
    await click(button("规则"));
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("规则只保存在这台设备");
    await fill(field<HTMLTextAreaElement>("禁用词"), "铜钱、刀");
    await fill(field<HTMLTextAreaElement>("放行词"), "不禁");
    await fill(field("墙文字数"), "120");
    await click(button("保存"));
    expect(JSON.parse(localStorage.getItem("nowen.novel.rules") || "{}")).toEqual({
      bannedWords: ["铜钱", "刀"], ignoredWords: ["不禁"], thresholds: { wallTextChars: 120 },
    });
    const marks = issues().map((item) => item.querySelector("mark")?.textContent);
    expect(marks).toContain("刀");
    expect(marks).not.toContain("不禁");

    act(() => root.unmount());
    root = createRoot(host);
    await openPanel();
    expect(issues().map((item) => item.querySelector("mark")?.textContent)).toContain("刀");
  });

  it("连不上设定库时质检照常，重试后恢复", async () => {
    offline = true;
    detail = book();
    await openPanel();
    expect(document.body.textContent).toContain("连不上设定库，本地质检照常可用");
    expect(issues()).toHaveLength(6);
    offline = false;
    await click(button("重试"));
    await until(() => expect(button("切换作品").textContent).toBe("长夜行"));
  });
});

/* ------------------------------------------------------------------ 作品与设定库 */

describe("作品设定库", () => {
  it("自动识别作品，角色表立刻用于对话指纹，超期伏笔温和提示", async () => {
    detail = book();
    await openPanel();
    expect(button("切换作品").textContent).toBe("长夜行");
    const list = mocks.server.mock.calls[0][0] as string;
    expect(list).toContain("workspaceId=personal");
    expect(list).toContain("noteId=note");

    await tab("对话指纹");
    const rows = Array.from(document.querySelectorAll("tbody tr")).map((row) => Array.from(row.children).map((cell) => cell.textContent));
    expect(rows).toContainEqual(["沈砚", "1", "5/4", "0%", "0%", "0%", "1", "0"]);
    expect(rows).toContainEqual(["柳七", "1", "9", "0%", "0%", "0%", "0", "1"]);
    await click(issues().filter((item) => item.textContent?.indexOf("第 5 行") !== -1)[0].querySelector("button") as HTMLElement);
    expect(editor.handle.revealLineRange).toHaveBeenLastCalledWith({ startLine: 5, endLine: 5, column: 5, length: 2 });

    await click(button(/1 条伏笔过了预期章节/));
    expect(panelText()).toContain("半枚铜钱");
    expect(panelText(), "标题是第十二章，预期第 10 章").toContain("超期 2 章");
  });

  it("严格模式即时生效并存进作品", async () => {
    detail = book();
    await openPanel();
    const strict = () => document.querySelector("[role=switch]") as HTMLElement;
    expect(strict().getAttribute("aria-checked")).toBe("false");
    await click(strict());
    expect(strict().getAttribute("aria-checked")).toBe("true");
    await until(() => expect(sent("PUT", "/projects/p1")).toHaveLength(1));
    expect(sent("PUT", "/projects/p1")[0].body).toEqual({ rules: { strictMode: true } });
    expect(strict().getAttribute("aria-checked")).toBe("true");
  });

  it("新建作品默认关联当前笔记本，并带上标题里的章节号", async () => {
    await openPanel();
    expect(button("切换作品").textContent).toBe("未关联作品");
    await click(button("新建作品"));
    const dialog = document.querySelector("[role=dialog]") as HTMLElement;
    expect(button("笔记本：长夜行", dialog).getAttribute("aria-pressed")).toBe("true");
    await fill(field("书名", dialog), "长夜行");
    await click(button("保存", dialog));
    await until(() => expect(button("切换作品").textContent).toBe("长夜行"));
    expect(sent("POST", "/projects")[0].body).toEqual({
      title: "长夜行", synopsis: "", currentChapter: 12, notebookId: "nb-book", tagId: null, workspaceId: null,
    });
  });

  it("新增、修改、删除角色后，列表和质检用的都是最新设定", async () => {
    detail = book();
    await openPanel();
    await tab("设定库");
    await click(button("新增角色"));
    await fill(field("姓名"), "哑巴");
    await fill(field("别名"), "掌柜、老吴");
    await fill(field<HTMLTextAreaElement>("口头禅"), "嗯，不急。\n等着。");
    await click(button("保存"));
    await until(() => expect(buttons("编辑角色 哑巴")).toHaveLength(1));
    expect(sent("POST", "/projects/p1/characters")[0].body).toMatchObject({
      name: "哑巴", aliases: ["掌柜", "老吴"], catchphrases: ["嗯，不急。", "等着。"], maxSentenceChars: null,
    });

    await click(button("编辑角色 沈砚"));
    expect(field<HTMLTextAreaElement>("绝不说的词").value).toBe("太早");
    await fill(field<HTMLTextAreaElement>("绝不说的词"), "");
    await fill(field<HTMLTextAreaElement>("伤势"), "已痊愈");
    await click(button("保存"));
    await until(() => expect(panelText()).toContain("伤势 已痊愈"));
    await tab("对话指纹");
    expect(panelText(), "改了禁用词，越界告警随之消失").not.toContain("第 5 行");

    await tab("设定库");
    await click(button("编辑角色 柳七"));
    await click(button("删除"));
    await until(() => expect(buttons("编辑角色 柳七")).toHaveLength(0));
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(sent("DELETE", "/projects/p1/characters/c2")).toHaveLength(1);
  });

  it("伏笔一键推进状态，保存失败时说明原因并保留填写内容", async () => {
    detail = book();
    await openPanel();
    await tab("设定库");
    await tab("伏笔");
    await click(buttons("推进")[0]);
    await until(() => expect(panelText()).toContain("已推进"));
    expect(sent("POST", "/projects/p1/foreshadowings/f1/status")[0].body).toEqual({ status: "advanced", chapter: 12 });

    await click(button("新增伏笔"));
    await fill(field("标题"), "半枚铜钱");
    mocks.server.mockImplementationOnce(async () => json({ error: "重名", code: "NOVEL_NAME_CONFLICT" }, 409));
    await click(button("保存"));
    await until(() => expect(mocks.toast.error).toHaveBeenLastCalledWith("已经有同名的角色或伏笔"));
    expect(field("标题").value).toBe("半枚铜钱");
  });

  it("只读成员能看设定、能自己切严格模式，但没有任何修改入口", async () => {
    detail = book();
    detail.project.canEdit = false;
    detail.project.canDelete = false;
    await openPanel();
    await click(document.querySelector("[role=switch]") as HTMLElement);
    expect(document.querySelector("[role=switch]")?.getAttribute("aria-checked")).toBe("true");
    await tab("设定库");
    expect(panelText()).toContain("沈砚");
    expect(buttons(/新增角色/)).toHaveLength(0);
    expect(button("编辑角色 沈砚").disabled).toBe(true);
    await click(button("作品操作"));
    expect(buttons(/编辑作品信息|导入 JSON 到本作品|删除作品/)).toHaveLength(0);
    expect(requests.every((item) => item.method === "GET")).toBe(true);
  });

  it("导出下载整书 JSON", async () => {
    detail = book();
    await openPanel();
    await click(button("作品操作"));
    mocks.server.mockImplementationOnce(async () => json({ format: "nowen-novel", title: "长夜行" }));
    await click(button("导出 JSON"));
    await until(() => expect(mocks.saveAs).toHaveBeenCalledTimes(1));
    const [blob, fileName] = mocks.saveAs.mock.calls[0] as [Blob, string];
    expect(fileName).toBe("长夜行.novel.json");
    expect(blob.type).toBe("application/json");
  });

  it("上下文包随勾选变化，可以复制，也能带去起稿", async () => {
    detail = book();
    await openPanel();
    await tab("设定库");
    await tab("上下文包");
    const preview = () => document.querySelector("details pre")?.textContent || "";
    expect(preview()).toContain("柳七");
    await fill(field<HTMLTextAreaElement>("本章意图"), "夜探当铺，拿到账本");
    await click(button("柳七"));
    expect(preview()).not.toContain("柳七");
    expect(preview()).toContain("夜探当铺，拿到账本");
    await click(button("复制"));
    expect(mocks.copyText).toHaveBeenLastCalledWith(preview());

    await click(button("带入 AI 写作"));
    reply = () => sse("## 节拍一\n沈砚翻墙。");
    await click(button("拆节拍"));
    await until(() => expect(buttons("带入起稿")).toHaveLength(1));
    const body = aiRequest(0);
    expect(body).toMatchObject({ action: "beat_sheet", projectId: "p1", context: { chapterNumber: 12, intent: "夜探当铺，拿到账本", characters: ["c1"] } });
    expect(Object.keys(body)).not.toContain("messages");
  });
});

/* ------------------------------------------------------------------ AI 写作 */

describe("AI 写作", () => {
  it("节拍表带入起稿，正文预览后由作者确认，一步写到文末", async () => {
    detail = book();
    await openPanel();
    await tab("AI 写作");
    reply = () => sse("1. 沈砚翻墙进当铺\n2. 掌柜点灯");
    await click(button("拆节拍"));
    await until(() => expect(buttons("带入起稿")).toHaveLength(1));
    await click(button("带入起稿"));
    expect(field<HTMLTextAreaElement>("节拍表").value).toBe("1. 沈砚翻墙进当铺\n2. 掌柜点灯");

    reply = () => sse("墙头的瓦是松的。\n\n沈砚没敢踩第二脚。");
    await click(button("开始起稿"));
    await until(() => expect(buttons("接在文末")).toHaveLength(1));
    const body = aiRequest(1);
    expect(body).toMatchObject({ action: "draft", beats: "1. 沈砚翻墙进当铺\n2. 掌柜点灯", targetWords: 3000, continueFromText: true });
    expect(body.lines?.[2], "带的是编辑器里未保存的正文，且只有文本与类型").toEqual({ text: "沈砚嘴角勾起一抹冷笑，不禁握紧了刀。", kind: "prose" });
    expect(document.querySelector("ins")?.textContent).toBe("墙头的瓦是松的。\n\n沈砚没敢踩第二脚。");
    expect(editor.text, "确认之前不动正文").toBe(CHAPTER);

    await click(button("接在文末"));
    expect(editor.text).toBe(`${CHAPTER}\n\n墙头的瓦是松的。\n\n沈砚没敢踩第二脚。`);
    await click(button("撤回"));
    expect(editor.text).toBe(CHAPTER);
  });

  // 只送出第 3 行起的正文，模型返回的也不含标题
  const POLISHED = CHAPTER.split("\n").slice(2).join("\n")
    .replace("沈砚嘴角勾起一抹冷笑，不禁握紧了刀。", "沈砚握紧了刀。")
    .replace("柳七心中涌起一阵寒意，缓缓退到门边。", "柳七退到门边，手心全是汗。")
    .replace("雨停了。这仅仅是开始。", "雨停了。");

  async function polish(output = POLISHED) {
    detail = book();
    await openPanel();
    await tab("AI 写作");
    await tab("清洗");
    reply = () => sse(output);
    await click(button("清洗全章"));
    await until(() => expect(buttons(/^写入选中的/)).toHaveLength(1));
  }

  it("清洗结果逐处红绿对比，只写入勾选的改动，并预估写入后的评分", async () => {
    await polish();
    const body = aiRequest(0);
    expect(body).toMatchObject({ action: "deai_polish", noteId: "note", projectId: "p1", range: { startLine: 3, endLine: 11 } });
    const review = document.querySelector("section[aria-label=清洗改动]") as HTMLElement;
    expect(Array.from(review.querySelectorAll("li")).map((item) => [
      Array.from(item.querySelectorAll("del")).map((part) => part.textContent).join(""),
      Array.from(item.querySelectorAll("ins")).map((part) => part.textContent).join(""),
    ])).toEqual([
      ["嘴角勾起一抹冷笑，不禁", ""],
      ["心中涌起一阵寒意，缓缓", "，手心全是汗"],
      ["这仅仅是开始。", ""],
    ]);
    const preview = () => Number(document.querySelector("[data-testid=novel-preview-score]")?.textContent);
    const all = preview();
    expect(all).toBeLessThan(30);

    await click(review.querySelectorAll<HTMLInputElement>("input[type=checkbox]")[1]);
    expect(preview(), "少改一处，预估分随之变高").toBeGreaterThan(all);
    await click(button("写入选中的 2 处"));
    expect(editor.handle.applyLineEdits).toHaveBeenCalledTimes(1);
    expect(editor.text).toBe(CHAPTER.replace("沈砚嘴角勾起一抹冷笑，不禁握紧了刀。", "沈砚握紧了刀。").replace("这仅仅是开始。", ""));
    expect(document.querySelector("section[aria-label=清洗改动]")).toBeNull();
    await click(button("撤回"));
    expect(editor.text).toBe(CHAPTER);
  });

  it("等待期间又改了正文：没受影响的照常写入，改过的那处作废", async () => {
    await polish();
    vi.useFakeTimers();
    act(() => editor.type(editor.text.replace("# 第十二章 夜探当铺\n", "# 第十二章 夜探当铺\n\n起风了。\n").replace("沈砚嘴角勾起一抹冷笑，不禁握紧了刀。", "沈砚冷笑着，不禁握紧了刀。")));
    act(() => { vi.advanceTimersByTime(800); });
    vi.useRealTimers();
    expect(panelText()).toContain("1 处改动已作废");
    await click(button("写入选中的 2 处"));
    expect(editor.text).toContain("起风了。");
    expect(editor.text).toContain("沈砚冷笑着，不禁握紧了刀。");
    expect(editor.text).toContain("柳七退到门边，手心全是汗。");
    expect(editor.text).not.toContain("这仅仅是开始");
  });

  it("模型漏抄了一大段时默认不勾选，提醒作者自己判断", async () => {
    await polish(["沈砚握紧了刀。", "", "“你来得太早。”沈砚说。"].join("\n"));
    expect(panelText()).toContain("返回内容可能不完整");
    expect(panelText()).toContain("可能是漏抄");
    await click(button(/^写入选中的/));
    expect(editor.text, "只采纳真正的改写").toBe(CHAPTER.replace("沈砚嘴角勾起一抹冷笑，不禁握紧了刀。", "沈砚握紧了刀。"));
  });

  it("从质检列表把一行送去改写，只处理这一行", async () => {
    await openPanel();
    reply = () => sse("柳七退到门边。");
    await click(button("AI 改写", issues().filter((item) => item.textContent?.indexOf("情绪播报") === 0)[0]));
    await until(() => expect(buttons("写入选中的 1 处")).toHaveLength(1));
    const body = aiRequest(0);
    expect(body).toMatchObject({ action: "deai_polish", range: { startLine: 7, endLine: 7 }, rules: {} });
    expect(body.projectId, "没有作品时带本机规则").toBeUndefined();
    await click(button("写入选中的 1 处"));
    expect(editor.text).toBe(CHAPTER.replace("柳七心中涌起一阵寒意，缓缓退到门边。", "柳七退到门边。"));
  });

  it("边生成边显示，可以停止；停下后已写出的内容仍可使用", async () => {
    detail = book();
    await openPanel();
    await tab("AI 写作");
    let feed!: ReadableStreamDefaultController<Uint8Array>;
    reply = () => new Response(new ReadableStream({ start(controller) { feed = controller; } }));
    await click(button("拆节拍"));
    expect(panelText()).toContain("等待模型响应");
    const push = (text: string) => feed.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ t: text })}\n\n`));
    await act(async () => { push("第一拍：翻墙。"); });
    await until(() => expect(panelText()).toContain("第一拍：翻墙。"));
    const signal = mocks.server.mock.calls.filter(([url]) => String(url).indexOf("/ai/stream") > 0)[0][1].signal as AbortSignal;
    await click(button(/^停止/));
    expect(signal.aborted).toBe(true);
    await act(async () => { feed.error(new DOMException("Aborted", "AbortError")); });
    await until(() => expect(buttons("带入起稿")).toHaveLength(1));
    expect(panelText()).toContain("第一拍：翻墙。");
    expect(document.querySelector("[role=alert]"), "主动停止不算出错").toBeNull();
  });

  it("中途断开要说明内容不完整，切走页签不会丢结果", async () => {
    detail = book();
    await openPanel();
    await tab("AI 写作");
    reply = () => new Response(`data: ${JSON.stringify({ t: "写到一半" })}\n\nevent: error\ndata: 模型连接中断\n\nevent: done\ndata: [DONE]\n\n`);
    await click(button("拆节拍"));
    await until(() => expect(document.querySelector("[role=alert]")?.textContent).toBe("模型连接中断"));
    await tab("质检");
    await tab("AI 写作");
    expect(panelText()).toContain("写到一半");
  });

  it("章末状态逐条勾选后回写设定库，带上看到的版本号", async () => {
    detail = book();
    await openPanel();
    await tab("AI 写作");
    await tab("状态提取");
    reply = () => sse(`\`\`\`json\n${JSON.stringify({
      chapter: 12,
      characterUpdates: [{ character: "沈砚", changes: { injury: "左臂刀伤加重", location: "当铺后院" }, reason: "翻墙撕裂伤口" }, { character: "路人甲", changes: { injury: "死" } }],
      newForeshadowings: [{ title: "账本缺页", detail: "撕掉的是第七页", expectedChapter: 20, characters: ["柳七"] }],
      foreshadowingUpdates: [{ foreshadowing: "半枚铜钱", status: "resolved", note: "两半合上" }],
    })}\n\`\`\``);
    await click(button("提取本章变化"));
    await until(() => expect(buttons("回写选中的 4 项")).toHaveLength(1));
    expect(panelText()).toContain("跳过 1 项");
    const review = document.querySelector("section[aria-label=状态变更]") as HTMLElement;
    expect(review.querySelector("del")?.textContent).toBe("左臂刀伤");
    expect(review.querySelector("ins")?.textContent).toBe("左臂刀伤加重");
    await click(review.querySelectorAll<HTMLInputElement>("input[type=checkbox]")[1]);
    await click(button("回写选中的 3 项"));
    await until(() => expect(mocks.toast.success).toHaveBeenLastCalledWith("已回写 3 项"));
    expect(sent("POST", "/projects/p1/state-diff/apply")[0].body).toEqual({
      confirmed: true,
      expectedRevision: 7,
      diff: {
        chapter: 12,
        characterUpdates: [{ character: "c1", changes: { injury: "左臂刀伤加重" }, reason: "翻墙撕裂伤口" }],
        newForeshadowings: [{ title: "账本缺页", detail: "撕掉的是第七页", plantedChapter: 12, expectedChapter: 20, characters: ["c2"] }],
        foreshadowingUpdates: [{ foreshadowing: "f1", status: "resolved", note: "两半合上" }],
      },
    });
    expect(editor.text, "提取状态不动正文").toBe(CHAPTER);
  });

  it("自定义提示词存进作品，恢复默认时从作品里删掉", async () => {
    detail = book();
    await openPanel();
    await tab("AI 写作");
    await tab("清洗");
    const prompt = () => document.querySelector("textarea[aria-label=系统提示词]") as HTMLTextAreaElement;
    const original = prompt().value;
    await fill(prompt(), "你是毒舌编辑。");
    await click(button("保存到作品"));
    await until(() => expect(sent("PUT", "/projects/p1")).toHaveLength(1));
    expect(sent("PUT", "/projects/p1")[0].body).toEqual({ prompts: { deai_polish: "你是毒舌编辑。" } });
    await until(() => expect(panelText()).toContain("已自定义"));
    await click(button("恢复默认"));
    await until(() => expect(sent("PUT", "/projects/p1")).toHaveLength(2));
    expect(sent("PUT", "/projects/p1")[1].body).toEqual({ prompts: {} });
    await until(() => expect(prompt().value).toBe(original));
  });

  it("没有配置 AI 时引导去设置，或复制上下文包给外部客户端", async () => {
    mocks.aiAvailable = false;
    detail = book();
    await openPanel();
    expect(buttons("AI 改写")).toHaveLength(0);
    expect(buttons("删除虚词"), "本地能做的照常").toHaveLength(2);
    await tab("AI 写作");
    expect(panelText()).toContain("还没有可用的 AI 模型");
    expect(button("拆节拍").disabled).toBe(true);
    const opened = vi.fn();
    window.addEventListener("nowen:open-settings", opened);
    await click(button("去配置 AI"));
    window.removeEventListener("nowen:open-settings", opened);
    expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ tab: "ai" });
    await click(button("复制上下文包"));
    expect(mocks.copyText.mock.calls[0][0]).toContain("沈砚");
    expect(sent("POST", "/ai/stream")).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ 切换与窄屏 */

describe("切换笔记与窄屏", () => {
  const switchTo = async (id: string, title: string, text: string) => {
    editor = createEditor(text);
    note = { ...note, id, title };
    await render();
  };

  it("换一篇笔记就按新正文质检，上一章的意图不会带过去，回来时还在", async () => {
    detail = book();
    await openPanel();
    await tab("AI 写作");
    await fill(field<HTMLTextAreaElement>("本章意图"), "夜探当铺");
    await switchTo("note-2", "第十三章 灯灭", "沈砚推开门，灯灭了。");
    expect(field<HTMLTextAreaElement>("本章意图").value).toBe("");
    await fill(field<HTMLTextAreaElement>("本章意图"), "灯灭之后");
    await tab("质检");
    expect(score()).toBe("0");
    await tab("设定库");
    await tab("上下文包");
    expect(field("章节号").value).toBe("13");
    await switchTo("note", "第十二章 夜探当铺", CHAPTER);
    expect(field("章节号").value).toBe("12");
    expect(field<HTMLTextAreaElement>("本章意图").value).toBe("夜探当铺");
  });

  it("生成到一半去翻别的章节：生成不中断，结果只归原来那一章", async () => {
    detail = book();
    await openPanel();
    await tab("AI 写作");
    let feed!: ReadableStreamDefaultController<Uint8Array>;
    reply = () => new Response(new ReadableStream({ start(controller) { feed = controller; } }));
    const push = (text: string) => act(async () => { feed.enqueue(new TextEncoder().encode(text)); });
    await click(button("拆节拍"));
    await push(`data: ${JSON.stringify({ t: "第一拍：翻墙。" })}\n\n`);
    await switchTo("note-2", "第十一章 旧账", "沈砚翻开旧账。");
    expect(panelText()).not.toContain("翻墙");
    expect(button("拆节拍").disabled, "别的章节可以各自生成").toBe(false);
    await push(`data: ${JSON.stringify({ t: "第二拍：对峙。" })}\n\nevent: done\ndata: [DONE]\n\n`);
    await act(async () => { feed.close(); });
    expect(panelText()).not.toContain("对峙");
    await switchTo("note", "第十二章 夜探当铺", CHAPTER);
    await until(() => expect(buttons("带入起稿")).toHaveLength(1));
    expect(panelText()).toContain("第一拍：翻墙。第二拍：对峙。");
  });

  it("编辑器随笔记重建时面板不关、表单不丢；离开编辑器就隐藏，回来恢复原样", async () => {
    detail = book();
    const Toggle = () => {
      const studio = useNovelStudioHost();
      return <button onClick={() => studio?.setOpen(!studio.open)}>{studio?.open ? "收起工坊" : "打开工坊"}</button>;
    };
    const show = (id: string | null) => act(async () => {
      root.render(
        <NovelStudioHost forceEnabled>
          <Toggle />
          {id && <section key={id} data-editor={id}><NovelStudioSlot note={{ ...note, id }} editor={getEditor} runWrite={runWrite} canWrite /></section>}
        </NovelStudioHost>,
      );
    });
    const panel = () => document.querySelector<HTMLElement>("#novel-studio-panel");
    await show("note");
    expect(panel(), "没打开过就不加载").toBeNull();
    await click(button("打开工坊"));
    await until(() => expect(panel()?.textContent).toContain("长夜行"));
    expect(panel()?.closest("[data-editor=note]")).not.toBeNull();
    await tab("设定库");
    await click(button("新增角色"));
    await fill(field("姓名"), "哑巴");

    await show("note-2");
    expect(panel()?.closest("[data-editor=note-2]")).not.toBeNull();
    expect(panel()?.hidden).toBe(false);
    expect(field("姓名").value).toBe("哑巴");

    await show(null);
    expect(panel()).toBeNull();
    await show("note");
    expect(panel()?.hidden).toBe(false);
    expect(field("姓名").value).toBe("哑巴");
    await click(button("收起工坊"));
    expect(panel()?.hidden).toBe(true);
  });

  it("换到别的笔记本时不再沿用原来的作品，避免改错书", async () => {
    detail = book();
    await openPanel();
    expect(button("切换作品").textContent).toBe("长夜行");
    detail = null;
    note = { ...note, id: "note-3", notebookId: "nb-diary" };
    await render();
    await until(() => expect(button("切换作品").textContent).toBe("未关联作品"));
  });

  const narrowScreen = () => {
    window.matchMedia = ((query: string) => ({ matches: query.indexOf("max-width") >= 0, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia;
  };

  it("手机阅读模式下编辑器只读：写入和撤回都由外层临时放开，焦点留在面板里不弹键盘", async () => {
    narrowScreen();
    editor.readOnly = true;
    runWrite = (write) => {
      editor.readOnly = false;
      try {
        return write();
      } finally {
        editor.readOnly = true;
      }
    };
    await openPanel();
    await click(button(/^一键清除 2 处/));
    expect(editor.text).toContain("沈砚嘴角勾起一抹冷笑，握紧了刀。");
    expect(document.activeElement).toBe(button("关闭"));
    await click(button("撤回"));
    expect(editor.text).toBe(CHAPTER);
    expect(document.activeElement).toBe(button("关闭"));
    expect(editor.handle.applyLineEdits([]), "写完恢复只读").toBe(false);
  });

  it("窄屏下定位后让出画面，可一键回来；返回键先关弹窗再关面板", async () => {
    narrowScreen();
    await openPanel();
    await click(issues()[0].querySelector("button") as HTMLElement);
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    await render();
    expect(document.querySelector("aside")?.hidden).toBe(true);
    await click(button("回到网文工坊"));
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    await render();
    expect(buttons("回到网文工坊")).toHaveLength(0);

    await click(button("规则"));
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
    onOpenChange.mockClear();
    await act(async () => { expect(consumeMobileBack()).toBe(true); });
    expect(onOpenChange, "第一下只关弹窗").not.toHaveBeenCalled();
    await act(async () => { expect(consumeMobileBack()).toBe(true); });
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });
});
