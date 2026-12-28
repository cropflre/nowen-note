import { test as base, expect } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { createRequire } from "node:module";
import { spawn, type ChildProcess } from "node:child_process";
import { pathToFileURL } from "node:url";

const root = path.resolve("..");
const electron = createRequire(import.meta.url)("electron") as string;
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version as string;
const test = base.extend<{ server: string }>({
  server: async ({ browserName }, provide) => {
    void browserName;
    // Reuse the production-app fixture; it requires this temp profile prefix.
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-task-composer-browser-"));
    let backend: ChildProcess | undefined, logs = "";
    try {
      const port = await new Promise<number>(resolve => {
        const socket = net.createServer(); socket.listen(0, "127.0.0.1", () => {
          const port = (socket.address() as net.AddressInfo).port; socket.close(() => resolve(port));
        });
      });
      const server = `http://127.0.0.1:${port}`;
      backend = spawn(electron, ["--import", pathToFileURL(path.join(root, "backend/node_modules/tsx/dist/loader.mjs")).href, path.join(root, "backend/tests/task-composer-browser-server.ts")], {
        cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", TASK_COMPOSER_PROFILE: directory, FRONTEND_DIST: path.join(root, "frontend/dist"), PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"],
      });
      backend.stdout?.on("data", chunk => { logs += chunk; }); backend.stderr?.on("data", chunk => { logs += chunk; });
      await expect.poll(() => fetch(`${server}/api/health`).then(r => r.ok).catch(() => false), { timeout: 20000 }).toBe(true);
      await provide(server);
    } finally {
      if (backend && backend.exitCode === null) {
        const exited = new Promise<void>(resolve => backend!.once("exit", () => resolve())); backend.kill(); await exited;
      }
      fs.rmSync(directory, { recursive: true, force: true });
      if (backend?.exitCode && backend.exitCode !== 0) console.error(logs.slice(-1000));
    }
  },
});

test("nested notes keep their position on drag and persist sorting and moves (#869)", async ({ page, server }) => {
  const registration = await page.request.post(`${server}/api/auth/register`, { data: { username: "drag_user", password: "drag-browser-test-password" } });
  expect(registration.ok()).toBe(true);
  const account = await registration.json(), headers = { Authorization: `Bearer ${account.token}` };
  const create = async (title: string, parentId: string | null, nodeType = "folder") => {
    const response = await page.request.post(`${server}/api/knowledge-tree/nodes?workspaceId=personal`, { headers, data: { title, parentId, nodeType } });
    expect(response.ok()).toBe(true);
    return response.json() as Promise<{ id: string }>;
  };
  const a = await create("Root A", null), b = await create("Root B", null);
  const sub = await create("Subfolder", a.id);
  const second = await create("Second level", a.id, "note"), secondSibling = await create("Second sibling", a.id, "note");
  const third = await create("Third level", sub.id, "note"), thirdSibling = await create("Third sibling", sub.id, "note");
  const list = async () => {
    const response = await page.request.get(`${server}/api/knowledge-tree/?workspaceId=personal`, { headers });
    expect(response.ok()).toBe(true);
    return (await response.json()).nodes as Array<{ id: string; parentId: string | null; sortOrder: number }>;
  };
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(server);
  await page.evaluate(version => { localStorage.setItem("i18nextLng", "zh-CN"); localStorage.setItem("nowen-seen-version", version); }, version);
  await page.reload();
  await page.getByPlaceholder("admin", { exact: true }).fill("drag_user");
  await page.locator("input[type=password]").fill("drag-browser-test-password");
  await page.locator("button[type=submit]").click();
  const row = (id: string) => page.locator(`[data-knowledge-tree-node-id="${id}"]`).filter({ visible: true });
  await expect(row(a.id)).toBeVisible();
  const guide = page.locator('[data-knowledge-tree-node-id]').filter({ has: page.locator('button[title="Nowen Note 使用指南 / Guide"]') });
  if (await guide.count()) await guide.first().getByRole("button", { name: "折叠", exact: true }).click();
  for (const folder of [a, sub]) {
    const expand = row(folder.id).getByRole("button", { name: "展开", exact: true });
    if (await expand.count()) await expand.click();
  }

  // jsdom has no layout: explicitly catch the former 42px jump in a browser.
  for (const source of [second, third]) {
    const before = await row(source.id).boundingBox();
    const targetBefore = await row(b.id).boundingBox();
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    await row(source.id).dispatchEvent("dragstart", { dataTransfer });
    await expect(page.locator("[data-knowledge-tree-root-drop]")).toBeVisible();
    expect((await row(source.id).boundingBox())?.y).toBe(before?.y);
    expect((await row(b.id).boundingBox())?.y).toBe(targetBefore?.y);
    await row(source.id).dispatchEvent("dragend", { dataTransfer });
    await dataTransfer.dispose();
  }

  // Start a real native mouse drag before reading the target's position.
  const startDrag = async (id: string) => {
    await row(id).scrollIntoViewIfNeeded();
    const box = (await row(id).boundingBox())!;
    await page.mouse.move(box.x + 100, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 110, box.y + box.height / 2);
    await expect(page.locator("[data-knowledge-tree-root-drop]")).toBeVisible();
  };
  for (const [source, sibling, parent] of [[second, secondSibling, a], [third, thirdSibling, sub]]) {
    await startDrag(sibling.id);
    const target = (await row(source.id).boundingBox())!;
    await page.mouse.move(target.x + 100, target.y + 2);
    await page.mouse.up();
    await expect.poll(async () => (await list()).filter(node => node.parentId === parent.id)
      .sort((left, right) => left.sortOrder - right.sortOrder).map(node => node.id).filter(id => [source.id, sibling.id].includes(id)))
      .toEqual([sibling.id, source.id]);
    await startDrag(source.id);
    const destination = (await row(b.id).boundingBox())!;
    await page.mouse.move(destination.x + 100, destination.y + destination.height / 2);
    await page.mouse.up();
    await expect.poll(async () => (await list()).find(node => node.id === source.id)?.parentId).toBe(b.id);
  }
  await startDrag(thirdSibling.id);
  const rootDrop = (await page.locator("[data-knowledge-tree-root-drop]").boundingBox())!;
  await page.mouse.move(rootDrop.x + rootDrop.width / 2, rootDrop.y + rootDrop.height / 2);
  await page.mouse.up();
  await expect.poll(async () => (await list()).find(node => node.id === thirdSibling.id)?.parentId).toBeNull();
  await page.reload();
  await expect(row(thirdSibling.id)).toBeVisible();
  expect((await list()).filter(node => [second.id, third.id].includes(node.id)).every(node => node.parentId === b.id)).toBe(true);
});

test("deeply nested drags auto-scroll the tree, hover-expand folders, and move to upper ancestors", async ({ page, server }) => {
  const registration = await page.request.post(`${server}/api/auth/register`, { data: { username: "scroll_drag_user", password: "drag-browser-test-password" } });
  expect(registration.ok()).toBe(true);
  const account = await registration.json(), headers = { Authorization: `Bearer ${account.token}` };
  const create = async (title: string, parentId: string | null, nodeType = "folder") => {
    const response = await page.request.post(`${server}/api/knowledge-tree/nodes?workspaceId=personal`, { headers, data: { title, parentId, nodeType } });
    expect(response.ok()).toBe(true);
    return response.json() as Promise<{ id: string }>;
  };

  const targetRoot = await create("00-Target Root", null);
  const targetSub = await create("00-Target Sub", targetRoot.id);
  await create("00-Target Seed", targetSub.id, "note");
  const upperFolder = await create("01-Upper Folder", null);
  const deepFolder = await create("01-Deep Folder", upperFolder.id);
  const deepNotes: Array<{ id: string }> = [];
  for (let i = 1; i <= 32; i++) {
    deepNotes.push(await create(`Deep Note ${String(i).padStart(2, "0")}`, deepFolder.id, "note"));
  }
  const upperNote = await create("Upper Sibling Note", upperFolder.id, "note");

  const list = async () => {
    const response = await page.request.get(`${server}/api/knowledge-tree/?workspaceId=personal`, { headers });
    expect(response.ok()).toBe(true);
    return (await response.json()).nodes as Array<{ id: string; parentId: string | null; sortOrder: number }>;
  };

  await page.setViewportSize({ width: 1440, height: 680 });
  await page.goto(server);
  await page.evaluate(version => { localStorage.setItem("i18nextLng", "zh-CN"); localStorage.setItem("nowen-seen-version", version); }, version);
  await page.reload();
  await page.getByPlaceholder("admin", { exact: true }).fill("scroll_drag_user");
  await page.locator("input[type=password]").fill("drag-browser-test-password");
  await page.locator("button[type=submit]").click();

  const row = (id: string) => page.locator(`[data-knowledge-tree-node-id="${id}"]`).filter({ visible: true });
  const scrollContainer = page.locator('[data-sidebar-variant="desktop"] [data-swipe-blocker="knowledge-tree-scroll"]');
  await expect(row(upperFolder.id)).toBeVisible();

  const guide = page.locator('[data-knowledge-tree-node-id]').filter({ has: page.locator('button[title="Nowen Note 使用指南 / Guide"]') });
  if (await guide.count()) await guide.first().getByRole("button", { name: "折叠", exact: true }).click();
  // Ensure Target Root starts collapsed, and Upper Folder + Deep Folder are expanded.
  const targetCollapse = row(targetRoot.id).getByRole("button", { name: "折叠", exact: true });
  if (await targetCollapse.count()) await targetCollapse.click();
  for (const folder of [upperFolder, deepFolder]) {
    const expand = row(folder.id).getByRole("button", { name: "展开", exact: true });
    if (await expand.count()) await expand.click();
  }

  // Scroll deep into Deep Folder so Target Root and Upper Folder are completely off-screen.
  await expect(row(deepNotes[31].id)).toBeAttached();
  await scrollContainer.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const initialScrollTop = await scrollContainer.evaluate((el) => el.scrollTop);
  expect(initialScrollTop).toBeGreaterThan(200);

  // 1) Move a deeply scrolled note directly to its upper ancestor folder via the bottom ancestor dock.
  const noteToUpper = deepNotes[30];
  await row(noteToUpper.id).scrollIntoViewIfNeeded();
  const noteToUpperBox = (await row(noteToUpper.id).boundingBox())!;
  await page.mouse.move(noteToUpperBox.x + 80, noteToUpperBox.y + noteToUpperBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(noteToUpperBox.x + 90, noteToUpperBox.y + noteToUpperBox.height / 2);

  const upperAncestorPill = page.locator(`[data-knowledge-tree-ancestor-drop="${upperFolder.id}"]`);
  await expect(upperAncestorPill).toBeVisible();
  const upperPillBox = (await upperAncestorPill.boundingBox())!;
  await page.mouse.move(upperPillBox.x + upperPillBox.width / 2, upperPillBox.y + upperPillBox.height / 2);
  await page.mouse.up();
  await expect.poll(async () => (await list()).find(node => node.id === noteToUpper.id)?.parentId).toBe(upperFolder.id);

  // 2) Scroll back down, drag another deep note to the top edge to auto-scroll up,
  //    hover-expand Target Root, and drop into Target Sub.
  await scrollContainer.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const scrolledBeforeAuto = await scrollContainer.evaluate((el) => el.scrollTop);
  expect(scrolledBeforeAuto).toBeGreaterThan(200);

  const noteToScrollMove = deepNotes[29];
  await row(noteToScrollMove.id).scrollIntoViewIfNeeded();
  const sourceBox = (await row(noteToScrollMove.id).boundingBox())!;
  const containerBox = (await scrollContainer.boundingBox())!;

  await page.mouse.move(sourceBox.x + 80, sourceBox.y + sourceBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(sourceBox.x + 90, sourceBox.y + sourceBox.height / 2);
  await expect(page.locator("[data-knowledge-tree-drop-dock]")).toBeVisible();

  // Hold near top edge of the scroll viewport so auto-scroll brings Target Root back into view.
  await page.mouse.move(containerBox.x + 80, containerBox.y + 10, { steps: 6 });
  await expect.poll(async () => scrollContainer.evaluate((el) => el.scrollTop), { timeout: 6000 })
    .toBeLessThan(scrolledBeforeAuto - 150);
  await expect.poll(async () => scrollContainer.evaluate((el) => el.scrollTop), { timeout: 6000 })
    .toBe(0);

  // Hover over collapsed Target Root until it auto-expands, then drop into Target Sub.
  const targetRootBox = (await row(targetRoot.id).boundingBox())!;
  await page.mouse.move(targetRootBox.x + 80, targetRootBox.y + targetRootBox.height / 2, { steps: 4 });
  await expect(row(targetSub.id)).toBeVisible({ timeout: 4000 });
  const targetSubBox = (await row(targetSub.id).boundingBox())!;
  await page.mouse.move(targetSubBox.x + 80, targetSubBox.y + targetSubBox.height / 2, { steps: 2 });
  await page.mouse.up();

  await expect.poll(async () => (await list()).find(node => node.id === noteToScrollMove.id)?.parentId)
    .toBe(targetSub.id);

  // 3) Cross-level edge drop: drop a deep note onto the top edge of Upper Sibling Note to move into Upper Folder.
  const noteToUpperEdge = deepNotes[28];
  await row(noteToUpperEdge.id).scrollIntoViewIfNeeded();
  const edgeSourceBox = (await row(noteToUpperEdge.id).boundingBox())!;
  await page.mouse.move(edgeSourceBox.x + 80, edgeSourceBox.y + edgeSourceBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(edgeSourceBox.x + 90, edgeSourceBox.y + edgeSourceBox.height / 2);
  await expect(row(upperNote.id)).toBeVisible();
  const upperNoteBox = (await row(upperNote.id).boundingBox())!;
  await page.mouse.move(upperNoteBox.x + 80, upperNoteBox.y + 3, { steps: 3 });
  await page.mouse.up();

  await expect.poll(async () => (await list()).find(node => node.id === noteToUpperEdge.id)?.parentId)
    .toBe(upperFolder.id);
});
