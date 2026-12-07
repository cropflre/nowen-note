import { describe, expect, it } from "vitest";
import { applyLineEditsToText } from "@/lib/editorLineModel";
import { INLINE_ATOM, parseMarkdownLines, parsePlainTextLines, type NovelLine } from "@/lib/novelEngine";
import {
  buildRewrite,
  previewEdits,
  rebaseHunks,
  rewriteDiffSegments,
  rewriteToEdits,
  splitRewriteRanges,
  type RewriteHunk,
} from "@/lib/novelRewrite";

const whole = (lines: readonly NovelLine[]) => ({ startLine: 1, endLine: lines.length });
const apply = (source: string, lines: readonly NovelLine[], hunks: readonly RewriteHunk[]) => (
  applyLineEditsToText(source, rewriteToEdits(lines, hunks))
);

/** 对整篇 Markdown 应用模型输出，可只勾选部分改动 */
function rewrite(source: string, output: string, pick: (hunk: RewriteHunk, index: number) => boolean = () => true) {
  const lines = parseMarkdownLines(source);
  const result = buildRewrite(lines, whole(lines), output);
  return { ...result, text: apply(source, lines, result.hunks.filter(pick)) };
}

const CHAPTER = [
  "# 第十二章 夜雨",
  "",
  "他不禁握紧了拳头，缓缓走进门。",
  "",
  "“你来做什么？”她问。",
  "",
  "雨越下越大，屋檐下的灯笼被风吹得东倒西歪。",
  "",
  "他知道，真正的风暴即将到来。",
].join("\n");

describe("清洗分批", () => {
  it("只在段落边界切开，跳过开头的元信息和标题，超长段落独占一批", () => {
    const source = ["---", "title: 书", "---", "# 第一章", "", "甲".repeat(60), "", "乙".repeat(60), "***", "丙".repeat(150), "丁".repeat(20), ""].join("\n");
    expect(splitRewriteRanges(parseMarkdownLines(source), null, 130)).toEqual([
      { startLine: 6, endLine: 8 },
      { startLine: 10, endLine: 10 },
      { startLine: 11, endLine: 11 },
    ]);
  });

  it("可以只处理指定行；没有正文时不分批", () => {
    const lines = parseMarkdownLines(CHAPTER);
    expect(splitRewriteRanges(lines, { startLine: 5, endLine: 7 })).toEqual([{ startLine: 5, endLine: 7 }]);
    expect(splitRewriteRanges(parseMarkdownLines("# 只有标题\n\n"))).toEqual([]);
  });
});

describe("清洗结果对齐", () => {
  it("只列出真正改动的段落，逐块取舍互不影响", () => {
    const output = CHAPTER
      .replace("他不禁握紧了拳头，缓缓走进门。", "他握紧拳头，走进门。")
      .replace("雨越下越大，屋檐下的灯笼被风吹得东倒西歪。", "雨越下越大，檐下的灯笼东倒西歪。")
      .replace("\n\n他知道，真正的风暴即将到来。", "");
    const all = rewrite(CHAPTER, output);
    expect(all.incomplete).toBe(false);
    expect(all.hunks.map((hunk) => hunk.line)).toEqual([3, 7, 9]);
    expect(all.hunks.map((hunk) => hunk.risky)).toEqual([false, false, false]);
    expect(all.text).toBe(output);
    expect(rewrite(CHAPTER, output, (hunk) => hunk.line === 7).text)
      .toBe(CHAPTER.replace("雨越下越大，屋檐下的灯笼被风吹得东倒西歪。", "雨越下越大，檐下的灯笼东倒西歪。"));
    expect(rewrite(CHAPTER, output, () => false).text).toBe(CHAPTER);
  });

  it("拆开的墙文是同一块改动，不能只收一半", () => {
    const wall = "天还没亮，他就背着药篓出了门，山路湿滑，每一步都要踩实了才敢迈下一步。走到半山腰时雾散了，对面崖壁上露出一株紫色的草，叶片上还挂着昨夜的雨水。";
    const [first, second] = [wall.slice(0, wall.indexOf("走到")), wall.slice(wall.indexOf("走到"))];
    for (const [source, expected] of [
      [`开头一句。\n\n${wall}\n\n结尾一句。`, `开头一句。\n\n${first}\n\n${second}\n\n结尾一句。`],
      [`开头一句。\n${wall}\n结尾一句。`, `开头一句。\n${first}\n${second}\n结尾一句。`],
    ]) {
      const result = rewrite(source, `开头一句。\n\n${first}\n\n${second}\n\n结尾一句。`);
      expect(result.hunks).toHaveLength(1);
      expect(result.hunks[0]).toMatchObject({ before: wall, after: `${first}\n${second}` });
      expect(result.text).toBe(expected);
    }
  });

  it("并成一段的两段也是同一块改动", () => {
    const source = "他推开门，走了进去。\n\n屋里很黑，什么都看不见。\n\n“谁？”";
    const result = rewrite(source, "他推开门，走了进去。屋里很黑，什么都看不见。\n\n“谁？”");
    expect(result.hunks).toHaveLength(1);
    expect(result.hunks[0].before).toBe("他推开门，走了进去。\n屋里很黑，什么都看不见。");
    expect(result.text).toBe("他推开门，走了进去。屋里很黑，什么都看不见。\n\n“谁？”");
  });

  it("首段被整段换掉、末段被删除时空行仍然整齐", () => {
    const source = "旧的开头毫无关联。\n\n中间保持原样的一段文字。\n\n多余的感慨。";
    const result = rewrite(source, "新写了另一件事！\n\n中间保持原样的一段文字。");
    expect(result.text).toBe("新写了另一件事！\n\n中间保持原样的一段文字。");
    expect(rewrite("要删的开头。\n\n留下的一段文字在这里。", "留下的一段文字在这里。").text).toBe("留下的一段文字在这里。");
  });

  it("模型多说的话、抄回来的标题、加的升华都单独成块，默认不收", () => {
    const lines = parseMarkdownLines(CHAPTER);
    const body = CHAPTER.split("\n").slice(2).join("\n").replace("不禁", "");
    const output = `以下是清洗后的版本：\n\n# 第十二章 夜雨\n\n${body}\n\n他望向远方，命运的齿轮开始转动。`;
    const { hunks, incomplete } = buildRewrite(lines, { startLine: 3, endLine: lines.length }, output);
    expect(incomplete).toBe(false);
    expect(hunks.map((hunk) => [hunk.before === "", hunk.risky])).toEqual([[true, true], [false, false], [true, true]]);
    expect(apply(CHAPTER, lines, hunks.filter((hunk) => !hunk.risky))).toBe(CHAPTER.replace("不禁", ""));
  });

  it("只改一句时删掉一半也算正常，停在半句话上才当作截断", () => {
    const lines = parseMarkdownLines("他心中涌起一阵难以言喻的寒意，不由得缓缓退到了门边。");
    const trimmed = buildRewrite(lines, whole(lines), "他退到门边。");
    expect(trimmed.incomplete).toBe(false);
    expect(trimmed.hunks.map((hunk) => hunk.risky)).toEqual([false]);
    const cut = buildRewrite(lines, whole(lines), "他心中涌起一阵难");
    expect(cut.incomplete).toBe(true);
    expect(cut.hunks.map((hunk) => hunk.risky)).toEqual([true]);
  });

  it("剥掉代码块外壳和抄回来的行号", () => {
    const numbered = CHAPTER.split("\n").map((text, index) => (text ? `${index + 1}| ${text}` : "")).join("\n").replace("不禁", "");
    expect(rewrite(CHAPTER, `\`\`\`markdown\n${numbered}\n\`\`\``).text).toBe(CHAPTER.replace("不禁", ""));
  });

  it("标题和分场线即使被模型改掉或漏掉也不动", () => {
    const source = "# 第一章 开端\n\n他站着没动，看着远处的火光。\n\n***\n\n第二天一早，雨停了。";
    const result = rewrite(source, "第一章：开端！\n\n他站着没动，看着火光。\n\n第二天一早，雨停了。");
    expect(result.text).toBe(source.replace("远处的火光", "火光"));
  });

  it("保留首行缩进与行尾的换行空格", () => {
    const source = "　　他缓缓走进门，没有说话。  \n　　她抬起头。";
    expect(rewrite(source, "他走进门，没有说话。\n她抬起头。").text).toBe("　　他走进门，没有说话。  \n　　她抬起头。");
  });

  it("含图片占位符的段落，模型丢了图就放弃那一处", () => {
    const lines = parsePlainTextLines(`他缓缓展开地图${INLINE_ATOM}，指了指北边。\n她缓缓点头，没有说话。`);
    const result = buildRewrite(lines, whole(lines), "他展开地图，指了指北边。\n她点头，没有说话。");
    expect(result.hunks.map((hunk) => hunk.line)).toEqual([2]);
    const kept = buildRewrite(lines, whole(lines), `他展开地图${INLINE_ATOM}，指了指北边。\n她点头，没有说话。`);
    expect(kept.hunks.map((hunk) => hunk.line)).toEqual([1, 2]);
  });

  it("输出被截断时，缺掉的段落和最后半段默认不勾选", () => {
    const paragraphs = Array.from({ length: 10 }, (_, index) => `第${index}段写的是一件完全不同的事情，编号${index}${index}${index}，讲到${"甲乙丙丁戊己庚辛壬癸"[index]}为止。`);
    const source = paragraphs.join("\n\n");
    const cut = [...paragraphs.slice(0, 5), paragraphs[5].slice(0, 14)].join("\n\n");
    const result = rewrite(source, cut);
    expect(result.incomplete).toBe(true);
    expect(result.hunks.length).toBeGreaterThan(0);
    expect(result.hunks.every((hunk) => hunk.risky)).toBe(true);
    expect(rewrite(source, cut, (hunk) => !hunk.risky).text).toBe(source);
    expect(rewrite(source, "").hunks).toEqual([]);
    expect(rewrite(source, "").incomplete).toBe(true);
  });

  it("任意勾选组合都能一次写入，全选等于模型输出，未勾选的段落原样保留", () => {
    let seed = 20261206;
    const random = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % max;
    };
    const alphabet = "他她门外雨风刀剑火光夜山水人马城楼酒茶灯影声手眼心路石桥船月星霜雪云";
    const sentence = () => `${Array.from({ length: 8 + random(20) }, () => alphabet[random(alphabet.length)]).join("")}。`;
    for (let round = 0; round < 120; round += 1) {
      const separator = round % 2 ? "\n\n" : "\n";
      const paragraphs = Array.from({ length: 3 + random(12) }, () => sentence() + sentence());
      const output: string[] = [];
      paragraphs.forEach((text) => {
        const action = random(8);
        if (action === 0) return;
        if (action === 1) output.push(text.replace(/。/, "！"));
        else if (action === 2) output.push(...text.split(/(?<=。)/));
        else if (action === 3 && output.length) output[output.length - 1] += text;
        else if (action === 4) output.push(sentence(), text);
        else output.push(text);
      });
      if (output.length === 0) continue;
      const source = paragraphs.join(separator);
      const lines = parseMarkdownLines(source);
      const { hunks } = buildRewrite(lines, whole(lines), output.join("\n\n"));
      expect(apply(source, lines, hunks)).toBe(output.join(separator));
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const picked = hunks.filter(() => random(2) === 0);
        const text = apply(source, lines, picked);
        expect(text).not.toBeNull();
        const untouched = new Set(lines.map((line) => line.text).filter(Boolean));
        picked.forEach((hunk) => hunk.before.split("\n").forEach((line) => untouched.delete(line)));
        const remaining = text!.split("\n");
        untouched.forEach((line) => expect(remaining).toContain(line));
        expect(previewEdits(lines, rewriteToEdits(lines, picked)).map((line) => line.text).join("\n")).toBe(text);
        if (separator === "\n\n") expect(text).not.toMatch(/\n\n\n|^\n|\n$/);
      }
    }
  });
});

describe("等待生成期间正文又改过", () => {
  const output = CHAPTER
    .replace("他不禁握紧了拳头，缓缓走进门。", "他握紧拳头，走进门。")
    .replace("雨越下越大，屋檐下的灯笼被风吹得东倒西歪。", "雨越下越大，檐下的灯笼东倒西歪。")
    .replace("\n\n他知道，真正的风暴即将到来。", "");
  const basis = parseMarkdownLines(CHAPTER);
  const { hunks } = buildRewrite(basis, whole(basis), output);
  const rebase = (source: string) => {
    const current = parseMarkdownLines(source);
    const result = rebaseHunks(basis, current, hunks);
    return { ...result, text: apply(source, current, result.hunks) };
  };

  it("没碰到的改动跟着移动到新行号", () => {
    expect(rebase(CHAPTER)).toMatchObject({ dropped: 0, text: output });
    // 在对话后面插了两段
    const insertion = "她没有让开。\n\n门外的马打了个响鼻。\n\n";
    const edited = CHAPTER.replace("雨越下越大", `${insertion}雨越下越大`);
    const result = rebase(edited);
    expect(result.dropped).toBe(0);
    expect(result.hunks.map((hunk) => hunk.line)).toEqual([3, 11, 13]);
    expect(result.text).toBe(output.replace("雨越下越大", `${insertion}雨越下越大`));
  });

  it("正好落在已改段落上的改动作废，其余照常", () => {
    const edited = CHAPTER.replace("屋檐下的灯笼被风吹得东倒西歪", "灯笼灭了");
    const result = rebase(edited);
    expect(result.dropped).toBe(1);
    expect(result.hunks.map((hunk) => hunk.line)).toEqual([3, 9]);
    expect(result.text).toBe(output.replace("雨越下越大，檐下的灯笼东倒西歪。", "雨越下越大，灯笼灭了。"));
    expect(rebase("整章重写了。")).toMatchObject({ dropped: 3, hunks: [] });
  });
});

describe("红绿预览", () => {
  it("收窄到真正变化的几个字，拼回去等于前后原文", () => {
    const before = "他不禁握紧了拳头，缓缓走进门。";
    const after = "他握紧了拳头，走进门。";
    const segments = rewriteDiffSegments(before, after);
    expect(segments.filter((item) => item.type === "del").map((item) => item.text)).toEqual(["不禁", "缓缓"]);
    expect(segments.filter((item) => item.type === "add")).toEqual([]);
    expect(segments.filter((item) => item.type !== "add").map((item) => item.text).join("")).toBe(before);
    expect(segments.filter((item) => item.type !== "del").map((item) => item.text).join("")).toBe(after);
    const split = rewriteDiffSegments("他推开门。屋里很黑。", "他推开门。\n屋里很黑。");
    expect(split.filter((item) => item.type !== "del").map((item) => item.text).join("")).toBe("他推开门。\n屋里很黑。");
    // 整句重写时不把零星相同的字当成没改
    expect(rewriteDiffSegments("愤怒涌上心头。", "他把茶碗往桌上一放。")).toEqual([
      { type: "del", text: "愤怒涌上心头" },
      { type: "add", text: "他把茶碗往桌上一放" },
      { type: "equal", text: "。" },
    ]);
    expect(rewriteDiffSegments("", "新段落")).toEqual([{ type: "add", text: "新段落" }]);
    expect(rewriteDiffSegments("旧段落", "")).toEqual([{ type: "del", text: "旧段落" }]);
  });
});
