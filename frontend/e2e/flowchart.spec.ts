import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

// 新建流程图 → 加节点 → 连线 → 蛇形排列 → 刷新核对 → 存成模板再新建，全程走真实后端和构建产物。
const root = path.resolve("..");
const runtime = process.env.NOWEN_QA_NODE || (createRequire(import.meta.url)("electron") as string);
const { version: uiVersion } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { version: string };

interface FlowNode { id: string; text: string; x: number; y: number; width: number; height: number }
interface Flow {
  nodes: FlowNode[];
  edges: Array<{ from: { nodeId: string; side: string }; to: { nodeId: string; side: string } }>;
}

/** 画布上实际画出来的节点位置和走线。 */
const readCanvas = (page: Page) => page.evaluate(() => ({
  nodes: Array.from(document.querySelectorAll<HTMLElement>(".react-flow__node")).map((node) => [node.dataset.id, node.textContent, node.style.transform]),
  paths: Array.from(document.querySelectorAll(".react-flow__edge .flow-edge-highlight")).map((item) => item.getAttribute("d")),
}));

test("draws, arranges and reopens a flowchart", async ({ page }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-v3-browser-"));
  const frontend = path.join(directory, "frontend");
  fs.cpSync(path.join(root, "frontend/dist"), frontend, { recursive: true });
  const port = await new Promise<number>(resolve => { const socket = net.createServer(); socket.listen(0, "127.0.0.1", () => { const value = (socket.address() as net.AddressInfo).port; socket.close(() => resolve(value)); }); });
  const url = `http://127.0.0.1:${port}`;
  let logs = "";
  const server = spawn(runtime, ["--import", pathToFileURL(path.join(root, "backend/node_modules/tsx/dist/loader.mjs")).href, path.join(root, "backend/tests/application-v3-browser-server.ts")], {
    cwd: root,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", V3_BROWSER_PROFILE: directory, FRONTEND_DIST: frontend, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", chunk => { logs += chunk; }); server.stderr.on("data", chunk => { logs += chunk; });
  try {
    await expect.poll(() => fetch(`${url}/api/health`).then(response => response.ok).catch(() => false), { timeout: 30000, message: "Disposable backend starts" }).toBe(true);
    const session = await (await page.request.post(`${url}/api/auth/login`, { data: { username: "v3_browser", password: "v3-browser-test-password" } })).json() as { token: string; refreshToken?: string };
    await page.addInitScript(({ token, refreshToken, version }) => {
      localStorage.setItem("nowen-token", token);
      if (refreshToken) localStorage.setItem("nowen-refresh-token", refreshToken);
      localStorage.setItem("i18nextLng", "zh-CN");
      localStorage.setItem("nowen-seen-version", version);
    }, { ...session, version: uiVersion });

    await page.goto(url);
    await page.getByRole("button", { name: "思维导图", exact: true }).click({ timeout: 30000 });
    await page.getByRole("button", { name: "新建脑图" }).first().click({ timeout: 30000 });
    await page.locator("[data-diagram-template-category=flowchart]").click();
    await page.locator("[data-diagram-template=blank-flowchart]").click();
    await expect(page.locator("[data-flowchart-canvas]")).toBeVisible({ timeout: 30000 });
    const mapId = page.url().split("/").pop()!;
    const get = async <T,>(resource: string) => await (await page.request.get(`${url}/api${resource}`, { headers: { Authorization: `Bearer ${session.token}` } })).json() as T;
    const readData = async (id: string) => JSON.parse((await get<{ data: string }>(`/mindmaps/${id}`)).data) as { flow: Flow; isTemplate?: boolean };
    const saved = async () => (await readData(mapId)).flow;

    // 第一个节点从形状面板加，后面几步点节点旁的加号。
    const name = async (text: string) => {
      await page.locator("[data-flow-text-editor] textarea").fill(text);
      await page.keyboard.press("Enter");
    };
    await page.locator("[data-flow-shape=terminator]").click();
    await name("开始");
    for (const text of ["投料", "混合", "干燥"]) {
      await page.locator("[data-flow-add=right]").click();
      await name(text);
    }
    await expect.poll(async () => (await saved()).nodes.length).toBe(4);

    // 单独拖入一个节点，再从“干燥”拉一条线过去。
    await page.getByRole("button", { name: "适应视图" }).last().click();
    const pane = (await page.locator(".react-flow__pane").boundingBox())!;
    await page.locator("[data-flow-shape=process]").dragTo(page.locator(".react-flow__pane"), { targetPosition: { x: pane.width / 2, y: pane.height - 90 } });
    await name("包装");
    const node = (text: string) => page.locator(".react-flow__node", { hasText: text });
    const center = async (text: string, side: string) => {
      const box = (await node(text).locator(`.react-flow__handle-${side}`).boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    await node("干燥").hover();
    const from = await center("干燥", "bottom");
    const to = await center("包装", "top");
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 });
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => (await saved()).edges.length).toBe(4);

    // 每行 3 个：第一行从左到右，第二行从右到左，转弯处从底边接到顶边。
    await page.keyboard.press("Escape");
    await page.locator("[data-flow-arrange]").click();
    await page.getByLabel("每行节点数").fill("3");
    await page.getByRole("button", { name: "排列", exact: true }).click();
    const centers = (flow: Flow) => Object.fromEntries(flow.nodes.map((item) => [item.text, { x: item.x + item.width / 2, y: item.y + item.height / 2 }]));
    await expect.poll(async () => { const at = centers(await saved()); return at["干燥"].x - at["混合"].x; }, { message: "Second row starts under the end of the first" }).toBe(0);
    const flow = await saved();
    const at = centers(flow);
    expect(at["开始"].x).toBeLessThan(at["投料"].x);
    expect(at["投料"].x).toBeLessThan(at["混合"].x);
    expect(at["包装"].x).toBe(at["投料"].x);
    expect(new Set(Object.values(at).map(({ y }) => y)).size).toBe(2);
    const byText = (text: string) => flow.nodes.find((item) => item.text === text)!.id;
    expect(flow.edges.find((edge) => edge.to.nodeId === byText("干燥"))).toMatchObject({ from: { nodeId: byText("混合"), side: "bottom" }, to: { side: "top" } });

    // 刷新后画面和刷新前一样；导出的 SVG 走线和画布一样。
    const before = await readCanvas(page);
    expect(before.nodes).toHaveLength(5);
    expect(before.paths).toHaveLength(4);
    await page.reload();
    await expect(page.locator(".react-flow__node")).toHaveCount(5, { timeout: 30000 });
    expect(await readCanvas(page)).toEqual(before);
    const download = page.waitForEvent("download");
    await page.locator("[data-diagram-export]").click();
    await page.locator("[data-diagram-export-format=svg]").click();
    const svg = fs.readFileSync(await (await download).path(), "utf8");
    for (const { text } of flow.nodes) expect(svg).toContain(text);
    for (const line of before.paths) expect(svg).toContain(`"${line}"`);
    await page.screenshot({ path: test.info().outputPath("flowchart.png") });

    // 存成模板，原图不变；再从模板库用它新建，改新图不影响模板。
    await page.locator("[data-diagram-save-template]").click();
    const dialog = page.getByRole("dialog").filter({ hasText: "另存为模板" });
    await dialog.getByRole("textbox").fill("车间流程模板");
    await dialog.getByRole("button", { name: "保存" }).click();
    const templates = () => get<Array<{ id: string; title: string; isTemplate?: number }>>("/mindmaps").then((maps) => maps.filter((map) => map.isTemplate));
    await expect.poll(async () => (await templates()).map(({ title }) => title)).toEqual(["车间流程模板"]);
    const [{ id: templateId }] = await templates();
    const template = await readData(templateId);
    expect(template).toMatchObject({ isTemplate: true, flow });
    expect((await readData(mapId)).isTemplate).toBeUndefined();

    await page.getByRole("button", { name: "思维导图", exact: true }).click();
    await page.getByRole("button", { name: "新建脑图" }).first().click();
    await page.locator("[data-diagram-template-category=custom]").click();
    await page.locator(`[data-diagram-template="${templateId}"]`).click();
    await page.waitForURL((current) => /\/mindmaps\/[\w-]{36}$/.test(current.pathname) && ![mapId, templateId].some((id) => current.pathname.endsWith(id)));
    const copyId = page.url().split("/").pop()!;
    await expect(page.locator(".react-flow__node")).toHaveCount(5, { timeout: 30000 });
    await node("包装").dblclick();
    await name("只改新图");
    await expect.poll(async () => (await readData(copyId)).flow.nodes.map(({ text }) => text)).toContain("只改新图");
    expect((await readData(copyId)).isTemplate).toBeUndefined();
    expect(await readData(templateId)).toEqual(template);

    // 脑图工具栏的按钮最多，窗口变窄时也要每个都看得见、点得到。
    await page.getByRole("button", { name: "思维导图", exact: true }).click();
    await page.getByRole("button", { name: "新建脑图" }).first().click();
    await page.locator("[data-diagram-template=blank-mindmap]").click();
    await expect(page.locator("[data-mindmap-node-id=root]")).toBeVisible({ timeout: 30000 });
    for (const width of [1100, 1024, 820]) {
      await page.setViewportSize({ width, height: 800 });
      await expect.poll(() => page.locator("[data-diagram-save-template]").locator("..").evaluate((toolbar) => (
        Array.from(toolbar.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")).filter((button) => {
          const { left, top, width: buttonWidth, height } = button.getBoundingClientRect();
          return !button.contains(document.elementFromPoint(left + buttonWidth / 2, top + height / 2));
        }).map((button) => button.title || button.textContent)
      )), { message: `${width}px 宽的窗口里点不到的按钮` }).toEqual([]);
    }
  } catch (error) {
    console.log(logs.slice(-4000));
    throw error;
  } finally {
    if (server.exitCode === null) { const exited = new Promise<void>(resolve => server.once("exit", () => resolve())); server.kill(); await exited; }
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
