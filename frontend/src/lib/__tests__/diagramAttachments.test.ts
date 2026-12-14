import { describe, expect, it } from "vitest";
import {
  addNodeAttachment,
  formatAttachmentCaption,
  getAttachmentNames,
  MAX_ATTACHMENTS_PER_NODE,
  removeNodeAttachment,
  resolveNodeAttachments,
} from "@/lib/diagram/attachments";
import { getLinkedNoteId, normalizeNodeLink } from "@/lib/diagram/nodeLink";
import { estimateTextWidth } from "@/lib/diagram/text";

const file = (id: string, name = `${id}.pdf`) => ({ id, name, mimeType: "application/pdf", size: 1024 });

describe("node attachments", () => {
  it("reads only usable entries from untrusted data", () => {
    const raw = [file("a"), null, "x", { id: "b" }, { name: "没有编号.pdf" }, { id: 3, name: "数字编号.pdf" }, { id: "c", name: "c.txt", size: "大" }, file("a", "重复.pdf")];
    expect(resolveNodeAttachments(raw)).toEqual([file("a"), { id: "c", name: "c.txt", mimeType: "", size: 0 }]);
    for (const broken of [undefined, null, "a", {}, 5]) expect(resolveNodeAttachments(broken)).toEqual([]);
  });

  it("reads the names that public pages get without ids", () => {
    expect(getAttachmentNames([{ name: "合同.pdf" }, { name: "" }, { name: 5 }, null, file("b")])).toEqual(["合同.pdf", "b.pdf"]);
    expect(getAttachmentNames(undefined)).toEqual([]);
  });

  it("adds a file once, up to the limit, and keeps entries it does not understand", () => {
    const unknown = { future: true };
    const first = addNodeAttachment([unknown], file("a"));
    expect(first).toEqual([unknown, file("a")]);
    expect(addNodeAttachment(first, file("a", "改名.pdf"))).toBe(first);

    const full = Array.from({ length: MAX_ATTACHMENTS_PER_NODE }, (_, index) => file(`f${index}`));
    expect(addNodeAttachment(full.slice(1), file("f0"))).toHaveLength(MAX_ATTACHMENTS_PER_NODE);
    expect(addNodeAttachment(full, file("more"))).toBeNull();
  });

  it("drops the field when the last file is removed", () => {
    expect(removeNodeAttachment([file("a"), file("b")], "a")).toEqual([file("b")]);
    expect(removeNodeAttachment([file("a")], "a")).toBeUndefined();
    expect(removeNodeAttachment(undefined, "a")).toBeUndefined();
  });

  it("shortens the caption to the available width and keeps the file type readable", () => {
    expect(formatAttachmentCaption(["合同.pdf"], 200)).toBe("合同.pdf");
    expect(formatAttachmentCaption(["合同.pdf", "图纸.dwg", "照片.png"], 200)).toBe("合同.pdf +2");

    const long = "二零二六年度设备采购合同最终签字版.pdf";
    for (const width of [60, 90, 140]) {
      const caption = formatAttachmentCaption([long, "b.pdf"], width);
      expect(estimateTextWidth(caption, 11)).toBeLessThanOrEqual(width);
      expect(caption).toMatch(/^二.*…pdf \+1$/);
    }
    // 连一个字都放不下时只留数量，图标仍然说明这里有附件。
    expect(formatAttachmentCaption([long, "b.pdf"], 24)).toBe("+1");
    expect(formatAttachmentCaption([long], 10)).toBe("");
  });
});

describe("node links", () => {
  it("recognizes links to notes in this app", () => {
    expect(getLinkedNoteId("/notes/8f14e45f-ceea-467f-a0e6-1a2b3c4d5e6f")).toBe("8f14e45f-ceea-467f-a0e6-1a2b3c4d5e6f");
    expect(getLinkedNoteId(" /notes/onboarding-v1-%E6%AC%A2 ")).toBe("onboarding-v1-欢");
    for (const link of ["https://example.com/notes/1", "/mindmaps/1", "/notes/", "/notes/a/b", "", undefined, 5]) {
      expect(getLinkedNoteId(link)).toBeNull();
    }
  });

  it("only completes plain web addresses", () => {
    expect(normalizeNodeLink("example.com/a")).toBe("https://example.com/a");
    expect(normalizeNodeLink("localhost:3000")).toBe("https://localhost:3000");
    for (const link of ["http://a.test", "obsidian://open?vault=x", "mailto:a@b.test", "tel:10086", "/notes/abc", "/mindmaps/abc", "#part", ""]) {
      expect(normalizeNodeLink(` ${link} `)).toBe(link);
    }
    for (const link of ["javascript:alert(1)", "JavaScript://%0aalert(1)", "data:text/html,x", "vbscript://x"]) {
      expect(normalizeNodeLink(link)).toBe(`https://${link}`);
    }
  });
});
