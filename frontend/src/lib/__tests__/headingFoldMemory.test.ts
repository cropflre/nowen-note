import { beforeEach, describe, expect, it } from "vitest";
import { HEADING_FOLDS_KEY, HEADING_FOLDS_NOTE_LIMIT, readHeadingFolds, writeHeadingFolds } from "../headingFoldMemory";

const storedNotes = () => Object.keys(JSON.parse(localStorage.getItem(HEADING_FOLDS_KEY) || "{}"));

describe("标题折叠记忆", () => {
  beforeEach(() => localStorage.clear());

  it("按笔记分别记住，全部展开后不留记录", () => {
    writeHeadingFolds("a", ["blk_1", "blk_2"]);
    writeHeadingFolds("b", ["blk_3"]);
    expect(readHeadingFolds("a")).toEqual(["blk_1", "blk_2"]);
    expect(readHeadingFolds("b")).toEqual(["blk_3"]);
    expect(readHeadingFolds("c")).toEqual([]);

    writeHeadingFolds("a", []);
    expect(storedNotes()).toEqual(["b"]);
  });

  it("超出上限时丢掉最久没动过的笔记", () => {
    for (let index = 0; index < HEADING_FOLDS_NOTE_LIMIT; index += 1) writeHeadingFolds(`note-${index}`, ["blk"]);
    writeHeadingFolds("note-0", ["blk_new"]);
    writeHeadingFolds("latest", ["blk"]);
    expect(storedNotes()).toHaveLength(HEADING_FOLDS_NOTE_LIMIT);
    expect(readHeadingFolds("note-0")).toEqual(["blk_new"]);
    expect(readHeadingFolds("note-1")).toEqual([]);
  });

  it.each(["不是 JSON", "[]", "null", '{"a":"blk"}', '{"a":[1,null]}'])("存储内容损坏时当作没有折叠：%s", (raw) => {
    localStorage.setItem(HEADING_FOLDS_KEY, raw);
    expect(readHeadingFolds("a")).toEqual([]);
    writeHeadingFolds("a", ["blk"]);
    expect(readHeadingFolds("a")).toEqual(["blk"]);
  });
});
