import { beforeEach, describe, expect, it } from "vitest";
import { EditorOwnContent } from "@/lib/editorOwnContent";

const editor = {};
const note = (content: string, version = 1, id = "note") => ({ id, content, version });

describe("EditorOwnContent", () => {
  let own: EditorOwnContent;
  const stale = (content: string, version = 1, pending = false) => own.isStaleEcho(note(content, version), editor, pending);
  const emit = (...contents: string[]) => own.emit("note", editor, ...contents);
  const acknowledge = (content: string, saveGeneration: number, version: number) =>
    own.acknowledge({ noteId: "note", version, content, saveGeneration });

  beforeEach(() => {
    own = new EditorOwnContent();
    own.adopt(note(""), editor);
  });

  it("不是自己写出的正文永远按外部内容处理", () => {
    emit("甲");
    expect(stale("别人写的", 1, true)).toBe(false);
  });

  it("写回时还有没发出的输入：按旧内容处理", () => {
    emit("甲");
    expect(stale("甲", 1, true)).toBe(true);
    // 没有新输入时，最新一次写出的正文照常应用（父组件可能规范化过附件地址）。
    expect(stale("甲")).toBe(false);
  });

  it("保存代次递增；之后又发出过且未确认时，早先的回声是旧内容", () => {
    const first = emit("甲");
    const second = emit("甲乙");
    expect(second).toBeGreaterThan(first);
    expect(stale("甲")).toBe(true);
    expect(stale("甲乙")).toBe(false);

    acknowledge("甲", first, 2);
    expect(stale("甲", 2)).toBe(true);
  });

  it("全部确认后，版本不低于已确认版本的旧正文是外部修改", () => {
    emit("甲");
    const second = emit("甲乙");
    acknowledge("甲乙", second, 3);
    expect(stale("甲", 2)).toBe(true);
    expect(stale("甲", 3)).toBe(false);
    expect(stale("甲", 4)).toBe(false);
  });

  it("服务端改写过的正文也认得出，代次沿用原来的那次保存", () => {
    const first = emit("甲");
    emit("甲乙");
    acknowledge("甲(规范化)", first, 2);
    expect(stale("甲(规范化)", 2)).toBe(true);
  });

  it("写回前规范化出的另一种形式同样认得出", () => {
    emit("![](签名地址)", "![](固定地址)");
    expect(stale("![](固定地址)", 1, true)).toBe(true);
  });

  it("交接待保存内容后，早先写出的正文重新按外部内容处理", () => {
    emit("甲");
    emit("甲乙");
    own.handOver("甲乙丙");
    expect(stale("甲", 1, true)).toBe(false);
    expect(stale("甲乙丙", 1, true)).toBe(true);

    emit("甲乙丙丁");
    expect(stale("甲乙丙")).toBe(true);
  });

  it("编辑器载入别处的正文后，早先没确认的写出不再算数", () => {
    emit("甲");
    emit("甲乙");
    own.adopt(note("别处的正文", 5), editor);
    expect(stale("甲", 6)).toBe(false);
  });

  it("自己写出的正文回到编辑器不算服务端确认", () => {
    emit("甲");
    own.adopt(note("甲"), editor);
    emit("甲乙");
    expect(stale("甲")).toBe(true);
  });

  it("只有版本号变化时跟随新版本号", () => {
    emit("甲");
    const second = emit("甲乙");
    own.observe("note", "甲乙", 9);
    acknowledge("甲乙", second, 9);
    own.observe("note", "甲乙", 5);
    expect(stale("甲", 6)).toBe(false);
  });

  it("换了笔记或编辑器实例后什么都不认", () => {
    emit("甲");
    expect(own.isStaleEcho(note("甲", 1, "other"), editor, true)).toBe(false);
    expect(own.isStaleEcho(note("甲"), {}, true)).toBe(false);

    own.adopt(note("", 1, "other"), editor);
    expect(stale("甲", 1, true)).toBe(false);
  });

  it("别的笔记的保存确认不影响当前笔记", () => {
    emit("甲");
    own.acknowledge({ noteId: "other", version: 9, content: "乙", saveGeneration: 1 });
    expect(stale("乙", 1, true)).toBe(false);
    expect(stale("甲")).toBe(false);
  });

  it("只保留最近的若干条，更早的按外部内容处理", () => {
    for (let index = 0; index < 9; index += 1) emit(`正文${index}`);
    expect(stale("正文0", 1, true)).toBe(false);
    expect(stale("正文1", 1, true)).toBe(true);
  });
});
