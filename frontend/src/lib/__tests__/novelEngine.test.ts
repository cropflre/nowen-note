// @vitest-environment node
import { describe, expect, it } from "vitest";

import rulesJson from "../../../../backend/src/novel-studio/engine/rules/default-rules.json";
import {
  analyzeDialogue,
  analyzeLines,
  analyzeMarkdown,
  countWords,
  DEFAULT_RULES,
  lintLines,
  parseMarkdownLines,
  parseNoteLines,
  parsePlainTextLines,
  parseRichTextLines,
  type LintIssue,
  type NovelVoiceProfile,
} from "@/lib/novelEngine";

const lint = (markdown: string, options: Parameters<typeof lintLines>[1] = {}) =>
  lintLines(parseMarkdownLines(markdown), options);
const matches = (issues: LintIssue[], category: LintIssue["category"]) =>
  issues.filter((issue) => issue.category === category).map((issue) => issue.match);
/** 生成恰好 n 个汉字、不含任何规则词的句子 */
const sentence = (length: number) => `${"他把东西搬到院里又回屋坐下喝水歇着看人修墙补瓦挑担子走远路".repeat(8).slice(0, length)}。`;
const voice = (id: string, name: string, patch: Partial<NovelVoiceProfile> = {}): NovelVoiceProfile => ({
  id,
  name,
  aliases: [],
  maxSentenceChars: null,
  maxTurnChars: null,
  bannedWords: [],
  ...patch,
});

describe("正文行解析", () => {
  it("忽略 YAML Frontmatter、围栏代码块、标题与 HTML 注释，行号与原文一致", () => {
    const markdown = [
      "---", "title: 然而", "---",
      "# 第一章 然而",
      "```", "然而，嘴角勾起一抹冷笑", "```",
      "<!-- 然而 -->",
      "<!--", "倒吸一口凉气", "-->",
      "他走了。<!-- 瞳孔骤缩 -->",
      "然而，门没关。",
    ].join("\n");
    const lines = parseMarkdownLines(markdown);
    expect(lines.map((line) => line.kind)).toEqual([
      "frontmatter", "frontmatter", "frontmatter", "heading", "code", "code", "code",
      "comment", "comment", "comment", "comment", "prose", "prose",
    ]);
    const report = lintLines(lines);
    expect(report.issues.map((issue) => [issue.line, issue.column, issue.match])).toEqual([[13, 1, "然而"]]);
    expect(report.metrics.wordCount).toBe(3 + 5);
  });

  it("开头的分割线不会把后面的正文当成 Frontmatter", () => {
    const lines = parseMarkdownLines("---\n他推开门。\n---\n她抬头。");
    expect(lines.map((line) => line.kind)).toEqual(["divider", "prose", "divider", "prose"]);
  });

  it("识别下划线式标题、分场线和没有 # 的章节标题", () => {
    expect(parseMarkdownLines("雨夜\n===\n他走了。\n---\n◇◇◇").map((line) => line.kind))
      .toEqual(["heading", "heading", "prose", "divider", "divider"]);
    expect(parsePlainTextLines("第十二章 雨夜\n第十二章的稿子丢了。\n楔子").map((line) => line.kind))
      .toEqual(["heading", "prose", "heading"]);
  });

  it("行内代码、链接地址和图片不参与检测，列号不偏移", () => {
    const report = lint("见 `然而` 与 [他](https://example.com/然而) ![然而](a.png)，然而，他没来。");
    expect(report.issues).toHaveLength(1);
    expect("见 `然而` 与 [他](https://example.com/然而) ![然而](a.png)，然而，他没来。".slice(report.issues[0].column - 1, report.issues[0].column + 1)).toBe("然而");
  });

  it("保存时写在行尾的隐藏块编号不算正文，也不改变行号", () => {
    const id = (n: number) => `blk_0000000${n}-1111-4222-8333-444444444444`;
    const body = ["---", "title: 书", "---", "# 第一章", "", "他不禁愣住。", "", "```", "x ^" + id(9), "```", "", "然而，门没关。"];
    const stored = [
      "---", "title: 书", "---", `# 第一章 ^${id(1)}`, "", `他不禁愣住。 ^${id(2)}`, "",
      "```", "x ^" + id(9), "```", `^${id(3)}`, `然而，门没关。  ^blk${"0a".repeat(16)}`,
    ].join("\n");
    const lines = parseMarkdownLines(stored);
    expect(lines.map((line) => line.text)).toEqual(body);
    // 独占一行的编号不是空行，删段落时不会被顺手带走
    expect(lines[10]).toEqual({ text: "", kind: "comment" });
    expect(lintLines(lines)).toEqual(lint(body.join("\n")));
    // 作者自己写的同形文字仍是正文
    expect(parseMarkdownLines("见 ^blk_example")[0]).toEqual({ text: "见 ^blk_example", kind: "prose" });
  });

  it("富文本按文本块与硬换行分行，非文章格式返回 null", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "第一章" }] },
        { type: "paragraph", content: [{ type: "text", text: "他走了。" }, { type: "hardBreak" }, { type: "text", text: "然而，", marks: [{ type: "bold" }] }, { type: "text", text: "灯亮着。" }] },
        { type: "paragraph" },
        { type: "horizontalRule" },
        { type: "blockquote", content: [{ type: "paragraph", content: [{ type: "text", text: "引文" }, { type: "image" }] }] },
        { type: "codeBlock", content: [{ type: "text", text: "a\nb" }] },
      ],
    };
    expect(parseRichTextLines(doc).map((line) => `${line.kind}:${line.text}`)).toEqual([
      "heading:第一章", "prose:他走了。", "prose:然而，灯亮着。", "blank:", "divider:",
      `prose:引文${String.fromCharCode(0xfffc)}`, "code:a", "code:b",
    ]);
    const parsed = parseNoteLines({ content: JSON.stringify(doc), contentFormat: "tiptap-json" });
    expect(parsed?.lineBasis).toBe("block");
    expect(lintLines(parsed?.lines || []).issues.map((issue) => [issue.line, issue.column, issue.match])).toEqual([[3, 1, "然而"]]);
    expect(parseNoteLines({ content: "{坏的", contentFormat: "tiptap-json", contentText: "然而，他走了。" })?.lines[0].text).toBe("然而，他走了。");
    expect(parseNoteLines({ content: "<p>然而</p>", contentFormat: "html", contentText: "然而" })?.lines).toHaveLength(1);
    expect(parseNoteLines({ content: "{}", contentFormat: "ppt-json" })).toBeNull();
  });

  it("字数不计标点空白，连续字母数字算一个词", () => {
    expect(countWords("他说：“OK，don't 走 3.14 步！”")).toBe(7);
    expect(countWords("　……——")).toBe(0);
  });
});

describe("维度一：水词与微表情", () => {
  it.each([
    ["他露出一抹冷笑。", "一抹冷笑"],
    ["她脸上掠过一丝微笑。", "一丝微笑"],
    ["林舟嘴角勾起，没接话。", "嘴角勾起"],
    ["林舟瞳孔骤缩。", "瞳孔骤缩"],
    ["众人倒吸一口凉气。", "倒吸一口凉气"],
    ["空气仿佛凝固了。", "空气仿佛凝固"],
    ["与此同时，门开了。", "与此同时"],
    ["归根结底，是钱的事。", "归根结底"],
    ["值得一提的是，灯还亮着。", "值得一提的是"],
    ["他不是怕，而是累。", "不是怕，而是累"],
    ["他既想走，又想留。", "既想走，又想留"],
    ["人群如潮水般退开。", "如潮水般"],
  ])("检出 %s", (text, expected) => {
    expect(matches(lint(text).issues, "filler")).toContain(expected);
  });

  it("“既然”“一丝不苟”等正常用词不误报，台词里的连词不按叙事规则处理", () => {
    expect(lint("既然来了，就坐下又何妨。他一丝不苟地叠好衣服。").issues).toEqual([]);
    expect(lint("“然而你没来。”他说。").issues).toEqual([]);
  });

  it("删连词时连同逗号一起删，去量词时保留神情", () => {
    const [connective] = lint("他等着，然而，没人来。").issues;
    expect(connective.quickFix).toEqual({ label: "删除连词", line: 1, column: 5, expected: "然而，", replacement: "" });
    const [quantifier] = lint("他露出一抹冷笑。").issues;
    expect(quantifier.quickFix).toMatchObject({ column: 4, expected: "一抹冷笑", replacement: "冷笑" });
  });

  it("同一处重叠命中只报覆盖更完整的一条", () => {
    const issues = lint("他嘴角勾起一抹冷笑。").issues;
    expect(issues.map((issue) => issue.match)).toEqual(["嘴角勾起一抹冷笑"]);
  });
});

describe("维度二：虚词密度", () => {
  const filler = (count: number, words: number) => {
    const base = Array.from({ length: count }, () => "他似乎走了。").join("");
    const rest = words - countWords(base);
    return `${base}\n\n${sentence(60).repeat(Math.floor(rest / 60))}${sentence(rest % 60 || 1)}`;
  };

  it("默认 6.5 次/千字、严格模式 4.5 次/千字", () => {
    const text = filler(6, 1000);
    expect(lint(text).metrics.functionWordDensity).toBe(6);
    expect(matches(lint(text).issues, "density")).toEqual([]);
    const strict = lint(text, { strictMode: true });
    expect(strict.thresholds.functionWordDensity).toBe(4.5);
    expect(strict.issues.filter((issue) => issue.ruleId === "function-word-density")).toHaveLength(1);
    expect(lint(filler(7, 1000)).issues.some((issue) => issue.ruleId === "function-word-density")).toBe(true);
  });

  it("输出 Top 5 高频词，并给出可删除的具体位置", () => {
    const text = `${"似乎".repeat(6)}${"微微".repeat(5)}${"缓缓".repeat(4)}${"悄然".repeat(3)}${"不禁".repeat(2)}宛如。`;
    const report = lint(text);
    expect(report.metrics.topFunctionWords).toEqual([
      { word: "似乎", count: 6 }, { word: "微微", count: 5 }, { word: "缓缓", count: 4 },
      { word: "悄然", count: 3 }, { word: "不禁", count: 2 },
    ]);
    const hits = report.issues.filter((issue) => issue.ruleId === "function-word");
    expect(hits).toHaveLength(20);
    expect(hits.every((issue) => issue.quickFix?.replacement === "")).toBe(true);
  });

  it("只出现一两次不告警；弱不禁风、一丝不苟不计入", () => {
    expect(lint("他似乎走了。").issues).toEqual([]);
    expect(lint("他弱不禁风，却一丝不苟，衣服一丝不乱。").metrics.functionWordCount).toBe(0);
  });

  it("“缓缓地”连同“地”一起删，比喻词不给一键删除", () => {
    const report = lint("他缓缓地走。他缓缓走。仿佛有人。");
    const fixes = report.issues.filter((issue) => issue.ruleId === "function-word");
    expect(fixes.map((issue) => issue.quickFix?.expected)).toEqual(["缓缓地", "缓缓", undefined]);
  });
});

describe("维度三：情绪播报", () => {
  it.each([
    "他心中涌起一阵愤怒。",
    "她后背窜起一股寒意。",
    "林舟心里升起一阵无力。",
    "老周语气中带着一丝讥讽。",
    "他感到一阵无力。",
    "她愤怒地吼了一声。",
  ])("捕获 %s", (text) => {
    expect(lint(text).issues.some((issue) => issue.category === "emotion")).toBe(true);
  });

  it("用动作表现的情绪不报", () => {
    expect(lint("林舟把杯子放回桌上，杯底磕了两下才放稳。").issues).toEqual([]);
  });
});

describe("维度四：句长方差、节拍器与墙文", () => {
  const paragraphs = (lengths: number[]) => lengths.map(sentence).join("\n\n");

  it("变异系数低于 0.36 告警，严格模式用 0.42", () => {
    const flat = lint(paragraphs([20, 14, 20, 28, 20, 14, 26, 20]));
    expect(flat.metrics.sentenceLengthCv).toBeLessThan(0.36);
    expect(flat.issues.some((issue) => issue.ruleId === "sentence-variation")).toBe(true);

    const middle = paragraphs([10, 22, 13, 30, 12, 24, 14, 27]);
    const cv = lint(middle).metrics.sentenceLengthCv as number;
    expect(cv).toBeGreaterThan(0.36);
    expect(cv).toBeLessThan(0.42);
    expect(lint(middle).issues.some((issue) => issue.ruleId === "sentence-variation")).toBe(false);
    expect(lint(middle, { strictMode: true }).issues.some((issue) => issue.ruleId === "sentence-variation")).toBe(true);
  });

  it("均长、标准差、变异系数按总体标准差计算", () => {
    const { metrics } = lint(`${sentence(10)}${sentence(20)}${sentence(30)}`);
    expect(metrics).toMatchObject({
      narrationSentenceCount: 3,
      sentenceLengthMean: 20,
      sentenceLengthSd: 8.16,
      sentenceLengthCv: 0.408,
    });
  });

  it("5 句滑动窗口给出精确起止行号", () => {
    // 第 1、3、5… 行各一句；第 5–13 行的五句为 14/16/15/18/13
    const report = lint(paragraphs([4, 40, 14, 16, 15, 18, 13, 45, 3]));
    const windows = report.issues.filter((issue) => issue.ruleId === "metronome");
    expect(windows.map((issue) => [issue.line, issue.endLine])).toEqual([[5, 13]]);
    expect(windows[0].advice).toContain("14/16/15/18/13");
  });

  it("重叠窗口合并成一段，互不相连的分开报", () => {
    const report = lint(paragraphs([14, 15, 16, 14, 15, 16, 14, 50, 2, 13, 14, 15, 13, 14]));
    expect(report.issues.filter((issue) => issue.ruleId === "metronome").map((issue) => [issue.line, issue.endLine]))
      .toEqual([[1, 13], [19, 27]]);
    const [long] = lint(paragraphs(Array(40).fill(14))).issues.filter((issue) => issue.ruleId === "metronome");
    expect(long.advice).toContain("连续 40 句长度几乎一样（14/14/14/14/14/14/14/14… 字）");
  });

  it("极差 7 字或均长不足 12 字不算节拍器", () => {
    const metronome = (lengths: number[]) => lint(paragraphs(lengths)).issues.filter((issue) => issue.ruleId === "metronome").length;
    expect(metronome([12, 14, 16, 18, 19])).toBe(0);
    expect(metronome([12, 14, 16, 17, 18])).toBe(1);
    expect(metronome([11, 12, 11, 12, 11])).toBe(0);
    expect(metronome([12, 12, 12, 12, 12])).toBe(1);
  });

  it("剔除引号内对话与纯说话标签，分场线会断开窗口", () => {
    const withDialogue = [sentence(14), "“走不走？”他问。", sentence(15), "“不走。”", sentence(16), sentence(14), sentence(15)].join("\n\n");
    const report = lint(withDialogue);
    expect(report.metrics.narrationSentenceCount).toBe(5);
    expect(report.metrics.dialogueWordCount).toBe(5);
    expect(report.issues.filter((issue) => issue.ruleId === "metronome").map((issue) => [issue.line, issue.endLine])).toEqual([[1, 13]]);
    const broken = [sentence(14), sentence(15), sentence(16), "---", sentence(14), sentence(15)].join("\n\n");
    expect(lint(broken).issues.some((issue) => issue.ruleId === "metronome")).toBe(false);
  });

  it("单段纯叙事超过 175 字提示拆段，台词不计入", () => {
    const wall = (text: string) => lint(text).issues.filter((issue) => issue.ruleId === "wall-text").map((issue) => issue.line);
    expect(wall(`开头。\n\n${sentence(90)}${sentence(85)}`)).toEqual([]);
    expect(wall(`开头。\n\n${sentence(90)}${sentence(86)}`)).toEqual([3]);
    expect(wall(`${sentence(100)}“${sentence(100)}”`)).toEqual([]);
  });
});

describe("维度五：章末升华", () => {
  it.each([
    "这仅仅是开始。",
    "真正的风暴即将到来。",
    "真正的风暴，即将到来。",
    "林舟望着远方。",
    "她看着夜空，没有动。",
    "他心里很清楚，回不去了。",
  ])("章末检出 %s", (text) => {
    expect(matches(lint(`他走了。\n\n${text}`).issues, "ending").length).toBeGreaterThan(0);
  });

  it("只扫描最后 4 个非空段落", () => {
    const tail = ["他关上门。", "灯灭了。", "雨还在下。"];
    const fourth = ["开头。", "这仅仅是开始。", ...tail].join("\n\n");
    expect(lint(fourth).issues.map((issue) => [issue.category, issue.line])).toEqual([["ending", 3]]);
    const fifth = ["这仅仅是开始。", "他咳了一声。", ...tail].join("\n\n");
    expect(lint(fifth).issues).toEqual([]);
    expect(lint(`${fourth}\n\n<!-- 备注 -->\n\n\`\`\`\n草稿\n\`\`\`\n`).issues).toHaveLength(1);
  });
});

describe("评分与问题清单", () => {
  const dirty = `空气仿佛凝固。林舟嘴角勾起一抹冷笑，瞳孔骤缩，心中涌起一阵愤怒。

然而，他缓缓抬头，微微点头，似乎不禁叹气。老周语气中带着一丝讥讽。与此同时，众人倒吸一口凉气。

他心里很清楚，这仅仅是开始。真正的风暴即将到来。`;

  it("0–100 分并分绿黄红三级，各维得分相加等于总分", () => {
    const red = lint(dirty);
    expect(red.level).toBe("red");
    expect(red.score).toBeGreaterThanOrEqual(60);
    expect(red.score).toBeLessThanOrEqual(100);
    const sum = Object.values(red.breakdown).reduce((total, item) => total + item.score, 0);
    expect(Math.abs(sum - red.score)).toBeLessThanOrEqual(0.5);
    expect(lint("他推开门。雨还在下，檐下挂着半截绳子。").level).toBe("green");
    expect(lint("").score).toBe(0);
    const yellow = lint(`他倒吸一口凉气。然而，没人说话。${sentence(30)}老周心中涌起一阵愤怒。${sentence(9)}`);
    expect(yellow.level).toBe("yellow");
  });

  it("按严重度、行号排序，编号唯一，片段与行列对得上原文", () => {
    const { issues } = lint(dirty);
    const rank = { HIGH: 0, MEDIUM: 1, LOW: 2 };
    const keys = issues.map((issue) => rank[issue.severity] * 1e6 + issue.line * 1e3 + issue.column);
    expect(keys).toEqual(keys.slice().sort((left, right) => left - right));
    expect(new Set(issues.map((issue) => issue.id)).size).toBe(issues.length);
    const source = dirty.split("\n");
    for (const issue of issues) {
      expect(source[issue.line - 1].slice(issue.column - 1, issue.column - 1 + issue.match.length)).toBe(issue.match);
      expect(issue.advice).not.toBe("");
      expect(issue.snippet).toContain(issue.match);
      if (issue.quickFix) {
        const { line, column, expected } = issue.quickFix;
        expect(source[line - 1].slice(column - 1, column - 1 + expected.length)).toBe(expected);
      }
    }
  });

  it("生成的规则常量与 JSON 词表一致", () => {
    expect(DEFAULT_RULES).toEqual(rulesJson);
  });
});

describe("自定义规则", () => {
  it("禁用词高危、水词可删，按纯文本匹配而不是正则", () => {
    const report = lint("“灵石(下品)”他说。那啥，走吧。", { rules: { bannedWords: ["灵石(下品)", ".*"], fillerWords: ["那啥"] } });
    expect(report.issues.map((issue) => [issue.ruleId, issue.severity, issue.match])).toEqual([
      ["custom-banned", "HIGH", "灵石(下品)"],
      ["custom-filler", "MEDIUM", "那啥"],
    ]);
    expect(report.issues[1].quickFix).toMatchObject({ expected: "那啥，", replacement: "" });
  });

  it("放行词不再提示，也不计入虚词密度", () => {
    const text = "然而，他似乎走了。他似乎没走。似乎。";
    const report = lint(text, { rules: { ignoredWords: ["然而", "似乎"] } });
    expect(report.issues).toEqual([]);
    expect(report.metrics.functionWordCount).toBe(0);
  });

  it("阈值可以改，越界值被拉回允许范围，空词与非法输入被丢弃", () => {
    const wall = `${sentence(60)}`;
    expect(lint(wall, { rules: { thresholds: { wallTextChars: 50 } } }).issues.map((issue) => issue.ruleId)).toContain("wall-text");
    const weird = { thresholds: { wallTextChars: -5, sentenceCv: "x" }, bannedWords: ["", "  ", 3] } as never;
    expect(lint("他走了。", { rules: weird }).thresholds.wallTextChars).toBe(40);
    expect(lint("他走了。", { rules: weird }).issues).toEqual([]);
  });
});

describe("对话指纹", () => {
  const cast = [voice("lin", "林舟", { aliases: ["老林"] }), voice("shen", "沈知意"), voice("zhou", "周掌柜", { aliases: ["老周"] })];
  const speakers = (markdown: string, characters = cast) =>
    analyzeDialogue(parseMarkdownLines(markdown), { characters }).turns.map((turn) => turn.characterId);

  it("按说话标签、动作与别名归属", () => {
    expect(speakers("林舟道：“走。”")).toEqual(["lin"]);
    expect(speakers("“走。”老林说。")).toEqual(["lin"]);
    expect(speakers("沈知意没动，林舟道：“走。”")).toEqual(["lin"]);
    expect(speakers("林舟看着沈知意，问：“你来做什么？”")).toEqual(["lin"]);
    expect(speakers("“坐。”老周把凳子踢过来。")).toEqual(["zhou"]);
    expect(speakers("“坐。”声音从门后传来，沈知意猛地回头。", [cast[1]])).toEqual([null]);
  });

  it("支持直引号与日式引号，引用的词语不算台词", () => {
    expect(speakers("林舟说：\"走。\"\n\n「不走。」沈知意说。\n\n『那就等。』老周说。")).toEqual(["lin", "shen", "zhou"]);
    expect(speakers("他就是传说中的“剑圣”，人人都怕。\n\n牌子上写着：“闲人免进”")).toEqual([]);
  });

  it("独立成段的台词按上一行引出人与两人轮流就近归属", () => {
    const markdown = ["林舟把伞收起来：", "“掌柜的在吗？”", "老周没抬头。", "“打烊了。”", "“灯还亮着。”", "“我怕黑。”"].join("\n\n");
    expect(speakers(markdown)).toEqual(["lin", "zhou", "lin", "zhou"]);
  });

  it("同段同一人的多段引号算一轮，换人则另起一轮；长台词分段合并", () => {
    const same = analyzeDialogue(parseMarkdownLines("“走吧。”林舟站起来，看了沈知意一眼，“再不走就晚了。”"), { characters: cast });
    expect(same.turns).toHaveLength(1);
    expect(same.turns[0]).toMatchObject({ characterId: "lin", words: 8 });
    expect(speakers("“走吧。”林舟说。沈知意摇头：“不走。”")).toEqual(["lin", "shen"]);
    const long = analyzeDialogue(parseMarkdownLines("林舟说：“先去码头。\n\n“再去当铺。”"), { characters: cast });
    expect(long.turns).toHaveLength(1);
    expect(long.turns[0]).toMatchObject({ line: 1, endLine: 3, words: 8 });
  });

  it("统计轮次、均长与疑问/感叹/省略号占比", () => {
    const report = analyzeDialogue(parseMarkdownLines("林舟说：“你来了？坐下。喝茶！”\n\n林舟说：“我……”"), { characters: cast });
    expect(report.speakers).toHaveLength(1);
    expect(report.speakers[0]).toMatchObject({
      name: "林舟", turns: 2, sentences: 4, words: 8, avgSentenceChars: 2,
      questionRatio: 0.25, exclamationRatio: 0.25, ellipsisRatio: 0.25,
    });
  });

  it("检出越界禁用词、单轮说教、均长超限与书面腔，并能定位原文", () => {
    const characters = [voice("lin", "林舟", { maxSentenceChars: 6, maxTurnChars: 20, bannedWords: ["阁下"] })];
    const markdown = "林舟说：“阁下并非坏人，只是这些年走的路太偏了一些。既然如此，我也没什么可以再说的。”";
    const report = analyzeDialogue(parseMarkdownLines(markdown), { characters });
    expect(report.issues.map((issue) => [issue.type, issue.severity, issue.match.slice(0, 4)])).toEqual([
      ["banned-word", "HIGH", "阁下"],
      ["long-turn", "MEDIUM", "阁下并非"],
      ["sentence-over-limit", "MEDIUM", "阁下并非"],
      ["bookish", "LOW", "并非"],
      ["bookish", "LOW", "既然如此"],
    ]);
    for (const issue of report.issues) {
      expect(markdown.slice(issue.column - 1, issue.column - 1 + issue.match.length)).toBe(issue.match);
    }
    expect(report.speakers[0]).toMatchObject({ bannedHits: 1, bookishHits: 2, longTurnHits: 1 });
  });

  it("任意两个高频角色均长差 ≤2.5 字且疑问占比差 ≤15% 时告警趋同", () => {
    const chapter = (shen: string) => ["林舟说：“今天先到这儿。”", `沈知意说：“${shen}”`]
      .join("\n\n").concat("\n\n").repeat(3);
    const converge = (shen: string) => analyzeDialogue(parseMarkdownLines(chapter(shen)), { characters: cast }).convergence;
    // 林舟每句 6 字
    expect(converge("明天再说这事儿吧。")).toEqual([
      { characterIds: ["lin", "shen"], names: ["林舟", "沈知意"], avgDiff: 2, questionDiff: 0 },
    ]);
    expect(converge("明天再说这事儿好了。")).toEqual([]);
    expect(converge("明天再说这事？")).toEqual([]);
    const rare = analyzeDialogue(parseMarkdownLines("林舟说：“今天先到这儿。”\n\n沈知意说：“明天再说这事。”"), { characters: cast });
    expect(rare.convergence).toEqual([]);
  });

  it("没有角色表时台词计入未识别，不会报错", () => {
    const report = analyzeDialogue(parseMarkdownLines("“走。”他说。"));
    expect(report).toMatchObject({ totalTurns: 1, attributedTurns: 0 });
    expect(report.speakers[0]).toMatchObject({ characterId: null, name: "未识别" });
  });
});

describe("性能", () => {
  it("5000 字章节完整扫描低于 20ms", () => {
    const block = `林舟嘴角勾起一抹冷笑。然而，他缓缓抬头，似乎心中涌起一阵愤怒。“你并非坏人。”老周说。\n\n${sentence(24)}${sentence(9)}${sentence(31)}\n\n“走不走？”沈知意问。\n\n`;
    let chapter = "";
    while (countWords(chapter) < 5000) chapter += block;
    const characters = [voice("lin", "林舟"), voice("shen", "沈知意"), voice("zhou", "老周")];
    analyzeMarkdown(chapter, { characters });
    const durations = Array.from({ length: 20 }, () => {
      const startedAt = performance.now();
      analyzeLines(parseMarkdownLines(chapter), { characters });
      return performance.now() - startedAt;
    });
    // 全量测试时机器满载，被抢占只会更慢；最快的一次才是扫描本身的耗时
    expect(Math.min(...durations)).toBeLessThan(20);
  });

  it("超长文档只保留最严重的一部分问题", () => {
    const report = lint("他倒吸一口凉气。\n".repeat(800));
    expect(report.truncated).toBe(true);
    expect(report.issues).toHaveLength(DEFAULT_RULES.limits.maxIssues);
    expect(report.breakdown.filler.count).toBe(800);
  });
});
