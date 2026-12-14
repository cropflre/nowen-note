import { describe, expect, it } from "vitest";
import { buildWikiNoteEmbed, buildWikiNoteLink, detectActiveWikiNoteQuery, parseInternalNoteHref, parseNoteLinkQuery, preprocessInternalNoteLinks } from "@/lib/noteLinkSyntax";

const ID = "11111111-1111-4111-8111-111111111111";

describe("note link syntax", () => {
  it("splits search title and fixed alias", () => {
    expect(parseNoteLinkQuery("目标笔记|我的别名")).toEqual({ searchText: "目标笔记", alias: "我的别名" });
  });
  it("builds and parses stable block links", () => {
    const source = buildWikiNoteLink(ID, "blk_target", "别名");
    expect(source).toBe(`[[note:${ID}#blk:blk_target|别名]]`);
    expect(parseInternalNoteHref(`note:${ID}#blk:blk_target`)).toEqual({ noteId: ID, blockId: "blk_target" });
  });
  it("detects an active CodeMirror wiki query", () => {
    expect(detectActiveWikiNoteQuery("文字 [[目标|别名", 20, 3)).toEqual({ query: "目标|别名", from: 6, to: 20 });
    expect(detectActiveWikiNoteQuery("文字 【【目标|别名", 20, 3)).toEqual({ query: "目标|别名", from: 6, to: 20 });
  });
  it("uses the latest wiki trigger and stops after either closing bracket pair", () => {
    expect(detectActiveWikiNoteQuery("[[旧 【【新", 7, 0)).toEqual({ query: "新", from: 4, to: 7 });
    expect(detectActiveWikiNoteQuery("【【目标】】", 6, 0)).toBeNull();
    expect(detectActiveWikiNoteQuery("[[目标]]", 6, 0)).toBeNull();
  });
  it("preprocesses links and embeds but preserves fenced code", () => {
    const md = `[[note:${ID}]]\n\n![[note:${ID}#blk:blk_target]]\n\n\`\`\`md\n[[note:${ID}]]\n\`\`\``;
    const html = preprocessInternalNoteLinks(md);
    expect(html).toContain("data-nowen-title-mode=\"auto\"");
    expect(html).toContain("data-nowen-block-embed");
    expect(html).toContain(`\`\`\`md\n[[note:${ID}]]`);
  });
  it("detects ![[ embed trigger, parses # block filter, and builds embed syntax", () => {
    expect(detectActiveWikiNoteQuery("参考 ![[架构#存储", 15, 0)).toEqual({
      query: "架构#存储",
      from: 3,
      to: 15,
      embed: true,
    });
    expect(detectActiveWikiNoteQuery("参考 ！【【架构", 10, 0)).toEqual({
      query: "架构",
      from: 3,
      to: 10,
      embed: true,
    });
    expect(parseNoteLinkQuery("架构设计#数据库|简称")).toEqual({
      searchText: "架构设计",
      blockFilter: "数据库",
      alias: "简称",
    });
    expect(buildWikiNoteEmbed(ID, "blk_h2")).toBe(`![[note:${ID}#blk:blk_h2]]`);
    expect(buildWikiNoteEmbed(ID)).toBe(`![[note:${ID}]]`);
  });
});
