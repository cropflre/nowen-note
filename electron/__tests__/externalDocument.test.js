const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const iconv = require("iconv-lite");
const { isDocument, normalizeDocumentInput, openDocument, openDocumentAsync, writeExclusiveCopyAsync, MAX_BYTES } = require("../externalDocument");

function fixture(t, bytes, name = "测试.md") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-doc-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, name);
  fs.writeFileSync(file, bytes, { mode: 0o600 });
  return file;
}

test("DCC-002: 保存并重新打开保留编码、BOM、换行和权限", t => {
  for (const [encoding, addBOM, content] of [
    ["utf-8", true, "中文"], ["utf-8", false, "中文"],
    ["utf-16le", false, "Hello"], ["utf-16le", true, "中文"],
    ["utf-16be", true, "中文"], ["gb18030", false, "简体中文"],
    ["windows-1252", false, "café"],
  ]) {
    const source = content + "\r\n";
    const file = fixture(t, iconv.encode(source, encoding, { addBOM }));
    const session = openDocument(file);
    assert.deepEqual(session.snapshot(), { name: "测试.md", content: source, encoding, hadBom: addBOM });
    for (const next of [source + content, source + "test\r\n"]) {
      assert.equal(session.save(next), "saved");
      assert.deepEqual(fs.readFileSync(file), iconv.encode(next, encoding, { addBOM }));
      assert.equal(openDocument(file).snapshot().content, next);
      assert.equal(session.changed(), false);
    }
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
});

test("DCC-004: 同长度外部修改、删除、换成符号链接时都不能覆盖", t => {
  const file = fixture(t, "aaa", "note.MARKDOWN");
  const original = openDocument(file);
  fs.writeFileSync(file, "bbb");
  assert.equal(original.changed(), true);
  assert.equal(original.save("ccc"), "conflict");
  assert.equal(fs.readFileSync(file, "utf8"), "bbb");
  fs.unlinkSync(file);
  assert.equal(original.save("ccc"), "conflict");
  assert.equal(fs.existsSync(file), false);
  if (process.platform !== "win32") {
    const target = fixture(t, "aaa");
    fs.symlinkSync(target, file);
    assert.equal(original.save("ccc"), "conflict");
    assert.throws(() => openDocument(file));
    assert.equal(fs.readFileSync(target, "utf8"), "aaa");
  }
});

test("DCC-002: 非法文件、无法编码和写入失败都保留原件", t => {
  assert.throws(() => openDocument(fixture(t, "拒绝", "note.pdf")));
  assert.throws(() => openDocument(fixture(t, Buffer.alloc(MAX_BYTES + 1))));
  const bytes = Buffer.from("caf\xe9", "latin1");
  const file = fixture(t, bytes, "test.txt");
  const session = openDocument(file);
  assert.equal(session.save("中文"), "encoding");
  assert.equal(session.save("a".repeat(MAX_BYTES + 1)), "size");
  assert.deepEqual(fs.readFileSync(file), bytes);
  t.mock.method(fs, "renameSync", () => { throw new Error("EIO"); });
  assert.equal(session.save("hello"), "error");
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["test.txt"]);
});

test("DCC-004: 临时文件写完到替换前发生的外部改动也阻止保存", t => {
  const file = fixture(t, "before");
  const session = openDocument(file);
  const flush = fs.fsyncSync;
  t.mock.method(fs, "fsyncSync", fd => {
    flush(fd);
    fs.writeFileSync(file, "external");
  });
  assert.equal(session.save("local"), "conflict");
  assert.equal(fs.readFileSync(file, "utf8"), "external");
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["测试.md"]);
});

test("外部 Office 拒绝旧格式、错误文件头和超限输入，PDF 副本只取最初快照", t => {
  for (const ext of ["doc", "xls", "ppt", "docx", "xlsx", "pptx"]) {
    assert.throws(() => openDocument(fixture(t, "not an archive", "file." + ext)));
  }
  const large = fixture(t, "PK\x03\x04", "table.xlsx");
  fs.truncateSync(large, 20 * 1024 * 1024 + 1);
  assert.throws(() => openDocument(large));
  const file = fixture(t, "%PDF-1.7", "read.pdf");
  const doc = openDocument(file);
  assert.equal(doc.changed(), false);
  fs.writeFileSync(file, "%PDF-1.7 updated");
  assert.equal(doc.changed(), true);
  assert.equal(doc.exportBytes(null).toString(), "%PDF-1.7");
  assert.equal(doc.exportBytes(new ArrayBuffer(4)), null);
});
