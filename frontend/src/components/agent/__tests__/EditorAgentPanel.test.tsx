import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { Note } from "@/types";
import zh from "@/i18n/locales/zh-CN.json";
import en from "@/i18n/locales/en.json";
const mocks = vi.hoisted(() => ({ capabilities: vi.fn(), latest: vi.fn(), get: vi.fn(), create: vi.fn(), approve: vi.fn(), action: vi.fn(), getNote: vi.fn(), getNotes: vi.fn(), createTask: vi.fn(), skills: vi.fn(), streamCopilot: vi.fn(), scope: "account-a", language: "zh-CN" }));
const translate = (key: string, params?: Record<string, unknown>) => {
  // Existing tests assert keys from the original agent namespaces; new visible labels use real locale copy.
  if (mocks.language === "zh-CN" && !key.startsWith("agent.editorUi.")) return key;
  const translations = mocks.language === "en" ? en : zh;
  const value = (key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], translations) as string | undefined) || key;
  return value.replace(/{{(\w+)}}/g, (whole, name) => params ? String(params[name] ?? whole) : whole);
};
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: translate }) }));
vi.mock("@/lib/api", () => ({ api: { agent: mocks, getNote: mocks.getNote, getNotes: mocks.getNotes, createTask: mocks.createTask, aiPrompts: { list: mocks.skills } } }));
vi.mock("@/lib/aiCollaboration", () => ({ collaborationScope: () => mocks.scope }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/editorCopilot", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/editorCopilot")>();
  return { ...actual, streamEditorCopilot: mocks.streamCopilot };
});
import EditorAgentPanel from "../EditorAgentPanel";
import { createAiProvenance, prependAiDeclaration } from "@/lib/aiContentProvenance";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const proposal = { original: "original", result: prependAiDeclaration("improved", "markdown", createAiProvenance("run")), format: "markdown", edits: [{ before: "original", after: "improved" }], token: "a".repeat(64) };
const run = { id: "run", noteId: "note", status: "waiting_approval", steps: [], proposal };
let host: HTMLDivElement, root: Root, current: string, selection: string;
const apply = vi.fn((original: string) => current === original);
const flush = vi.fn();
const replaceSelection = vi.fn(() => true);
const insertCursor = vi.fn(() => true);
const appendMd = vi.fn(() => true);
const prependMd = vi.fn(() => true);
const undoEdit = vi.fn(() => true);
const scrollToText = vi.fn(() => true);
const editor = () => ({
  getSnapshot: () => ({ content: current, contentText: current }),
  getAgentSelection: () => selection,
  applyAgentEdits: apply,
  replaceSelectionWithMarkdown: replaceSelection,
  insertMarkdownAtCursor: insertCursor,
  appendMarkdown: appendMd,
  prependMarkdown: prependMd,
  undoLastEdit: undoEdit,
  scrollToText,
  flushSave: flush,
});
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear(); current = "original"; selection = ""; mocks.scope = "account-a"; mocks.language = "zh-CN";
  mocks.skills.mockResolvedValue({ items: [{ id: "review", name: "Review", prompt: "PRIVATE SKILL" }] });
  mocks.getNotes.mockResolvedValue([]);
  mocks.capabilities.mockResolvedValue({ enabled: true, aiContentLabels: "v1" }); mocks.latest.mockResolvedValue(run);
  mocks.action.mockResolvedValue({ ...run, status: "cancelled", proposal: undefined });
  mocks.streamCopilot.mockImplementation(async (_params: unknown, opts: { onChunk: (d: string) => void }) => {
    opts.onChunk("流式改写结果");
    return "流式改写结果";
  });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
async function render() { await act(async () => root.render(<EditorAgentPanel note={{ id: "note", contentFormat: "markdown" } as Note} editor={editor} onClose={() => {}} />)); }
async function click(label: string) { const button = [...host.querySelectorAll("button")].find(b => b.textContent === label)!; await act(async () => button.click()); }
it("localizes Editor AI controls without changing the original quick-action request", async () => {
  mocks.language = "en";
  selection = "selected source";
  mocks.latest.mockResolvedValue(null);
  await render();
  expect(host.textContent).toContain("Auto-write");
  expect(host.textContent).toContain("Polish and rewrite");
  expect(host.textContent).toContain("Translate to English");
  expect(host.textContent).toContain("selected source");
  expect(host.textContent).not.toContain("润色改写");
  await click("Polish and rewrite");
  expect(mocks.streamCopilot).toHaveBeenCalledWith(expect.objectContaining({
    quickAction: "polish",
    messages: [expect.objectContaining({ role: "user", content: "润色选中内容，让表达更自然专业" })],
  }), expect.anything());
  expect(host.textContent).toContain("Replace selection");
  expect(host.textContent).toContain("流式改写结果");
});
it("does not approve a proposal when newer local typing already exists", async () => {
  await render(); current = "new typing"; await click("agent.accept"); expect(mocks.approve).not.toHaveBeenCalled(); expect(apply).not.toHaveBeenCalled(); expect(flush).not.toHaveBeenCalled();
});
it("rechecks editor content after approval response and never applies over newer typing", async () => {
  let resolve!: (value: unknown) => void; mocks.approve.mockImplementation(() => new Promise(r => { resolve = r; }));
  await render(); await click("agent.accept"); current = "typed while waiting";
  await act(async () => { resolve(proposal); });
  expect(apply).toHaveBeenCalledWith("original", proposal.edits, createAiProvenance("run")); expect(flush).not.toHaveBeenCalled(); expect(mocks.action).toHaveBeenCalledWith("run", "cancel");
});
it("reject leaves editor untouched and previews model HTML as text", async () => {
  mocks.latest.mockResolvedValue({ ...run, proposal: { ...proposal, edits: [{ before: "original", after: '<img src=x onerror="alert(1)">' }] } });
  await render(); expect(host.querySelector("img")).toBeNull(); await click("agent.reject"); expect(apply).not.toHaveBeenCalled(); expect(flush).not.toHaveBeenCalled();
});
it("a late approval after closing never edits the old note", async () => {
  let resolve!: (value: unknown) => void; mocks.approve.mockImplementation(() => new Promise(r => { resolve = r; }));
  await render(); await click("agent.accept"); act(() => root.render(<div />));
  await act(async () => { resolve(proposal); }); expect(apply).not.toHaveBeenCalled(); expect(flush).not.toHaveBeenCalled();
});
it("offers drafting guidance for an empty note without sending a request on shortcut selection", async () => {
  current = ""; mocks.latest.mockResolvedValue(null);
  await render();
  expect(host.textContent).toContain("agent.guidance.empty.title");
  await click("agent.guidance.empty.actions.draft");
  expect(host.querySelector("textarea")!.value).toBe("agent.guidance.empty.prompts.draft");
  expect(mocks.create).not.toHaveBeenCalled(); expect(apply).not.toHaveBeenCalled();
});
it("shows pending capability checks as loading rather than disabled", async () => {
  mocks.capabilities.mockReturnValue(new Promise(() => {}));
  await render();
  expect(host.textContent).toContain("agent.loading");
  expect(host.textContent).not.toContain("agent.disabled");
});
it("distinguishes note and selection scope and never labels a running proposal as an empty state", async () => {
  mocks.latest.mockResolvedValue(null); selection = "original";
  await render();
  expect(host.textContent).toContain("agent.scope.selection");
  await click("agent.guidance.selection.actions.polish");
  expect(host.querySelector("textarea")!.value).toBe("agent.guidance.selection.prompts.polish");
  expect(mocks.create).not.toHaveBeenCalled();
  await act(async () => root.render(<div />));
  selection = ""; mocks.latest.mockResolvedValue(run); await render();
  expect(host.textContent).toContain("agent.scope.note");
  expect(host.textContent).not.toContain("agent.guidance.note.title");
});

async function prepareGeneration() {
  mocks.latest.mockResolvedValue(null); mocks.getNote.mockResolvedValue({ version: 1 });
  mocks.create.mockResolvedValue({ id: "run" }); mocks.get.mockResolvedValue(run);
  await render();
  await click("agent.guidance.note.actions.polish");
}
async function chooseSkill(id: string) {
  const select = host.querySelector('select[aria-label="aiCollaboration.chatSkill"]') as HTMLSelectElement;
  await act(async () => { select.value = id; select.dispatchEvent(new Event("change", { bubbles: true })); });
}
it("sends the selected Skill ID with the editor snapshot and keeps the proposal pending approval", async () => {
  await prepareGeneration(); await chooseSkill("review"); await click("agent.generate");
  expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ noteId: "note", skillId: "review", content: "original", instruction: "agent.guidance.note.prompts.polish", version: 1 }));
  expect(JSON.stringify(mocks.create.mock.calls)).not.toContain("PRIVATE SKILL");
  expect(apply).not.toHaveBeenCalled(); expect(flush).not.toHaveBeenCalled();
  expect(host.textContent).toContain("agent.accept");
});
it("omits the Skill when disabled and clears selection after an account change", async () => {
  await prepareGeneration(); await chooseSkill("review"); await chooseSkill(""); await click("agent.generate");
  expect(mocks.create.mock.calls[0][0].skillId).toBeUndefined();
  await chooseSkill("review"); mocks.scope = "account-b"; mocks.skills.mockResolvedValue({ items: [] });
  await act(async () => window.dispatchEvent(new Event("nowen:token-changed")));
  expect(host.querySelector<HTMLSelectElement>("select")!.value).toBe("");
  expect(host.textContent).not.toContain("Review");
});
it("blocks a late snapshot read after account switch before sending the Skill or note to generation", async () => {
  await prepareGeneration(); await chooseSkill("review");
  let resolve!: (value: unknown) => void; mocks.getNote.mockImplementation(() => new Promise(done => { resolve = done; }));
  await click("agent.generate"); mocks.scope = "account-b";
  await act(async () => resolve({ version: 1 }));
  expect(mocks.create).not.toHaveBeenCalled();
  expect(host.textContent).toContain("aiCollaboration.chatScopeChanged");
});

it("blocks old servers before starting or approving unlabeled writes", async () => {
  mocks.capabilities.mockResolvedValue({ enabled: true });
  await render();
  expect(host.textContent).toContain("agent.errors.AI_LABELING_UNSUPPORTED");
  expect(mocks.latest).not.toHaveBeenCalled();
  expect(apply).not.toHaveBeenCalled();
});

it("streams one-click quick action, applies to selection and supports one-click undo", async () => {
  mocks.latest.mockResolvedValue(null);
  selection = "原文选中段";
  await render();
  await click("润色改写");
  expect(mocks.streamCopilot).toHaveBeenCalledWith(
    expect.objectContaining({ quickAction: "polish", scope: "selection", selectedText: "原文选中段" }),
    expect.any(Object),
  );
  expect(host.textContent).toContain("流式改写结果");
  await click("替换选中");
  expect(replaceSelection).toHaveBeenCalledWith("流式改写结果");
  expect(flush).toHaveBeenCalled();
  await click("一键撤回");
  expect(undoEdit).toHaveBeenCalledTimes(1);
});

it("applies AI-generated title and tags with one click", async () => {
  mocks.latest.mockResolvedValue(null);
  mocks.streamCopilot.mockImplementationOnce(async (_params: unknown, opts: { onChunk: (d: string) => void }) => {
    const output = "标题：季度架构复盘\n标签：架构, 复盘, 规划";
    opts.onChunk(output);
    return output;
  });
  const onApplyTitle = vi.fn(() => true);
  const onApplyTags = vi.fn(() => true);
  await act(async () => root.render(
    <EditorAgentPanel
      note={{ id: "note", contentFormat: "markdown" } as Note}
      editor={editor}
      onClose={() => {}}
      onApplyTitle={onApplyTitle}
      onApplyTags={onApplyTags}
    />,
  ));
  await click("标题与标签");
  expect(host.textContent).toContain("建议标题：季度架构复盘");
  await click("一键应用");
  expect(onApplyTitle).toHaveBeenCalledWith("季度架构复盘");
  expect(onApplyTags).toHaveBeenCalledWith(["架构", "复盘", "规划"]);
});

it("supports Excel, MindMap and PPT specialized quick actions and structured write-back", async () => {
  mocks.latest.mockResolvedValue(null);

  // 1. Excel 表格：生成表格数据 -> 追加到当前表 / 新建工作表
  const excelTable = "| 项目 | 金额 |\n| --- | --- |\n| 研发 | 120 |";
  mocks.streamCopilot.mockImplementationOnce(async (_params: unknown, opts: { onChunk: (d: string) => void }) => {
    opts.onChunk(excelTable);
    return excelTable;
  });
  await act(async () => root.render(
    <EditorAgentPanel note={{ id: "note-xl", noteType: "excel", contentFormat: "excel" } as unknown as Note} editor={editor} onClose={() => {}} />,
  ));
  await click("生成表格数据");
  expect(mocks.streamCopilot).toHaveBeenLastCalledWith(
    expect.objectContaining({ noteId: "note-xl", quickAction: "excel_table" }),
    expect.any(Object),
  );
  await click("追加到当前表");
  expect(appendMd).toHaveBeenCalledWith(excelTable);
  await click("新建工作表");
  expect(insertCursor).toHaveBeenCalledWith(excelTable);

  // 2. 思维导图：不传 noteId，扩展子分支 -> 扩展为子分支
  const outline = "- 性能压测\n  - 首屏加载";
  mocks.streamCopilot.mockImplementationOnce(async (_params: unknown, opts: { onChunk: (d: string) => void }) => {
    opts.onChunk(outline);
    return outline;
  });
  await act(async () => root.render(
    <EditorAgentPanel note={{ id: "mm-1", noteType: "mindmap", contentFormat: "mindmap" } as unknown as Note} editor={editor} onClose={() => {}} />,
  ));
  await click("扩展子分支");
  const mmCall = mocks.streamCopilot.mock.calls.at(-1)?.[0] as Record<string, unknown>;
  expect(mmCall.noteId).toBeUndefined();
  expect(mmCall.quickAction).toBe("mindmap_expand");
  await click("扩展为子分支");
  expect(insertCursor).toHaveBeenLastCalledWith(outline);

  // 3. PPT 演示文稿：生成分页大纲 -> 追加为幻灯片
  const pptOutline = "## 第一页\n- 要点一";
  mocks.streamCopilot.mockImplementationOnce(async (_params: unknown, opts: { onChunk: (d: string) => void }) => {
    opts.onChunk(pptOutline);
    return pptOutline;
  });
  await act(async () => root.render(
    <EditorAgentPanel note={{ id: "note-ppt", contentFormat: "ppt-json" } as Note} editor={editor} onClose={() => {}} />,
  ));
  await click("生成分页大纲");
  await click("追加为幻灯片");
  expect(appendMd).toHaveBeenLastCalledWith(pptOutline);
});

it("supports auto-apply with undo, inline diff preview, todo task sync, save as note, and external quick requests", async () => {
  mocks.latest.mockResolvedValue(null);
  mocks.createTask.mockResolvedValue({ id: "t-1" });
  selection = "旧段落内容";
  const onSaveAsNote = vi.fn(async () => true);
  const onConsume = vi.fn();

  // 1. 外部划词快捷请求自动触发 + 开启自动写入
  const firstReply = "## 改写结果\n- [ ] 完成上线核对\n- [ ] 通知研发团队\n<img src=x onerror=\"alert(1)\">\n这是一段足够长的总结内容用于验证一键存为新笔记功能。";
  mocks.streamCopilot.mockImplementationOnce(async (_params: unknown, opts: { onChunk: (d: string) => void }) => {
    opts.onChunk(firstReply);
    return firstReply;
  });

  await act(async () => root.render(
    <EditorAgentPanel
      note={{ id: "note-p4", title: "发布计划", contentFormat: "markdown" } as Note}
      editor={editor}
      onClose={() => {}}
      onSaveAsNote={onSaveAsNote}
      pendingRequest={{ id: 101, quickAction: "polish", focusInput: true }}
      onConsumePendingRequest={onConsume}
    />,
  ));

  expect(onConsume).toHaveBeenCalledTimes(1);
  // 验证安全 Markdown 渲染不会注入原始 HTML
  expect(host.querySelector("img")).toBeNull();
  expect(host.textContent).toContain("改写结果");

  // 2. 切换选区「对比原文」红绿 Diff 预览
  await click("对比原文");
  expect(host.querySelector("del")?.textContent).toContain("旧段落内容");
  expect(host.querySelector("ins")).not.toBeNull();
  await click("看预览");

  // 3. 识别待办并一键同步到任务中心
  expect(host.textContent).toContain("识别到 2 条待办事项");
  await click("同步到任务");
  expect(mocks.createTask).toHaveBeenCalledTimes(2);
  expect(mocks.createTask).toHaveBeenCalledWith({ title: "完成上线核对", noteId: "note-p4" });

  // 4. 一键存为新笔记
  await click("存为新笔记");
  expect(onSaveAsNote).toHaveBeenCalledWith("改写结果", firstReply);

  // 5. 开启「自动写入」后点击快捷动作自动替换选中并可一键撤回
  replaceSelection.mockClear();
  mocks.streamCopilot.mockImplementationOnce(async (_params: unknown, opts: { onChunk: (d: string) => void }) => {
    opts.onChunk("自动写入的新文案");
    return "自动写入的新文案";
  });
  await click("自动写入");
  await click("润色改写");
  expect(replaceSelection).toHaveBeenCalledWith("自动写入的新文案");
  expect(host.textContent).toContain("已自动替换选中内容");
  await click("一键撤回");
  expect(undoEdit).toHaveBeenCalled();

  // 6. 追问微调胶囊（更简洁）直接发起多轮追问
  mocks.streamCopilot.mockImplementationOnce(async (_params: unknown, opts: { onChunk: (d: string) => void }) => {
    opts.onChunk("更简洁版");
    return "更简洁版";
  });
  await click("更简洁");
  expect(host.textContent).toContain("更简洁版");
});
