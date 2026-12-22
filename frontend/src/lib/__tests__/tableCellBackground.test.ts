import { describe, expect, it } from "vitest";
import {
  TABLE_CELL_BACKGROUND_LIGHT,
  TABLE_CELL_BACKGROUND_TOKENS,
  isStoredTableCellBackground,
  normalizeTableCellBackground,
  parseTableCellBackground,
  tableCellBackgroundStyle,
  tableCellBackgroundToHex,
} from "@/lib/tableCellBackground";
import { readFileSync } from "node:fs";
import path from "node:path";

function cell(html: string) {
  const table = document.createElement("table");
  table.innerHTML = `<tbody><tr>${html}</tr></tbody>`;
  return table.querySelector("td")!;
}

describe("normalizeTableCellBackground", () => {
  it.each([
    ["red", "red"],
    ["#FFF2CC", "#fff2cc"],
    ["#abc", "#aabbcc"],
    ["#abcf", "#aabbcc"],
    ["rgb(255, 242, 204)", "#fff2cc"],
    ["rgba(255, 0, 0, 0.5)", "#ff000080"],
    ["rgb(255 0 0 / 50%)", "#ff000080"],
    [TABLE_CELL_BACKGROUND_LIGHT.blue, "blue"],
  ])("%s → %s", (input, expected) => expect(normalizeTableCellBackground(input)).toBe(expected));

  it.each([
    null, undefined, "", "transparent", "#fff", "rgb(255,255,255)", "rgba(0,0,0,0)", "rgb(300,0,0)",
    "url(https://example.com/x.png)", "red;position:fixed", "#fff2cc;color:red", "expression(alert(1))", "var(--x)",
  ])("拒绝或视为无背景：%s", (input) => expect(normalizeTableCellBackground(input)).toBeNull());

  it("存储值只接受 token 或规范化 hex", () => {
    expect(isStoredTableCellBackground("teal")).toBe(true);
    expect(isStoredTableCellBackground("#fff2cc")).toBe(true);
    for (const value of ["#FFF2CC", "#abc", "rgb(1,2,3)", "pink", 1, null]) expect(isStoredTableCellBackground(value)).toBe(false);
  });
});

describe("parseTableCellBackground", () => {
  it.each([
    ['<td data-nowen-cell-bg="green">x</td>', "green"],
    ['<td style="color:red; background-color: rgb(255, 242, 204)">x</td>', "#fff2cc"],
    ['<td style="background:#FFF2CC !important">x</td>', "#fff2cc"],
    ['<td bgcolor="#FFF2CC">x</td>', "#fff2cc"],
    ['<td style="background-color: var(--nowen-cell-bg-teal, #d5f3ef)">x</td>', "teal"],
    ['<td style="background: url(https://example.com/x.png)">x</td>', null],
    ["<td>x</td>", null],
  ])("%s", (html, expected) => expect(parseTableCellBackground(cell(html))).toBe(expected));
});

describe("渲染与导出", () => {
  it("token 走主题变量，自定义色补可读文字颜色，非法值不输出", () => {
    expect(tableCellBackgroundStyle("red")).toBe("background-color: var(--nowen-cell-bg-red, #fde4e3)");
    expect(tableCellBackgroundStyle("#fff2cc")).toContain("color: #1f2329");
    expect(tableCellBackgroundStyle("#102030")).toContain("color: #f5f6f7");
    expect(tableCellBackgroundStyle("red;position:fixed")).toBeNull();
    expect(tableCellBackgroundToHex("red")).toBe("FDE4E3");
  });

  it("样式表的浅色值与常量一致，深色主题每个 token 都有定义", () => {
    const css = readFileSync(path.resolve(__dirname, "../../table-cell-colors.css"), "utf8");
    for (const token of TABLE_CELL_BACKGROUND_TOKENS) {
      const values = [...css.matchAll(new RegExp(`--nowen-cell-bg-${token}:\\s*(#[0-9a-f]{6})`, "g"))].map((match) => match[1]);
      expect(values).toHaveLength(2);
      expect(values[0]).toBe(TABLE_CELL_BACKGROUND_LIGHT[token]);
      expect(values[1]).not.toBe(values[0]);
    }
  });
});
