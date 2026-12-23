import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import fs from "node:fs";

type JsonNode = { type: string; attrs?: Record<string, unknown>; content?: JsonNode[]; text?: string };
const version = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version as string;
const paragraph = (text: string): JsonNode => ({ type: "paragraph", ...(text ? { content: [{ type: "text", text }] } : {}) });
const table = (rows: number, columns: number, colwidth?: number, text = (r: number, c: number) => `R${r}C${c}`): JsonNode => ({
  type: "table",
  content: Array.from({ length: rows }, (_, r) => ({
    type: "tableRow",
    content: Array.from({ length: columns }, (_, c) => ({
      type: r === 0 ? "tableHeader" : "tableCell",
      attrs: { colspan: 1, rowspan: 1, colwidth: colwidth ? [colwidth] : null },
      content: [paragraph(text(r + 1, c + 1))],
    })),
  })),
});
const filler = (count: number) => Array.from({ length: count }, (_, index) => paragraph(`段落 ${index + 1}`));

const bar = (page: Page) => page.locator("[data-table-floating-bar]");
const rich = (page: Page) => page.locator(".ProseMirror").filter({ visible: true }).first();
const cell = (page: Page, text: string) => rich(page).locator("td, th").filter({ hasText: new RegExp(`^${text}$`) });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const box = async (locator: Locator) => (await locator.boundingBox())!;
const errors = new WeakMap<Page, string[]>();

async function openNote(page: Page, content: JsonNode[], options: { locked?: boolean; dark?: boolean; prefs?: Record<string, unknown> } = {}) {
  const collected: string[] = [];
  errors.set(page, collected);
  page.on("pageerror", (error) => collected.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") collected.push(message.text()); });

  const token = process.env.TABLE_E2E_TOKEN!;
  const api = process.env.TABLE_E2E_API!;
  const headers = { Authorization: `Bearer ${token}` };
  const [notebook] = await (await page.request.get(`${api}/api/notebooks`, { headers })).json() as { id: string }[];
  const created = await page.request.post(`${api}/api/notes`, {
    headers,
    data: { notebookId: notebook.id, title: "表格", contentFormat: "tiptap-json", content: JSON.stringify({ type: "doc", content }) },
  });
  expect(created.status(), await created.text()).toBe(201);
  const note = await created.json() as { id: string; version: number };
  if (options.locked) await page.request.put(`${api}/api/notes/${note.id}`, { headers, data: { isLocked: 1, version: note.version } });
  await page.addInitScript(({ token: value, version: seen, dark, prefs }) => {
    localStorage.setItem("nowen-token", value);
    localStorage.setItem("i18nextLng", "zh-CN");
    localStorage.setItem("nowen-seen-version", seen);
    localStorage.setItem("nowen-note-theme", dark ? "dark" : "light");
    if (prefs) localStorage.setItem("nowen.editor-experience-prefs.v1", JSON.stringify(prefs));
  }, { token, version, dark: !!options.dark, prefs: options.prefs });
  await page.goto(`/notes/${note.id}`);
  await expect(rich(page).locator("table")).toBeVisible({ timeout: 45_000 });
  const saved = async () => (JSON.parse(String((await (await page.request.get(`${api}/api/notes/${note.id}`, { headers })).json()).content)) as JsonNode).content!;
  return {
    saved,
    /** 等改动保存到服务端后创建分享，返回分享页地址。 */
    share: async (ready: (nodes: JsonNode[]) => boolean) => {
      await expect.poll(async () => ready(await saved()), { timeout: 15_000 }).toBe(true);
      const response = await page.request.post(`${api}/api/shares`, { headers, data: { noteId: note.id, permission: "view" } });
      expect(response.ok(), await response.text()).toBe(true);
      return `/share/${(await response.json() as { shareToken: string }).shareToken}`;
    },
  };
}

const grid = (page: Page) => rich(page).locator("table").evaluate((element) =>
  Array.from((element as HTMLTableElement).rows, (row) => Array.from(row.cells, (item) => item.textContent)));

/** 正文里的各个块：表格写成二维数组，其余取文字。 */
const blocks = (page: Page) => rich(page).evaluate((element) =>
  (element as unknown as { editor: Editor }).editor.state.doc.content.content.map((node) => node.type.name === "table"
    ? node.content.content.map((row) => row.content.content.map((item) => item.textContent))
    : node.textContent));

/** 点到这段文字的第 offset 个字后面。点击后编辑器稍晚才更新选区，没等到就粘贴会插到别处。 */
async function clickText(page: Page, text: string, offset: number) {
  const point = await rich(page).evaluate((element, target) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (walker.nextNode() && walker.currentNode.textContent !== target.text);
    const range = document.createRange();
    range.setStart(walker.currentNode, target.offset);
    const { x, y, height } = range.getClientRects()[0];
    return { x, y: y + height / 2 };
  }, { text, offset });
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => rich(page).evaluate((element) => {
    const { empty, $from } = (element as unknown as { editor: Editor }).editor.state.selection;
    return [empty, $from.parent.textContent, $from.parentOffset];
  })).toEqual([true, text, offset]);
}

/** 用合成事件粘贴，不碰系统剪贴板。 */
const paste = (page: Page, html: string, text: string) => rich(page).evaluate((element, content) => {
  const data = new DataTransfer();
  data.setData("text/html", content.html);
  data.setData("text/plain", content.text);
  element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}, { html, text });

async function dragSelect(page: Page, from: string, to: string) {
  const [a, b] = [await box(cell(page, from)), await box(cell(page, to))];
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
}

test.afterEach(async ({ page }) => {
  // local.adguard.org：本机广告拦截软件向页面注入的脚本被 CSP 拦下，与应用无关。
  // 内联脚本：后端托管页面时，CSP 会拦下 index.html 的两段内联启动脚本，每次打开都报，与编辑器无关。
  const known = /Failed to load resource|WebSocket|local\.adguard\.org|inline script (because it )?violates the following Content Security Policy/;
  expect(errors.get(page)?.filter((text) => !known.test(text))).toEqual([]);
});

test("光标打字不弹悬浮栏，框选后悬浮栏在整张表上方", async ({ page }) => {
  await openNote(page, [...filler(4), table(4, 3), ...filler(3)]);
  await cell(page, "R3C2").click();
  await page.keyboard.type("输入");
  await expect(bar(page)).toHaveCount(0);

  await dragSelect(page, "R3C1", "R4C2");
  await expect(bar(page)).toBeVisible();
  const [barBox, tableBox] = [await box(bar(page)), await box(rich(page).locator("table"))];
  expect(barBox.y + barBox.height).toBeLessThan(tableBox.y - 18);
  await expect(button(page, "合并单元格")).toBeVisible();
  await expect(button(page, "拆分单元格")).toHaveCount(0);
  await page.waitForTimeout(300);
  await expect(button(page, "添加批注")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("bar-light.png") });
  // 单元格内划选文字时仍可批注。
  await cell(page, "R2C2").dblclick();
  await expect(button(page, "添加批注")).toBeVisible();
  await dragSelect(page, "R3C1", "R4C2");
  await expect(button(page, "添加批注")).toHaveCount(0);

  await button(page, "合并单元格").click();
  await expect(button(page, "拆分单元格")).toBeVisible();
  await expect(button(page, "合并单元格")).toHaveCount(0);
});

test("背景色、对齐写入单元格并经服务端保存、重载后保留", async ({ page }) => {
  const { saved } = await openNote(page, [...filler(4), table(3, 3)], { dark: true });
  await dragSelect(page, "R2C1", "R3C2");
  await button(page, "单元格背景色").click();
  await page.getByRole("menuitemradio", { name: "蓝色" }).click();
  await button(page, "右对齐").last().click();
  await page.screenshot({ path: test.info().outputPath("bar-dark.png") });
  await expect.poll(async () => (await saved()).find((node) => node.type === "table")!.content![1].content!.map((item) => [item.attrs?.backgroundColor ?? null, item.attrs?.align ?? null]), { timeout: 15_000 })
    .toEqual([["blue", "right"], ["blue", "right"], [null, null]]);
  await page.reload();
  await expect(cell(page, "R2C1")).toHaveCSS("background-color", "rgb(31, 53, 87)");
  await expect(cell(page, "R2C1")).toHaveCSS("text-align", "right");
});

test("行列手柄、缝隙加号与末尾加号", async ({ page }) => {
  await openNote(page, [...filler(3), table(3, 3), ...filler(3)]);
  await cell(page, "R2C2").hover();
  const tableBox = await box(rich(page).locator("table"));
  const column = await box(button(page, "选中第 2 列"));
  const target = await box(cell(page, "R1C2"));
  expect(Math.abs(column.x - target.x)).toBeLessThan(1.5);
  expect(Math.abs(column.width - target.width)).toBeLessThan(1.5);
  expect(column.y + column.height).toBeLessThanOrEqual(tableBox.y + 1);
  const row = await box(button(page, "选中第 3 行"));
  expect(row.x + row.width).toBeLessThanOrEqual(tableBox.x + 1);
  await page.screenshot({ path: test.info().outputPath("rails.png") });

  await button(page, "选中第 2 列").click({ position: { x: 8, y: 9 } });
  await expect(rich(page).locator(".selectedCell")).toHaveCount(3);
  await expect(bar(page)).toBeVisible();
  await button(page, "选中第 2 列").click({ position: { x: 8, y: 9 } });
  await expect(page.getByRole("menuitem", { name: "左侧插入列" })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("column-menu.png") });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  await button(page, "在第 1 行下方插入行").hover();
  await expect(page.locator(".nowen-table-guide")).toBeVisible();
  await button(page, "在第 1 行下方插入行").click();
  await expect.poll(async () => (await grid(page)).map((cells) => cells[0])).toEqual(["R1C1", "", "R2C1", "R3C1"]);
  await button(page, "在第 2 列右侧插入列").click();
  await expect.poll(async () => (await grid(page))[0]).toEqual(["R1C1", "R1C2", "", "R1C3"]);
  await button(page, "在末尾添加一行").click();
  await button(page, "在末尾添加一列").click();
  await expect.poll(async () => { const value = await grid(page); return [value.length, value[0].length]; }).toEqual([5, 5]);

  await button(page, "选中整张表格").click();
  await expect(rich(page).locator(".selectedCell")).toHaveCount(25);
});

test("纵向与横向滚动时手柄不偏移、悬浮栏吸附", async ({ page }) => {
  await openNote(page, [...filler(3), table(30, 12, 160), ...filler(30)]);
  await cell(page, "R2C2").click();
  await dragSelect(page, "R2C1", "R3C2");
  const scroller = page.locator("[data-note-reading-scroll]").first();
  await scroller.evaluate((element) => { element.scrollTop = 500; });
  const scrollerBox = await box(scroller);
  await expect.poll(async () => Math.round((await box(bar(page))).y - scrollerBox.y)).toBe(8);

  await cell(page, "R16C2").hover();
  await rich(page).locator(".tableWrapper").evaluate((element) => { element.scrollLeft = 300; });
  await cell(page, "R16C4").hover();
  await expect.poll(async () => Math.abs((await box(button(page, "选中第 16 行"))).y - (await box(cell(page, "R16C4"))).y)).toBeLessThan(1.5);
  await scroller.evaluate((element) => { element.scrollTop = 0; });
  await cell(page, "R3C4").hover();
  await expect.poll(async () => Math.abs((await box(button(page, "选中第 4 列"))).x - (await box(cell(page, "R1C4"))).x)).toBeLessThan(1.5);
  const wrapper = await box(rich(page).locator(".tableWrapper"));
  for (const handle of await page.locator('.nowen-table-handle[data-axis="column"]').all()) {
    const item = await box(handle);
    expect(item.x).toBeGreaterThanOrEqual(wrapper.x - 1);
    expect(item.x + item.width).toBeLessThanOrEqual(wrapper.x + wrapper.width + 1);
  }
  await scroller.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(bar(page)).toBeHidden();
});

test("列宽、行高拖拽与外置手柄共存", async ({ page }) => {
  await openNote(page, [...filler(3), table(3, 3, 140), ...filler(3)]);
  const first = await box(cell(page, "R2C1"));
  await page.mouse.move(first.x + first.width - 2, first.y + 10);
  await page.mouse.move(first.x + first.width - 1, first.y + 12);
  await page.mouse.down();
  await page.mouse.move(first.x + first.width + 60, first.y + 12, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await box(cell(page, "R2C1"))).width).toBeGreaterThan(190);
  await expect.poll(async () => Math.abs((await box(button(page, "选中第 2 列"))).x - (await box(cell(page, "R1C2"))).x)).toBeLessThan(1.5);

  const second = await box(cell(page, "R2C2"));
  const rowHandle = page.locator(".tiptap-row-resize-handle");
  // 指针停在手柄上来回移动时不能闪隐。
  await page.mouse.move(second.x + 50, second.y + second.height - 10);
  await expect(rowHandle).toBeVisible();
  for (let step = 1; step <= 8; step += 1) {
    await page.mouse.move(second.x + 50 + step, second.y + second.height - 4);
    await page.waitForTimeout(40);
    expect(await rowHandle.isVisible(), `第 ${step} 次移动`).toBe(true);
  }
  await page.mouse.click(second.x + 58, second.y + second.height - 4, { button: "right" });
  await expect(page.getByRole("menu", { name: "单元格菜单" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.move(second.x + 50, second.y + second.height - 10);
  await page.mouse.move(second.x + 50, second.y + second.height - 4);
  await expect(rowHandle).toBeVisible();
  await page.mouse.down();
  await page.mouse.move(second.x + 50, second.y + second.height + 40, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await box(cell(page, "R2C2"))).height).toBeGreaterThan(second.height + 30);
  await cell(page, "R3C2").hover();
  await expect.poll(async () => Math.abs((await box(button(page, "选中第 3 行"))).y - (await box(cell(page, "R3C1"))).y)).toBeLessThan(1.5);
});

test("块拖拽手柄不与行列手柄重叠，也不进入单元格", async ({ page }) => {
  await openNote(page, [...filler(3), table(4, 3), ...filler(3)]);
  await cell(page, "R3C2").hover();
  await cell(page, "R3C1").hover();
  const grip = page.getByTestId("rich-text-block-grip");
  await expect(grip).toBeVisible();
  const gripBox = await box(grip);
  const corner = await box(button(page, "选中整张表格"));
  expect(gripBox.x + gripBox.width).toBeLessThanOrEqual(corner.x + 0.5);
  await button(page, "选中第 3 行").hover({ position: { x: 9, y: 6 } });
  await expect(grip).toBeHidden();
});

test("整表对齐与宽度立即生效，尺寸对话框只删末尾，均分列宽", async ({ page }) => {
  await openNote(page, [...filler(3), table(4, 4, 100), ...filler(3)]);
  await cell(page, "R2C2").click();
  await button(page, "表格设置").click();
  await expect(bar(page)).toBeVisible();
  await button(page, "表格布局").click();
  await page.screenshot({ path: test.info().outputPath("layout-menu.png") });
  await page.getByRole("menuitemradio", { name: "表格居中" }).click();
  await expect.poll(async () => {
    const [inner, outer] = [await box(rich(page).locator("table")), await box(rich(page).locator(".tableWrapper"))];
    return Math.abs((inner.x - outer.x) - (outer.x + outer.width - inner.x - inner.width));
  }).toBeLessThan(2);
  await button(page, "表格布局").click();
  await page.getByRole("menuitemradio", { name: "100%" }).click();
  await expect.poll(async () => Math.abs((await box(rich(page).locator("table"))).width - (await box(rich(page).locator(".tableWrapper"))).width)).toBeLessThan(2);

  await button(page, "表格布局").click();
  await page.getByRole("menuitem", { name: "调整表格尺寸" }).click();
  await expect(page.getByRole("spinbutton").first()).toHaveValue("4");
  await page.getByRole("spinbutton").first().fill("3");
  await page.getByRole("spinbutton").last().fill("2");
  await page.getByRole("button", { name: "确认" }).click();
  await expect.poll(() => grid(page)).toEqual([["R1C1", "R1C2"], ["R2C1", "R2C2"], ["R3C1", "R3C2"]]);
});

test("右键菜单：保留框选、避让视口、点击外部关闭", async ({ page }) => {
  await openNote(page, [...filler(3), table(4, 3, undefined, (r, c) => (r === 2 && c === 2 ? "13800138000" : `R${r}C${c}`)), ...filler(3)]);
  await dragSelect(page, "R3C1", "R4C2");
  await cell(page, "R4C1").click({ button: "right" });
  const menu = page.getByRole("menu", { name: "单元格菜单" });
  await expect(menu).toBeVisible();
  await expect(rich(page).locator(".selectedCell")).toHaveCount(4);
  await expect(menu.getByRole("menuitem", { name: "合并单元格" })).toBeVisible();
  const menuBox = await box(menu);
  expect(menuBox.y).toBeGreaterThanOrEqual(8);
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(800 - 7);
  await page.screenshot({ path: test.info().outputPath("context-menu.png") });
  await page.mouse.click(1200, 20);
  await expect(menu).toHaveCount(0);

  await cell(page, "13800138000").click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "拨打电话" })).toBeVisible();
  await menu.getByRole("menuitem", { name: "删除所选行" }).click();
  await expect.poll(async () => (await grid(page)).map((cells) => cells[0])).toEqual(["R1C1", "R3C1", "R4C1"]);

  await cell(page, "R3C2").click({ button: "right" });
  await menu.getByRole("menuitem", { name: "文本与块菜单" }).click();
  await expect(page.getByRole("menuitem", { name: /粘贴/ }).first()).toBeVisible();
});

test("分享页保留合并单元格与背景色", async ({ page }) => {
  const { share } = await openNote(page, [...filler(1), table(4, 3)]);
  await dragSelect(page, "R1C1", "R1C2");
  await button(page, "合并单元格").click();
  await dragSelect(page, "R2C3", "R3C3");
  await button(page, "合并单元格").click();
  await button(page, "单元格背景色").click();
  await page.getByRole("menuitemradio", { name: "蓝色" }).click();
  await page.goto(await share((nodes) => nodes.find((node) => node.type === "table")!.content![1].content![2].attrs?.backgroundColor === "blue"));
  const shared = page.locator(".shared-note-content table");
  await expect(shared).toBeVisible({ timeout: 20_000 });
  const spans = await shared.evaluate((element) => Array.from((element as HTMLTableElement).rows, (row) => Array.from(row.cells, (item) => [item.colSpan, item.rowSpan])));
  expect(spans).toEqual([[[2, 1], [1, 1]], [[1, 1], [1, 1], [1, 2]], [[1, 1], [1, 1]], [[1, 1], [1, 1], [1, 1]]]);
  const [wide, corner, bottom] = [await box(shared.locator("tr").nth(0).locator("th, td").nth(0)), await box(shared.locator("tr").nth(1).locator("th, td").nth(2)), await box(shared.locator("tr").nth(3).locator("th, td").nth(2))];
  // 合并后的几何位置与下方行对齐，没有整列错位。
  expect(Math.abs(wide.x + wide.width - corner.x)).toBeLessThan(1.5);
  expect(Math.abs(corner.x - bottom.x)).toBeLessThan(1.5);
  expect(Math.abs(corner.y + corner.height - bottom.y)).toBeLessThan(1.5);
  await expect(shared.locator("tr").nth(1).locator("th, td").nth(2)).toHaveCSS("background-color", "rgb(223, 234, 255)");
  await page.screenshot({ path: test.info().outputPath("shared-merged.png") });
});

test("粘贴带合并单元格的表格，保存后仍保留合并", async ({ page }) => {
  const { saved } = await openNote(page, [...filler(1), table(2, 2), { type: "paragraph" }]);
  await rich(page).locator("p").last().click();
  // 点击后编辑器稍晚才更新选区，没等到就粘贴会插到别处。
  await expect.poll(() => rich(page).evaluate((element) => {
    const { selection, doc } = (element as unknown as { editor: Editor }).editor.state;
    return selection.$from.index(0) === doc.childCount - 1;
  })).toBe(true);
  await paste(page, '<table><tr><th colspan="2">宽</th><td rowspan="2" style="background:#FFF2CC">高</td></tr><tr><td>甲</td><td>乙</td></tr></table>', "宽\t高\n甲\t乙");
  await expect(rich(page).locator("table")).toHaveCount(2);
  await expect.poll(async () => (await saved()).filter((node) => node.type === "table")[1]?.content![0].content!.map((item) => [item.attrs?.colspan, item.attrs?.rowspan, item.attrs?.backgroundColor ?? null]), { timeout: 15_000 })
    .toEqual([[2, 1, null], [1, 2, "#fff2cc"]]);
  await page.reload();
  await expect(rich(page).locator("table").nth(1).locator("th").first()).toHaveAttribute("colspan", "2", { timeout: 20_000 });
});

const PASTED = [["一", "二"], ["三", "四"]];
const pasteGrid = (page: Page) => paste(page, "<table><tr><td>一</td><td>二</td></tr><tr><td>三</td><td>四</td></tr></table>", "一\t二\n三\t四");

test("在段落里粘贴表格，光标后面的文字留在表格外，撤销一次恢复", async ({ page }) => {
  const { saved } = await openNote(page, [paragraph("甲乙丙丁"), paragraph("下一段"), table(2, 2), paragraph("")]);
  const [before, ...rest] = await blocks(page);
  for (const [offset, expected] of [
    [0, [PASTED, "甲乙丙丁"]],
    [4, ["甲乙丙丁", PASTED]],
    [2, ["甲乙", PASTED, "丙丁"]],
  ] as const) {
    await clickText(page, "甲乙丙丁", offset);
    await pasteGrid(page);
    await expect.poll(() => blocks(page)).toEqual([...expected, ...rest]);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => blocks(page)).toEqual([before, ...rest]);
  }

  await clickText(page, "甲乙丙丁", 2);
  await pasteGrid(page);
  await page.keyboard.type("续");
  await expect.poll(() => blocks(page)).toEqual(["甲乙", PASTED, "续丙丁", ...rest]);
  await page.screenshot({ path: test.info().outputPath("paste-inside-paragraph.png") });
  await expect.poll(async () => (await saved()).slice(0, 3).map((node) => node.type === "table" ? "table" : node.content?.[0].text), { timeout: 15_000 })
    .toEqual(["甲乙", "table", "续丙丁"]);
});

test("光标在单元格里粘贴表格，从这一格起按格填入，不够时加行加列", async ({ page }) => {
  await openNote(page, [...filler(1), table(2, 2), paragraph("")]);
  await clickText(page, "R2C2", 2);
  await pasteGrid(page);
  await expect.poll(() => grid(page)).toEqual([["R1C1", "R1C2", ""], ["R2C1", "一", "二"], ["", "三", "四"]]);
  await page.screenshot({ path: test.info().outputPath("paste-into-cells.png") });
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => grid(page)).toEqual([["R1C1", "R1C2"], ["R2C1", "R2C2"]]);
});

test("横向滚动后仍能拖动行高，撤销一次恢复原高度", async ({ page }) => {
  await openNote(page, [...filler(1), table(3, 12, 160), ...filler(1)]);
  await rich(page).locator(".tableWrapper").evaluate((element) => { element.scrollLeft = 500; });
  const target = await box(cell(page, "R2C6"));
  await page.mouse.move(target.x + 60, target.y + target.height - 10);
  await expect(page.locator(".tiptap-row-resize-handle")).toBeVisible();
  await page.mouse.move(target.x + 60, target.y + target.height - 4);
  await page.mouse.down();
  await page.mouse.move(target.x + 60, target.y + target.height + 40, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await box(cell(page, "R2C6"))).height).toBeGreaterThan(target.height + 30);
  await rich(page).focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => Math.abs((await box(cell(page, "R2C6"))).height - target.height)).toBeLessThan(1);
});

for (const [name, start, end] of [["屏幕中部的几行", 340, 340], ["几乎占满屏幕的多段", 160, 560]] as const) {
  test(`竖排划词菜单不遮挡选中的文字：${name}`, async ({ page }) => {
    const long = (index: number) => paragraph(`第 ${index + 1} 段：${"这是一段比较长的正文，用来占满整行宽度。".repeat(6)}`);
    await openNote(page, [...Array.from({ length: 14 }, (_, index) => long(index)), table(2, 2)], { prefs: { selectionMenuStyle: "vertical" } });
    const paragraphs = await Promise.all((await rich(page).locator(":scope > p").all()).map(box));
    const [from, to] = [start, end].map((top) => paragraphs.find((item) => item.y >= top)!);
    await page.mouse.move(from.x + 300, from.y + 12);
    await page.mouse.down();
    await page.mouse.move(to.x + 300, to.y + to.height - 12, { steps: 10 });
    await page.mouse.up();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect.poll(() => menu.evaluate((element) => {
      const area = element.getBoundingClientRect();
      return Array.from(getSelection()!.getRangeAt(0).getClientRects()).filter((line) =>
        Math.min(line.right, area.right) - Math.max(line.left, area.left) > 1 && Math.min(line.bottom, area.bottom) - Math.max(line.top, area.top) > 1).length;
    }), { message: "被菜单压住的行数" }).toBe(0);
  });
}

test("只读笔记不显示任何表格编辑控件", async ({ page }) => {
  await openNote(page, [...filler(3), table(3, 3)], { locked: true });
  await cell(page, "R2C2").hover();
  await cell(page, "R2C2").click();
  await page.waitForTimeout(300);
  await expect(page.locator("[data-table-edge-layer]")).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
});

test.describe("移动端", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("底部工具栏固定在底边，一级动作直接可用且无 Emoji", async ({ page }) => {
    await openNote(page, [...filler(2), table(3, 3)]);
    await cell(page, "R2C2").tap();
    const mobile = page.locator("[data-table-mobile-bar]");
    await expect(mobile).toBeVisible();
    await expect(bar(page)).toHaveCount(0);
    const mobileBox = await box(mobile);
    expect(Math.round(mobileBox.y + mobileBox.height)).toBe(844);
    expect(await mobile.textContent()).not.toMatch(/\p{Extended_Pictographic}/u);
    await mobile.getByRole("button", { name: "+行" }).click();
    await mobile.getByRole("button", { name: "+列" }).click();
    await expect.poll(async () => { const value = await grid(page); return [value.length, value[0].length]; }).toEqual([4, 4]);
    await mobile.getByRole("button", { name: "样式" }).click();
    await page.screenshot({ path: test.info().outputPath("mobile-style.png") });
    await mobile.getByRole("menuitemradio", { name: "绿色" }).click();
    await expect(cell(page, "R2C2")).toHaveAttribute("data-nowen-cell-bg", "green");
    await mobile.getByRole("button", { name: "更多" }).click();
    await page.screenshot({ path: test.info().outputPath("mobile-more.png") });
    await mobile.getByRole("menuitem", { name: "删除所选行" }).click();
    await expect.poll(async () => (await grid(page)).map((cells) => cells[0])).toEqual(["R1C1", "", "R3C1"]);
  });
});
