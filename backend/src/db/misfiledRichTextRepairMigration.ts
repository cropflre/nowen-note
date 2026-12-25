import type { Migration } from "./migrations.impl.js";
import { plainTextFromNoteContent } from "../lib/noteBlocks.js";

/** 当成 Markdown 打开过以后，服务器会在末尾补上隐藏编号。 */
const TRAILING_MARKERS_RE = /(?:\s*\^blk_[0-9a-f-]{32,36})+\s*$/i;

/** 整篇都是富文本 JSON 才算；后面又写过别的内容，就已经不是原来那篇了。 */
function richTextOf(content: string): string | null {
  const json = content.replace(TRAILING_MARKERS_RE, "").trim();
  try {
    const doc = JSON.parse(json);
    return doc?.type === "doc" && Array.isArray(doc.content) ? json : null;
  } catch {
    return null;
  }
}

/**
 * 1.4.2–1.6.6 在超长富文本里点一下“同步”，会把整篇按 Markdown 存下，再打开就是一屏代码；
 * 访客在分享页编辑 Markdown、网页笔记也会写成这样。正文没有丢，把格式改回来就能照常打开。
 */
export const misfiledRichTextRepairMigration: Migration = {
  version: 172,
  name: "misfiled-rich-text-repair",
  up(db) {
    const misfiled = db.prepare(`
      SELECT id FROM notes WHERE contentFormat IN ('markdown', 'html') AND substr(content, 1, 13) = '{"type":"doc"'
    `).all() as Array<{ id: string }>;
    if (misfiled.length === 0) return;
    const read = db.prepare("SELECT content FROM notes WHERE id = ?");
    const repair = db.prepare("UPDATE notes SET content = ?, contentText = ?, contentFormat = 'tiptap-json' WHERE id = ?");
    // 每台设备各自修正：不涨版本号，也不当成一次修改同步出去。
    const suppress = db.prepare("UPDATE sync_v2_suppression SET suppressed = ? WHERE id = 1");
    suppress.run(1);
    for (const { id } of misfiled) {
      const content = richTextOf((read.get(id) as { content: string }).content);
      if (content) repair.run(content, plainTextFromNoteContent(content, "tiptap-json"), id);
    }
    suppress.run(0);
  },
};
