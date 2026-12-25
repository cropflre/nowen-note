import { afterEach, describe, expect, it } from "vitest";
import {
  addNoteBodyMark, fingerprintNoteContent, forgetSeenBodies, hasWrittenBody, isKnownNoteBody, isPageBody, markNoteBody, rememberPageBody, sameNoteBody,
} from "@/lib/noteBody";

const id = (n: number) => `blk_${n}1111111-1111-4111-8111-111111111111`;
const body = (content: string, contentFormat = "markdown") => ({ title: "标题", content, contentFormat });

/** 左边是编辑器送出去的，右边按后端 `syncNoteBlocks` 的写法补好编号。 */
const SAVED: Record<string, [sent: string, stored: string]> = {
  "段落和文末空行": ["一\n\n二\n", `一 ^${id(1)}\n\n二 ^${id(2)}\n`],
  "只有新段落没有编号": [`一 ^${id(1)}\n\n二`, `一 ^${id(1)}\n\n二 ^${id(2)}`],
  "行尾空格": ["一  \n二  \n\n三 ", `一  \n二   ^${id(1)}\n\n三  ^${id(2)}`],
  "标题和列表": ["# 甲\n===\n- 一\n- [ ] 二", `# 甲 ^${id(1)}\n===\n- 一 ^${id(2)}\n- [ ] 二 ^${id(3)}`],
  "表格": ["| 甲 |\n| --- |\n| 1 |", `| 甲 |\n| --- |\n| 1 | ^${id(1)}`],
  "代码块在中间": ["```\na\n```\n接着写", `\`\`\`\na\n\`\`\`\n^${id(1)}\n接着写 ^${id(2)}`],
  "代码块在文末": ["一\n\n```js\na\n```", `一 ^${id(1)}\n\n\`\`\`js\na\n\`\`\`\n^${id(2)}`],
  "代码块在文末且有空行": ["```js\na\n```\n", `\`\`\`js\na\n\`\`\`\n^${id(1)}\n`],
  "公式和 HTML": ["$$\na\n$$\n\n<div>\n乙\n</div>", `$$\na\n$$\n^${id(1)}\n\n<div>\n乙\n</div>\n^${id(2)}`],
  "挪走放错位置的编号": [`$$\na\n$$ ^${id(1)}\n\n^${id(2)}\n\n乙^${id(3)}`, `$$\na\n$$\n^${id(1)}\n\n\n乙 ^${id(3)}`],
  "Windows 换行": ["一\r\n\r\n二\r\n", `一 ^${id(1)}\n\n二 ^${id(2)}\n`],
  "旧版编号": ["甲 ^blk4e38ed87e6734393a537ba817a91e00f", `甲 ^${id(1)}`],
};

describe("服务器给新段落补上隐藏编号", () => {
  afterEach(forgetSeenBodies);

  it("DCC-004: 只补了隐藏编号的正文，仍然算自己送出去的那一份", () => {
    for (const [name, [sent, stored]] of Object.entries(SAVED)) {
      expect(sameNoteBody(body(stored), body(sent)), name).toBe(true);
      expect(hasWrittenBody(body(stored), { content: sent }), name).toBe(true);
      expect(fingerprintNoteContent(stored), name).toBe(fingerprintNoteContent(sent));
      expect(isKnownNoteBody(body(stored), addNoteBodyMark([], markNoteBody(body(sent)))), name).toBe(true);
    }
    rememberPageBody("note", { ...body("一\n\n二"), version: 3 });
    expect(isPageBody("note", `一 ^${id(1)}\n\n二 ^${id(2)}`)).toBe(true);
  });

  it("DCC-004: 看得见的字、空格和空行有一处不同，就不算同一份", () => {
    const stored = `一 ^${id(1)}\n\n二 ^${id(2)}`;
    for (const other of ["一\n\n三", "一 \n\n二", "一\n二", "一\n\n二\n", "一\n\n二\n\n三", " 一\n\n二", "一"]) {
      expect(sameNoteBody(body(stored), body(other)), JSON.stringify(other)).toBe(false);
      expect(fingerprintNoteContent(stored)).not.toBe(fingerprintNoteContent(other));
    }
    // 代码块里写着的、用户自己起的名字都是正文
    expect(sameNoteBody(body(`\`\`\`\na ^${id(1)}\n\`\`\``), body("```\na\n```"))).toBe(false);
    expect(sameNoteBody(body("一 ^blk_example_text"), body("一"))).toBe(false);
    expect(sameNoteBody(body(stored), body("一\n\n二", "plaintext"))).toBe(false);
  });
});
