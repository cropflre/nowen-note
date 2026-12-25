import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type Database from "better-sqlite3";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-md-structures-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");
process.env.ELECTRON_USER_DATA = tmpDir;

let db: Database.Database;
let closeDb: () => void;
let noteBlocks: typeof import("../src/lib/noteBlocks");
let blockPatch: typeof import("../src/lib/markdownBlockPatch");
let noteLinks: typeof import("../src/lib/noteLinks");

test.before(async () => {
  const [schema, blocks, patch, links] = await Promise.all([
    import("../src/db/schema"), import("../src/lib/noteBlocks"), import("../src/lib/markdownBlockPatch"), import("../src/lib/noteLinks"),
  ]);
  db = schema.getDb(); closeDb = schema.closeDb; noteBlocks = blocks; blockPatch = patch; noteLinks = links;
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES ('md-user', 'md-user', 'hash')").run();
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES ('md-book', 'md-user', 'Structures')").run();
});

test.after(() => {
  closeDb?.();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** Saves a Markdown note through the block model, the same path every note save takes. */
function save(content: string) {
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, version) VALUES (?, 'md-user', 'md-book', 'T', ?, '', 'markdown', 1)").run(id, content);
  const first = noteBlocks.syncNoteBlocks(db, id, content, "markdown");
  const stored = (db.prepare("SELECT content FROM notes WHERE id = ?").get(id) as { content: string }).content;
  assert.equal(stored, first.content);
  // Saving the result again must not move or add markers.
  assert.equal(noteBlocks.syncNoteBlocks(db, id, first.content, "markdown").content, first.content);
  return first;
}

test("GFM tables are one block whose ID ends the last row", () => {
  const result = save("Intro\n\n| H1 | H2 |\n| --- | --- |\n| a \\| b | `x` |\n\nOutro");
  const table = result.blocks.find((block) => block.blockType === "table");
  assert.ok(table);
  // GFM ignores the extra cell the marker forms, the same form the editor writes when converting to Markdown
  assert.equal(result.content, `Intro ^${result.blocks[0].blockId}\n\n| H1 | H2 |\n| --- | --- |\n| a \\| b | \`x\` | ^${table.blockId}\n\nOutro ^${result.blocks[2].blockId}`);
  assert.equal(table.plainText, "H1 H2 a | b `x`");
  const parsed = blockPatch.parseMarkdownPatchDocument(result.content);
  assert.equal(parsed.blocks.find((block) => block.blockId === table.blockId)?.content, "| H1 | H2 |\n| --- | --- |\n| a \\| b | `x` |");
});

test("existing table IDs are kept as written", () => {
  const content = "| H1 | H2 |\n| --- | --- |\n| a | b | ^blk_tableown01";
  const result = save(content);
  assert.equal(result.content, content);
  assert.deepEqual(result.blocks.map((block) => [block.blockType, block.blockId, block.plainText]), [["table", "blk_tableown01", "H1 H2 a b"]]);
});

test("a header-only table gets no marker, since its delimiter row cannot carry one", () => {
  const result = save("| H1 | H2 |\n| --- | --- |\n\nAfter");
  const [table, after] = result.blocks;
  assert.deepEqual(result.blocks.map((block) => [block.blockType, block.plainText]), [["table", "H1 H2"], ["paragraph", "After"]]);
  assert.equal(result.content, `| H1 | H2 |\n| --- | --- |\n\nAfter ^${after.blockId}`);
  // Without a marker the ID is kept by content, like any block whose marker is missing
  assert.equal(noteBlocks.syncNoteBlocks(db, table.noteId, result.content, "markdown").blocks[0].blockId, table.blockId);
  // A block patch reads it as part of the next marked block, and fails closed when nothing follows
  assert.equal(blockPatch.parseMarkdownPatchDocument(result.content).blocks[0].content, "| H1 | H2 |\n| --- | --- |\n\nAfter");
  assert.throws(() => blockPatch.parseMarkdownPatchDocument(`After ^${after.blockId}\n\n| H1 | H2 |\n| --- | --- |`), { code: "INVALID_MARKDOWN_DOCUMENT" });
});

test("thematic breaks get no marker and setext headings keep their underline", () => {
  const breaks = save("First\n\n---\n\nSecond\n\n***\n\n- - -\n\nThird");
  const [first, second, third] = breaks.blocks.map((block) => block.blockId);
  assert.equal(breaks.blocks.length, 3);
  assert.equal(breaks.content, `First ^${first}\n\n---\n\nSecond ^${second}\n\n***\n\n- - -\n\nThird ^${third}`);
  const headings = save("Title\n===\n\nSub\n---\n\nBody");
  assert.deepEqual(headings.blocks.map((block) => [block.blockType, block.plainText]), [["heading", "Title"], ["heading", "Sub"], ["paragraph", "Body"]]);
  const [title, sub, body] = headings.blocks.map((block) => block.blockId);
  assert.equal(headings.content, `Title ^${title}\n===\n\nSub ^${sub}\n---\n\nBody ^${body}`);
});

test("multi-line HTML blocks stay whole and never receive markers inside", () => {
  const code = '<pre data-title="demo.js"><code class="language-js">const a = 1;\n\nconst b = 2;</code></pre>';
  const result = save(`${code}\n\nAfter`);
  assert.equal(result.blocks.length, 2);
  assert.equal(result.blocks[0].blockType, "codeBlock");
  // The ID goes on its own line after the closing tag: block patches treat the closing line as inside the HTML.
  assert.equal(result.content, `${code}\n^${result.blocks[0].blockId}\n\nAfter ^${result.blocks[1].blockId}`);
  assert.equal(blockPatch.parseMarkdownPatchDocument(result.content).blocks[0].content, code);
});

test("HTML blocks reuse the ID carried in their data-block-id attribute", () => {
  const aligned = '<p style="text-align:center" data-block-id="blk_center001">Body</p>';
  const titled = '<pre data-title="t" data-block-id="blk_code00001"><code>x</code></pre>';
  const table = '<table data-block-id="blk_table0002"><tbody><tr><td><p>x</p></td></tr></tbody></table>';
  const result = save([aligned, titled, table].join("\n\n"));
  assert.equal(result.content, `${aligned} ^blk_center001\n\n${titled} ^blk_code00001\n\n${table} ^blk_table0002`);
  assert.deepEqual(result.blocks.map((block) => [block.blockType, block.blockId]), [["paragraph", "blk_center001"], ["codeBlock", "blk_code00001"], ["table", "blk_table0002"]]);
});

test("a multi-line HTML block keeps its ID when its content changes", () => {
  for (const block of ["<details>\n<summary>More</summary>\nold\n</details>", '<pre data-title="t"><code>old\n\nline</code></pre>']) {
    const before = save(`${block}\n\nAfter`);
    const [html] = before.blocks;
    assert.ok(before.content.startsWith(`${block}\n^${html.blockId}\n\n`));
    const edited = before.content.replace("old", "new");
    const after = noteBlocks.syncNoteBlocks(db, html.noteId, edited, "markdown");
    assert.equal(after.content, edited);
    assert.equal(after.blocks[0].blockId, html.blockId);
  }
});

test("ordered list items with a ) delimiter are list items", () => {
  // The editor alternates . and ) so that adjacent ordered lists stay apart
  const result = save("1. one\n2. two\n\n1) again");
  assert.deepEqual(result.blocks.map((block) => [block.blockType, block.plainText]), [["listItem", "one"], ["listItem", "two"], ["listItem", "again"]]);
  const [one, two, again] = result.blocks.map((block) => block.blockId);
  assert.equal(result.content, `1. one ^${one}\n2. two ^${two}\n\n1) again ^${again}`);
  // Links are attributed to the item they appear in, as with "." items
  const first = "11111111-2222-4333-8444-555555555555", second = "99999999-2222-4333-8444-555555555555";
  const links = noteLinks.extractNoteLinksFromContent(`1) see [[note:${first}]] ^blk_olsrc0001\n2) and [[note:${second}]] ^blk_olsrc0002`);
  assert.deepEqual(links.map((link) => [link.targetNoteId, link.sourceBlockId]), [[first, "blk_olsrc0001"], [second, "blk_olsrc0002"]]);
});

test("block math is one block whose ID sits on its own line after the closing $$", () => {
  const result = save("Intro\n\n$$\na + b\n$$\n\nOutro");
  const [intro, math, outro] = result.blocks;
  assert.deepEqual(result.blocks.map((block) => [block.blockType, block.plainText]), [["paragraph", "Intro"], ["mathBlock", "a + b"], ["paragraph", "Outro"]]);
  assert.equal(result.content, `Intro ^${intro.blockId}\n\n$$\na + b\n$$\n^${math.blockId}\n\nOutro ^${outro.blockId}`);
  // A marker on the closing line kept the formula open, and block patches refused the whole note
  assert.equal(blockPatch.parseMarkdownPatchDocument(result.content).blocks[1].content, "$$\na + b\n$$");
});

test("a marker that older saves put on the closing $$ moves to its own line and keeps its ID", () => {
  const id = "blk_11111111-2222-4333-8444-555555555555";
  const result = save(`$$\na + b\n$$ ^${id}\n\nAfter`);
  assert.equal(result.blocks[0].blockId, id);
  assert.equal(result.content, `$$\na + b\n$$\n^${id}\n\nAfter ^${result.blocks[1].blockId}`);
});

test("block math keeps its ID when the formula changes", () => {
  const before = save("$$\na + b\n$$\n\nAfter");
  const [math] = before.blocks;
  const edited = before.content.replace("a + b", "a + c");
  const after = noteBlocks.syncNoteBlocks(db, math.noteId, edited, "markdown");
  assert.equal(after.content, edited);
  assert.equal(after.blocks[0].blockId, math.blockId);
});

test("markers older saves wrote inside a multi-line HTML block are removed and its own ID moves after it", () => {
  const junk = "blk_11111111-2222-4333-8444-555555555555", own = "blk_99999999-2222-4333-8444-555555555555";
  const code = '<pre data-title="x"><code>line1\n\nline2</code></pre>';
  const result = save(`<pre data-title="x"><code>line1 ^${junk}\n\nline2</code></pre> ^${own}\n\nAfter`);
  assert.equal(result.content, `${code}\n^${own}\n\nAfter ^${result.blocks[1].blockId}`);
  assert.deepEqual(result.blocks.slice(0, 1).map((block) => [block.blockType, block.blockId, block.plainText]), [["codeBlock", own, "line1 line2"]]);
  assert.equal(blockPatch.parseMarkdownPatchDocument(result.content).blocks[0].content, code);

  // Old saves also gave single lines inside other HTML blocks markers of their own
  const details = save(`<details>\n<summary>More</summary>\n- item ^${junk}\n</details> ^${own}\n\nAfter`);
  assert.ok(details.content.startsWith(`<details>\n<summary>More</summary>\n- item\n</details>\n^${own}\n\n`));
  assert.equal(details.blocks[0].blockId, own);

  // Text that only looks like a marker, and a single-line block's own marker, stay as written
  for (const kept of ['<pre data-title="x"><code>a ^blk_custom01\n\nb</code></pre>', `<p style="text-align: center;">x</p> ^${own}`]) {
    assert.ok(save(`${kept}\n\nAfter`).content.startsWith(kept));
  }
});

const A = "blk_11111111-2222-4333-8444-555555555555", B = "blk_99999999-2222-4333-8444-555555555555";

test("a fence that is not closed yet gets no marker, however often it is saved", () => {
  for (const open of ["Intro\n\n```js\nconst a = 1;", "Intro\n\n```", "Intro\n\n~~~\na\n\nb\n"]) {
    const result = save(open);
    assert.equal(result.content, open.replace("Intro", `Intro ^${result.blocks[0].blockId}`));
    assert.deepEqual(result.blocks.map((block) => block.blockType), ["paragraph", "codeBlock"]);
  }
  // Every earlier save left one more marker at the end, inside the code
  assert.equal(save(`\`\`\`js\nconst a = 1;\n^${A}\n^${A}\n^${B}`).content, "```js\nconst a = 1;");
  assert.equal(save(`\`\`\`js\nconst a = 1;\n^${A}\n`).content, "```js\nconst a = 1;\n");
  // Once the fence is closed the block gets its marker behind it, and marker-like text inside stays as written
  const closed = save(`\`\`\`\nsample ^${A}\n^${B}\n\`\`\``);
  assert.equal(closed.content, `\`\`\`\nsample ^${A}\n^${B}\n\`\`\`\n^${closed.blocks[0].blockId}`);
});

test("code that starts on a list item or quote line never receives markers inside", () => {
  for (const [code, plainText, type] of [
    ["- ```js\n  a\n\n  b\n  ```", "a\n\nb", "listItem"],
    ["1. ~~~\n   a\n   ~~~", "a", "listItem"],
    ["- ```js\n\ta\n\t```", "a", "listItem"],
    ["> ```js\n> a\n> ```", "a", "blockquote"],
    ["> - ```\n>   a\n>   ```", "a", "blockquote"],
  ] as const) {
    const result = save(`Intro\n\n${code}\n\nAfter`);
    const [intro, block, after] = result.blocks;
    assert.equal(result.content, `Intro ^${intro.blockId}\n\n${code}\n\nAfter ^${after.blockId}`);
    assert.deepEqual([result.blocks.length, block.blockType, block.plainText], [3, type, plainText]);
  }
  // The item ends where the text is no longer indented, even without a closing fence
  const open = save("- ```js\n  a\n- two\n\nAfter");
  assert.equal(open.content, `- \`\`\`js\n  a\n- two ^${open.blocks[1].blockId}\n\nAfter ^${open.blocks[2].blockId}`);
  // Triple backticks that close on the same line are inline code
  const inline = save("- ```a```\n- two");
  assert.equal(inline.content, `- \`\`\`a\`\`\` ^${inline.blocks[0].blockId}\n- two ^${inline.blocks[1].blockId}`);
});

test("markers older saves wrote into the code of a list item are removed", () => {
  const result = save(`- \`\`\`js ^${A}\n  a ^${B}\n  \`\`\`\n- two\n^${B}\n^${B}`);
  assert.equal(result.content, `- \`\`\`js ^${A}\n  a\n  \`\`\`\n- two ^${result.blocks[1].blockId}\n`);
  assert.equal(result.blocks[0].blockId, A);
  assert.equal(save(`> \`\`\`js ^${A}\n> a ^${B}\n> \`\`\` ^${B}`).content, `> \`\`\`js ^${A}\n> a\n> \`\`\``);
  assert.equal(save(`- \`\`\`\n  a\n  \`\`\`\n^${B}\n^${B}`).content, "- ```\n  a\n  ```\n");
});

test("Windows line endings are read as line breaks", () => {
  const result = save("One\r\n\r\n```js\r\na\r\n```\r\n\r\n| H |\r\n| --- |\r\n| x |\r\n");
  const [one, code, table] = result.blocks;
  assert.deepEqual(result.blocks.map((block) => [block.blockType, block.plainText]), [["paragraph", "One"], ["codeBlock", "a"], ["table", "H x"]]);
  assert.equal(result.content, `One ^${one.blockId}\n\n\`\`\`js\na\n\`\`\`\n^${code.blockId}\n\n| H |\n| --- |\n| x | ^${table.blockId}\n`);
  // Older saves put the marker behind the \r, which took the fence apart
  const healed = save(`One\r ^${A}\n\r\n\`\`\`js\r ^${B}\na\r ^${B}\n\`\`\`\r ^${B}\n`);
  assert.equal(healed.content, `One ^${healed.blocks[0].blockId}\n\n\`\`\`js\na\n\`\`\`\n^${healed.blocks[1].blockId}\n`);
});

test("a copied line gets an ID of its own", () => {
  const result = save(`One ^${A}\n\nOne ^${A}\n\n\`\`\`\nx\n\`\`\`\n^${A}\n\nNew`);
  const ids = result.blocks.map((block) => block.blockId);
  assert.equal(ids[0], A);
  assert.equal(new Set(ids).size, 4);
  assert.equal(result.content, `One ^${A}\n\nOne ^${ids[1]}\n\n\`\`\`\nx\n\`\`\`\n^${ids[2]}\n\nNew ^${ids[3]}`);
  // An HTML block pasted twice carries its ID in the attribute, so the copy gets a marker
  const html = '<p style="text-align:center" data-block-id="blk_center001">Body</p>';
  const twice = save(`${html}\n\n${html}`);
  assert.equal(twice.content, `${html} ^blk_center001\n\n${html} ^${twice.blocks[1].blockId}`);
  assert.notEqual(twice.blocks[1].blockId, "blk_center001");
  // Names the user typed stay as written
  const typed = save("One ^blk_example_text\n\nTwo ^blk_example_text\n\nNew");
  assert.ok(typed.content.startsWith("One ^blk_example_text\n\nTwo ^blk_example_text\n\nNew ^blk_"));
  assert.equal(new Set(typed.blocks.map((block) => block.blockId)).size, 3);
});
