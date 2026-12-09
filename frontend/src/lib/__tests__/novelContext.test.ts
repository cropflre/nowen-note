// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  analyzeMarkdown,
  appendProgressNote,
  buildBeatSheetMessages,
  buildDraftMessages,
  buildPolishMessages,
  buildStateDiffMessages,
  countPlannedChanges,
  DEFAULT_NOVEL_PROMPTS,
  estimateTokens,
  findOverdueForeshadowings,
  nextForeshadowingStatus,
  normalizePromptTemplates,
  normalizeStateDiff,
  packContext,
  parseChapterNumber,
  parseMarkdownLines,
  parseStateDiff,
  planStateDiff,
  stripLineNumbers,
  type NovelBible,
  type NovelCharacter,
  type NovelForeshadowing,
} from "@/lib/novelEngine";

const character = (id: string, name: string, patch: Partial<NovelCharacter> = {}): NovelCharacter => ({
  id, name, aliases: [], goal: "", flaw: "", stressResponse: "", maxSentenceChars: null, maxTurnChars: null,
  bannedWords: [], catchphrases: [], state: { injury: "", resources: "", location: "", relations: "" }, ...patch,
});
const foreshadowing = (id: string, title: string, patch: Partial<NovelForeshadowing> = {}): NovelForeshadowing => ({
  id, title, detail: "", plantedChapter: null, status: "open", expectedChapter: null, resolvedChapter: null,
  progressNotes: "", characterIds: [], ...patch,
});

const bible: NovelBible = {
  project: { id: "p1", title: "长夜当铺", synopsis: "一间只在夜里开门的当铺。", currentChapter: 20, rules: { bannedWords: ["灵石"], ignoredWords: ["仿佛"] } },
  characters: [
    character("c1", "林舟", {
      aliases: ["老林"], goal: "赎回父亲的刀", flaw: "不肯欠人情", stressResponse: "话变少，先动手",
      maxSentenceChars: 12, maxTurnChars: 40, bannedWords: ["阁下"], catchphrases: ["行吧"],
      state: { injury: "左手割伤", resources: "铜烟盒\n半袋米", location: "当铺", relations: "" },
    }),
    character("c2", "沈知意"),
    character("c3", "周掌柜", { aliases: ["老周"] }),
  ],
  foreshadowings: [
    foreshadowing("f1", "烟盒上的半个字", { detail: "盖子边露出半个“沈”字", plantedChapter: 3, expectedChapter: 15, characterIds: ["c1", "c2"], progressNotes: "第 8 章 已推进：老周藏起烟盒" }),
    foreshadowing("f2", "门外的第三个人", { status: "resolved", plantedChapter: 3, expectedChapter: 5 }),
    foreshadowing("f3", "碎瓷箱子", { status: "delayed", expectedChapter: 30 }),
  ],
  styleAnchors: [{ id: "s1", title: "当铺夜谈", content: "老周把灯芯拨短了一截。", notes: "短句；动作代替情绪" }],
};

describe("上下文拼装", () => {
  it("只带勾选的设定，空字段不输出，顺序固定", () => {
    const pack = packContext(bible, {
      chapterNumber: 21, chapterTitle: "烟盒", intent: "林舟发现烟盒的来历", pov: "老林",
      characters: ["老周", "林舟", "c1"], foreshadowings: ["烟盒上的半个字"], extraBannedWords: ["宿命", "灵石"],
    });
    expect(pack.markdown).toBe(`# 写作上下文包

## 作品

《长夜当铺》

一间只在夜里开门的当铺。

## 本章

- 章节：第 21 章 烟盒
- 视角：林舟（全章锁定）
- 意图：林舟发现烟盒的来历

## 出场角色

### 林舟（老林）
- 算盘：赎回父亲的刀
- 缺陷：不肯欠人情
- 高压反应：话变少，先动手
- 语言指纹：单句均长 ≤12 字；单轮 ≤40 字；口头禅 行吧；绝不说 阁下
- 当前状态：伤势 左手割伤；资源 铜烟盒；半袋米；位置 当铺

### 周掌柜（老周）

## 涉及伏笔

- **烟盒上的半个字**（已埋设，埋于第 3 章，预计第 15 章回收，已超期 6 章）
  - 盖子边露出半个“沈”字
  - 关联角色：林舟、沈知意
  - 进展：第 8 章 已推进：老周藏起烟盒

## 文风锚点

### 当铺夜谈

要点：短句；动作代替情绪

老周把灯芯拨短了一截。

## 禁词黑名单

- 本作品：灵石、宿命
- 通用：${pack.json.bannedWords.defaults.join("、")}
`);
    expect(pack.missing).toEqual([]);
    // 放行词不再进入黑名单
    expect(pack.json.bannedWords.defaults.some((word) => word.includes("仿佛"))).toBe(false);
    expect(pack.json.characters).toEqual([
      {
        name: "林舟", aliases: ["老林"], goal: "赎回父亲的刀", flaw: "不肯欠人情", stressResponse: "话变少，先动手",
        voice: { maxSentenceChars: 12, maxTurnChars: 40, bannedWords: ["阁下"], catchphrases: ["行吧"] },
        state: { injury: "左手割伤", resources: "铜烟盒\n半袋米", location: "当铺" },
      },
      { name: "周掌柜", aliases: ["老周"], voice: {}, state: {} },
    ]);
    expect(pack.json.foreshadowings[0]).toMatchObject({ overdueBy: 6, characters: ["林舟", "沈知意"] });
  });

  it("同样的输入总是得到同样的输出，并给出分节 Token 估算", () => {
    const request = { chapterNumber: 3, intent: "开场" };
    expect(packContext(bible, request)).toEqual(packContext(bible, request));
    const pack = packContext(bible, request);
    expect(pack.tokenEstimate).toBe(estimateTokens(pack.markdown));
    expect(pack.sections.map((section) => section.key)).toEqual(["project", "chapter", "characters", "foreshadowings", "style", "banned"]);
    expect(pack.sections.reduce((sum, section) => sum + section.tokens, 0)).toBeLessThanOrEqual(pack.tokenEstimate);
  });

  it("标题自带章节号时不重复报", () => {
    const chapterLine = (chapterNumber: number, chapterTitle: string) =>
      packContext(bible, { chapterNumber, chapterTitle }).markdown.split("\n").filter((line) => line.indexOf("- 章节：") === 0)[0];
    expect(chapterLine(21, "第21章 烟盒")).toBe("- 章节：第21章 烟盒");
    expect(chapterLine(21, "第二十一章 烟盒")).toBe("- 章节：第二十一章 烟盒");
    expect(chapterLine(22, "第21章 烟盒")).toBe("- 章节：第 22 章 第21章 烟盒");
  });

  it("不指定时带全部角色与未回收伏笔，空数组表示不带，找不到的单独列出", () => {
    const all = packContext(bible);
    expect(all.json.characters).toHaveLength(3);
    expect(all.json.foreshadowings.map((item) => item.title)).toEqual(["烟盒上的半个字", "碎瓷箱子"]);
    const none = packContext(bible, { characters: [], foreshadowings: [], styleAnchors: [] });
    expect(none.sections.map((section) => section.key)).toEqual(["project", "banned"]);
    expect(packContext(bible, { characters: ["路人甲"], foreshadowings: ["不存在"] }).missing).toEqual(["路人甲", "不存在"]);
  });
});

describe("伏笔状态机", () => {
  it("按当前章节计算超期，已回收的不算", () => {
    expect(findOverdueForeshadowings(bible.foreshadowings, 15)).toEqual([]);
    expect(findOverdueForeshadowings(bible.foreshadowings, 31).map((alert) => [alert.item.id, alert.overdueBy]))
      .toEqual([["f1", 16], ["f3", 1]]);
    expect(findOverdueForeshadowings(bible.foreshadowings, null)).toEqual([]);
  });

  it("一键推进：埋设 → 推进 → 回收，延期后重新推进", () => {
    expect([nextForeshadowingStatus("open"), nextForeshadowingStatus("advanced"), nextForeshadowingStatus("delayed"), nextForeshadowingStatus("resolved")])
      .toEqual(["advanced", "resolved", "advanced", null]);
  });

  it.each([
    ["第12章 雨夜", 12], ["第一百零三章", 103], ["第十章：归来", 10], ["第二十一回 夜战", 21], ["第１２章", 12],
    ["Chapter 8 - Rain", 8], ["012 雨夜", 12], ["7", 7], ["第一二三章", 123], ["第两千零五章", 2005],
    ["2026年计划", null], ["雨夜", null], ["", null],
  ])("从标题“%s”识别章节号", (title, expected) => {
    expect(parseChapterNumber(title)).toBe(expected);
  });
});

describe("章末状态变更", () => {
  const output = `好的，以下是结果：
\`\`\`json
{
  "chapter": 21,
  "characterUpdates": [
    { "character": "老林", "changes": { "injury": "", "location": "码头", "mood": "差" }, "reason": "包扎后去了码头" },
    { "character": "路人甲", "changes": { "injury": "断腿" } },
    { "character": "林舟", "changes": {} }
  ],
  "newForeshadowings": [
    { "title": "码头的灯", "detail": "三长两短", "expectedChapter": "25", "characters": ["老周", "不存在"] },
    { "title": "碎瓷箱子" },
    { "detail": "没有标题" }
  ],
  "foreshadowingUpdates": [
    { "foreshadowing": "烟盒上的半个字", "status": "resolved", "note": "认出是沈家的" },
    { "foreshadowing": "碎瓷箱子", "status": "坏状态" },
    { "foreshadowing": "不存在", "status": "advanced" }
  ]
}
\`\`\``;

  it("从带说明和代码块的模型输出里取出 JSON，丢弃残缺条目", () => {
    const diff = parseStateDiff(output);
    expect(diff).toEqual({
      chapter: 21,
      characterUpdates: [
        { character: "老林", changes: { injury: "", location: "码头" }, reason: "包扎后去了码头" },
        { character: "路人甲", changes: { injury: "断腿" } },
      ],
      newForeshadowings: [
        { title: "码头的灯", detail: "三长两短", expectedChapter: 25, characters: ["老周", "不存在"] },
        { title: "碎瓷箱子" },
      ],
      foreshadowingUpdates: [
        { foreshadowing: "烟盒上的半个字", status: "resolved", note: "认出是沈家的" },
        { foreshadowing: "不存在", status: "advanced" },
      ],
    });
    expect(parseStateDiff("没有 JSON")).toBeNull();
    expect(parseStateDiff("{坏的}")).toBeNull();
    expect(normalizeStateDiff(null)).toEqual({ characterUpdates: [], newForeshadowings: [], foreshadowingUpdates: [] });
  });

  it("预览给出变更前后，找不到或重复的条目列为跳过", () => {
    const plan = planStateDiff(bible, parseStateDiff(output)!);
    expect(plan.characterChanges).toEqual([
      { characterId: "c1", name: "林舟", field: "injury", before: "左手割伤", after: "", reason: "包扎后去了码头" },
      { characterId: "c1", name: "林舟", field: "location", before: "当铺", after: "码头", reason: "包扎后去了码头" },
    ]);
    expect(plan.newForeshadowings).toEqual([
      { title: "码头的灯", detail: "三长两短", plantedChapter: 21, expectedChapter: 25, characterIds: ["c3"], characterNames: ["周掌柜"] },
    ]);
    expect(plan.foreshadowingChanges).toEqual([
      { foreshadowingId: "f1", title: "烟盒上的半个字", before: "open", after: "resolved", note: "认出是沈家的" },
    ]);
    expect(plan.skipped.map((item) => [item.kind, item.reference])).toEqual([
      ["character", "路人甲"], ["new-foreshadowing", "碎瓷箱子"], ["foreshadowing", "不存在"],
    ]);
    expect(countPlannedChanges(plan)).toBe(4);
  });

  it("没有实际变化时不产生写入", () => {
    const plan = planStateDiff(bible, normalizeStateDiff({
      characterUpdates: [{ character: "林舟", changes: { location: "当铺" } }],
      foreshadowingUpdates: [{ foreshadowing: "f1", status: "open" }],
    }));
    expect(countPlannedChanges(plan)).toBe(0);
    expect(plan.skipped).toHaveLength(2);
    expect(appendProgressNote("", "已推进", 21, "认出字迹")).toBe("第 21 章 已推进：认出字迹");
    expect(appendProgressNote("旧记录\n", "已回收", null, "")).toBe("旧记录\n已回收");
  });
});

describe("写作动作的提示词", () => {
  it("作品模板覆写默认提示词，与默认相同或为空则不保存", () => {
    expect(normalizePromptTemplates({ draft: "  用第一人称写  ", beat_sheet: DEFAULT_NOVEL_PROMPTS.beat_sheet, deai_polish: " ", other: "x" }))
      .toEqual({ draft: "用第一人称写" });
    expect(buildDraftMessages({ template: { draft: "用第一人称写" } }).system).toBe("用第一人称写");
    expect(buildBeatSheetMessages({}).system).toBe(DEFAULT_NOVEL_PROMPTS.beat_sheet);
  });

  it("起稿带上下文、节拍与目标字数", () => {
    const { user } = buildDraftMessages({ contextMarkdown: "# 写作上下文包", beats: "### 节拍 1｜当铺", targetWords: 2500, previousText: "开头。", instruction: "多用对话" });
    expect(user).toContain("# 写作上下文包");
    expect(user).toContain("### 节拍 1｜当铺");
    expect(user).toContain("约 2500 字");
    expect(user).toContain("从这里接着写");
    expect(user).toContain("多用对话");
  });

  it("清洗注入带行号的问题清单，局部改写只带区间内的正文与问题", () => {
    const markdown = "林舟倒吸一口凉气。\n\n然而，门没关。\n\n他走了。";
    const lines = parseMarkdownLines(markdown);
    const analysis = analyzeMarkdown(markdown);
    const full = buildPolishMessages({ lines, analysis, styleAnchors: bible.styleAnchors }).user;
    expect(full).toContain("[HIGH] 第 1 行｜微表情水词｜“倒吸一口凉气”");
    expect(full).toContain("[MEDIUM] 第 3 行｜汇报腔连词｜“然而”");
    expect(full).toContain("1| 林舟倒吸一口凉气。\n\n3| 然而，门没关。\n\n5| 他走了。");
    expect(full).toContain("老周把灯芯拨短了一截。");
    const part = buildPolishMessages({ lines, analysis, range: { startLine: 3, endLine: 3 } }).user;
    expect(part).toContain("3| 然而，门没关。");
    expect(part).not.toContain("倒吸一口凉气");
    expect(part).not.toContain("他走了");
  });

  it("模型把行号抄回来时剥掉，正文里偶尔的数字不受影响", () => {
    expect(stripLineNumbers("1| 他走了。\n\n3| 门没关。")).toBe("他走了。\n\n门没关。");
    expect(stripLineNumbers("他走了。\n3| 门没关。\n灯灭了。")).toBe("他走了。\n3| 门没关。\n灯灭了。");
  });

  it("状态提取带角色当前状态与未回收伏笔", () => {
    const { user, system } = buildStateDiffMessages({ text: "正文", chapter: 21, bible });
    expect(system).toContain("只输出一个 JSON 对象");
    expect(user).toContain("- 林舟（老林）：伤势=左手割伤；资源=铜烟盒；半袋米；位置=当铺；关系=无");
    expect(user).toContain("- 烟盒上的半个字（open，已埋设）");
    expect(user).not.toContain("门外的第三个人");
  });
});
