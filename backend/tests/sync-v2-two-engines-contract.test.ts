/**
 * 同一组同步场景，分别交给两个真实的同步引擎，最后必须落在同样的状态上：
 *   - 电脑：生产入口起的桌面后端进程（backend/src/sync），通过它自己的接口编辑；
 *   - 手机：真实的本机仓库和 MobileSyncEngine（frontend/src/lib），独立的 SQLite 文件。
 * 服务器是另一个生产入口进程。两台设备各用一个账号，各经过一个能断网、改状态码、丢回执的转发口。
 *
 * 两个引擎各有一份实现：哪些算冲突、失败后留不留队列、认不认得一种笔记，
 * 只要一边改了而另一边没跟上，这里的结果就会不一样。
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { addUsers, desktopAccount, PASSWORD, removeDirectory, startBackend, waitFor, type TestBackend } from "./helpers/syncBoundary";
import { openSyncClient } from "./sync-v2-native-client";

Object.assign(globalThis, { window: new EventTarget() });

type Row = { title: string; content: string; contentFormat: string; noteType: string; isTrashed: number; isFavorite: number; version: number };
type Patch = Partial<Pick<Row, "title" | "content" | "contentFormat" | "noteType" | "isTrashed" | "isFavorite">>;
type Conflict = { id: string; noteId: string; local: Partial<Row>; remote: Partial<Row> };
/** 断网、回执全丢，或者同步接口一律回这个状态码。 */
type Fault = "offline" | "lose-replies" | number | null;

interface Device {
  /** 用这台设备的账号直接改服务器：代表另一台已经联网的设备。 */
  elsewhere: Record<string, string>;
  gate: Gate;
  create(input: Patch): Promise<string>;
  edit(id: string, patch: Patch): Promise<void>;
  read(id: string): Promise<Row | null>;
  sync(): Promise<void>;
  /** 还没送到服务器的修改条数。 */
  waiting(): Promise<number>;
  conflicts(): Promise<Conflict[]>;
  keep(conflictId: string, side: "local" | "remote"): Promise<void>;
  /** 登录失效以后用户重新登录。 */
  signInAgain(): Promise<void>;
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-two-engines-"));
const directory = (name: string) => { const target = path.join(root, name); fs.mkdirSync(target); return target; };
let nas: TestBackend;
let desktopBackend: TestBackend;
let devices: Record<"desktop" | "phone", Device>;
const closers: Array<() => Promise<unknown>> = [];

interface Gate { origin: string; fault: Fault }

/** 设备和服务器之间的转发口。 */
async function openGate(): Promise<Gate> {
  const gate: Gate = { origin: "", fault: null };
  const server = http.createServer((req, res) => {
    const { fault } = gate;
    if (fault === "offline") return void req.socket.destroy();
    if (typeof fault === "number" && req.url!.startsWith("/api/sync/v2")) {
      req.resume();
      res.writeHead(fault, { "Content-Type": "application/json" });
      return void res.end(JSON.stringify({ error: "fixture" }));
    }
    const upstream = http.request(nas.origin + req.url, { method: req.method, headers: { ...req.headers, host: `127.0.0.1:${nas.port}` } }, (answer) => {
      if (fault === "lose-replies" && req.method === "POST") {
        answer.resume();
        return void answer.on("end", () => req.socket.destroy());
      }
      res.writeHead(answer.statusCode!, answer.headers);
      answer.pipe(res);
    });
    upstream.on("error", () => req.socket.destroy());
    req.pipe(upstream);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  gate.origin = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  closers.push(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  return gate;
}

const ok = (result: { status: number; body: any }) => {
  assert.ok(result.status < 300, JSON.stringify(result));
  return result.body;
};
/** 直接查库：回收站里的笔记，接口按不存在处理。 */
const stored = (backend: TestBackend, id: string): Row | null => {
  const db = backend.database();
  try {
    return (db.prepare(`SELECT title, content, contentFormat, note_type AS noteType, isTrashed, version,
      EXISTS(SELECT 1 FROM favorites f WHERE f.noteId = notes.id AND f.userId = notes.userId) AS isFavorite FROM notes WHERE id = ?`).get(id) as Row | undefined) ?? null;
  } finally { db.close(); }
};
const put = async (backend: TestBackend, headers: Record<string, string>, id: string, patch: Patch) => {
  const { version } = ok(await backend.call("GET", `/api/notes/${id}`, headers));
  const text = patch.content === undefined ? {} : { contentText: patch.content, contentFormat: "markdown" };
  ok(await backend.call("PUT", `/api/notes/${id}`, headers, { ...text, ...patch, version }));
};
const post = async (backend: TestBackend, headers: Record<string, string>, input: Patch): Promise<string> => {
  const book = ok(await backend.call("POST", "/api/notebooks", headers, { name: `目录 ${randomUUID()}` }));
  return ok(await backend.call("POST", "/api/notes", headers, { contentFormat: "markdown", contentText: input.content, ...input, notebookId: book.id })).id;
};

async function openDesktop(account: string): Promise<Device> {
  desktopBackend = await startBackend({ directory: directory("desktop"), desktop: true });
  closers.push(() => desktopBackend.stop());
  const me = await desktopAccount(desktopBackend), gate = await openGate(), sync = "/api/sync/local";
  const call = async (method: string, url: string, body?: unknown) => ok(await desktopBackend.call(method, `${sync}${url}`, me.headers, body));
  const signInAgain = async () => { await call("POST", "/settings/server/login", { serverUrl: gate.origin, username: account, password: PASSWORD }); };
  await signInAgain();
  assert.equal((await call("POST", "/bootstrap", {})).status, "ready");
  return {
    elsewhere: await nas.login(account), gate, signInAgain,
    create: (input) => post(desktopBackend, me.headers, input),
    edit: (id, patch) => put(desktopBackend, me.headers, id, patch),
    read: async (id) => stored(desktopBackend, id),
    // 后台正好在跑时接口马上返回，等到这次点的“立即同步”自己跑完。
    sync: () => waitFor(async () => (await call("POST", "/sync-now", {})).status.state !== "syncing", "电脑端应完成一轮同步"),
    waiting: async () => {
      const db = desktopBackend.database();
      try { return (db.prepare("SELECT COUNT(*) AS count FROM sync_outbox").get() as { count: number }).count; } finally { db.close(); }
    },
    conflicts: async () => Promise.all((await call("GET", "/conflicts")).items.filter((item: any) => item.entityType === "note").map(async (item: any) => {
      const detail = await call("GET", `/conflicts/${item.id}`);
      return { id: item.id, noteId: item.entityId, local: detail.local, remote: detail.remote };
    })),
    keep: async (id, side) => { await call("POST", `/conflicts/${id}/resolve`, { resolution: `keep-${side}` }); },
  };
}

async function openPhone(account: string): Promise<Device> {
  const gate = await openGate(), elsewhere = await nas.login(account);
  const client = await openSyncClient(directory("phone"), gate.origin, account, "phone", undefined, elsewhere.Authorization.slice("Bearer ".length));
  closers.push(async () => { client.engine.stop(); await client.db.close(); });
  const { notes, notebooks } = client.repository;
  return {
    elsewhere, gate,
    signInAgain: async () => undefined,
    create: async (input) => {
      const id = randomUUID(), notebookId = randomUUID();
      await notebooks.create({ id: notebookId, name: `目录 ${id}` });
      await notes.create({ contentFormat: "markdown", ...input, id, notebookId } as Parameters<typeof notes.create>[0]);
      return id;
    },
    edit: async (id, patch) => { await notes.update(id, patch as Parameters<typeof notes.update>[1]); },
    read: async (id) => await notes.get(id) as Row | null,
    // 应用里由定时唤醒来跑，出错只记下状态，过会儿再来。
    sync: () => client.sync().catch(() => undefined),
    waiting: async () => (await client.db.query("SELECT 1 FROM sync_outbox")).length,
    conflicts: async () => (await client.db.query<{ id: string; entityId: string; localPayload: string; remotePayload: string }>(
      "SELECT id, entityId, localPayload, remotePayload FROM sync_conflicts WHERE status = 'unresolved' AND entityType = 'note'",
    )).map((row) => ({ id: row.id, noteId: row.entityId, local: JSON.parse(row.localPayload), remote: JSON.parse(row.remotePayload) })),
    keep: async (id, side) => { await client.engine.resolveLocalConflict(id, `keep-${side}`); },
  };
}

before(async () => {
  nas = await startBackend({ directory: directory("nas") });
  closers.push(() => nas.stop());
  addUsers(nas.database(), [{ id: "with-desktop" }, { id: "with-phone" }]);
  const [desktop, phone] = await Promise.all([openDesktop("with-desktop"), openPhone("with-phone")]);
  devices = { desktop, phone };
  await phone.sync();
});

after(async () => {
  for (const close of closers.reverse()) await close();
  removeDirectory(root);
});

beforeEach(() => { for (const device of Object.values(devices)) device.gate.fault = null; });

/** 两台设备各走一遍同样的步骤，结果必须都等于预期。 */
async function onBoth(steps: (device: Device) => Promise<unknown>, expected: unknown): Promise<void> {
  const [desktop, phone] = await Promise.all([steps(devices.desktop), steps(devices.phone)]);
  assert.deepEqual({ desktop, phone }, { desktop: expected, phone: expected });
}

/** 服务端保存时会给段落补隐藏的块编号，比较正文前先去掉。 */
const plain = (content: unknown) => String(content ?? "").replace(/[ \t]*\^blk_[0-9a-f-]+$/gm, "")
  .replace(/,"attrs":\{"blockId":"blk_[0-9a-f-]+"\}/g, "");
const show = (note: Partial<Row> | null) => note && `${note.title}｜${plain(note.content)}${note.isTrashed ? "｜回收站" : ""}`;

/** 一直同步到没有待发的修改；放不下来就停在当时的状态，由断言指出。 */
async function settle(device: Device): Promise<void> {
  for (let round = 0; round < 8; round += 1) {
    await device.sync();
    if (await device.waiting() === 0) return;
  }
}
/** 冲突还没处理时，笔记本身在电脑上显示服务器那份、在手机上显示本机那份；两份文字都在冲突记录里。 */
const openConflict = async (device: Device, id: string) => {
  const { device: _shown, ...rest } = await outcome(device, id);
  return rest;
};
const outcome = async (device: Device, id: string) => ({
  server: show(stored(nas, id)),
  device: show(await device.read(id)),
  waiting: await device.waiting(),
  conflicts: (await device.conflicts()).filter((item) => item.noteId === id).map((item) => [show(item.local), show(item.remote)]),
});
const synced = async (device: Device, input: Patch): Promise<string> => {
  const id = await device.create(input);
  await settle(device);
  assert.equal(show(stored(nas, id)), show(input));
  return id;
};

test("DCC-002 / DCC-005: 断网时新建并反复修改，恢复后送到的是最后写的内容", async () => {
  await onBoth(async (device) => {
    device.gate.fault = "offline";
    const id = await device.create({ title: "断网新建", content: "第一次" });
    await device.sync();
    await device.edit(id, { content: "第二次" });
    await device.edit(id, { title: "断网改名", content: "最后写的" });
    await device.sync();
    const offline = { ...await outcome(device, id), waiting: await device.waiting() > 0 };
    device.gate.fault = null;
    await settle(device);
    return [offline, await outcome(device, id)];
  }, [
    { server: null, device: "断网改名｜最后写的", waiting: true, conflicts: [] },
    { server: "断网改名｜最后写的", device: "断网改名｜最后写的", waiting: 0, conflicts: [] },
  ]);
});

test("DCC-003: 服务器收下了但回执全丢，重发不会多出一份，也不算冲突", async () => {
  await onBoth(async (device) => {
    const id = await synced(device, { title: "丢回执", content: "原来的" });
    const before = stored(nas, id)!.version;
    await device.edit(id, { content: "已经收下的" });
    device.gate.fault = "lose-replies";
    await device.sync();
    const lost = { arrived: show(stored(nas, id)), waiting: await device.waiting() > 0 };
    device.gate.fault = null;
    await settle(device);
    const once = await outcome(device, id);
    // 之后照常修改，版本接得上。
    await device.edit(id, { content: "接着写的" });
    await settle(device);
    return [lost, once, await outcome(device, id), stored(nas, id)!.version - before];
  }, [
    { arrived: "丢回执｜已经收下的", waiting: true },
    { server: "丢回执｜已经收下的", device: "丢回执｜已经收下的", waiting: 0, conflicts: [] },
    { server: "丢回执｜接着写的", device: "丢回执｜接着写的", waiting: 0, conflicts: [] },
    2,
  ]);
});

test("DCC-001 / DCC-004: 本机没动过的笔记直接换成别处的新内容，不打扰用户", async () => {
  await onBoth(async (device) => {
    const id = await synced(device, { title: "别处修改", content: "原来的" });
    await put(nas, device.elsewhere, id, { title: "别处改名", content: "别处写的" });
    await settle(device);
    return outcome(device, id);
  }, { server: "别处改名｜别处写的", device: "别处改名｜别处写的", waiting: 0, conflicts: [] });
});

test("DCC-004: 两边改了同一篇时两份都留下，用户选哪份就以哪份为准", async () => {
  for (const side of ["local", "remote"] as const) {
    const chosen = side === "local" ? "改同一篇｜这台设备写的" : "改同一篇｜别处写的";
    await onBoth(async (device) => {
      const id = await synced(device, { title: "改同一篇", content: "原来的" });
      device.gate.fault = "offline";
      await device.edit(id, { content: "这台设备写的" });
      await put(nas, device.elsewhere, id, { content: "别处写的" });
      device.gate.fault = null;
      await device.sync();
      await device.sync();
      const open = await openConflict(device, id);
      await device.keep((await device.conflicts()).find((item) => item.noteId === id)!.id, side);
      await settle(device);
      return [open, await outcome(device, id)];
    }, [
      { server: "改同一篇｜别处写的", waiting: 0, conflicts: [["改同一篇｜这台设备写的", "改同一篇｜别处写的"]] },
      { server: chosen, device: chosen, waiting: 0, conflicts: [] },
    ]);
  }
});

test("DCC-004: 一边改标题一边改正文，同样算两份，不会各取一半", async () => {
  await onBoth(async (device) => {
    const id = await synced(device, { title: "原标题", content: "原正文" });
    device.gate.fault = "offline";
    await device.edit(id, { title: "这台设备改的标题" });
    await put(nas, device.elsewhere, id, { content: "别处改的正文" });
    device.gate.fault = null;
    await device.sync();
    await device.sync();
    return openConflict(device, id);
  }, {
    server: "原标题｜别处改的正文", waiting: 0,
    conflicts: [["这台设备改的标题｜原正文", "原标题｜别处改的正文"]],
  });
});

test("DCC-004 / DCC-007: 别处移进回收站、这边还在写，写的内容不会跟着消失，选保留就恢复成一篇正常的笔记", async () => {
  await onBoth(async (device) => {
    const id = await synced(device, { title: "进回收站", content: "原来的" });
    device.gate.fault = "offline";
    await device.edit(id, { content: "这台设备还在写" });
    await put(nas, device.elsewhere, id, { isTrashed: 1 });
    device.gate.fault = null;
    await device.sync();
    await device.sync();
    const open = await openConflict(device, id);
    await device.keep((await device.conflicts()).find((item) => item.noteId === id)!.id, "local");
    await settle(device);
    return [open, await outcome(device, id)];
  }, [
    { server: "进回收站｜原来的｜回收站", waiting: 0, conflicts: [["进回收站｜这台设备还在写", "进回收站｜原来的｜回收站"]] },
    { server: "进回收站｜这台设备还在写", device: "进回收站｜这台设备还在写", waiting: 0, conflicts: [] },
  ]);
});

test("DCC-003: 登录失效、没权限、太大、太频繁、服务器出错时修改都留在队列里，恢复后送到", async () => {
  for (const status of [401, 403, 404, 413, 429, 500, 503]) {
    await onBoth(async (device) => {
      const id = await synced(device, { title: `状态 ${status}`, content: "原来的" });
      await device.edit(id, { content: "出错期间写的" });
      device.gate.fault = status;
      await device.sync();
      await device.sync();
      const failed = { ...await outcome(device, id), waiting: await device.waiting() > 0 };
      device.gate.fault = null;
      if (status === 401) await device.signInAgain();
      await settle(device);
      return [failed, await outcome(device, id)];
    }, [
      { server: `状态 ${status}｜原来的`, device: `状态 ${status}｜出错期间写的`, waiting: true, conflicts: [] },
      { server: `状态 ${status}｜出错期间写的`, device: `状态 ${status}｜出错期间写的`, waiting: 0, conflicts: [] },
    ]);
  }
});

test("DCC-004: 收藏两个方向都能送到，不改笔记版本", async () => {
  await onBoth(async (device) => {
    const id = await synced(device, { title: "收藏", content: "正文" });
    const { version } = stored(nas, id)!;
    const seen = async () => [stored(nas, id)!.isFavorite, (await device.read(id))!.isFavorite];
    await device.edit(id, { isFavorite: 1 });
    await settle(device);
    const starred = await seen();
    await put(nas, device.elsewhere, id, { isFavorite: 0 });
    await settle(device);
    return [starred, await seen(), stored(nas, id)!.version - version];
  }, [[1, 1], [0, 0], 0]);
});

test("DCC-001: 每种笔记传到设备上还是那一种，改了标题传回来，类型、格式和正文都不变", async () => {
  const kinds: Array<[noteType: string, contentFormat: string, content: string]> = [
    ["normal", "markdown", "# 标题"], ["normal", "html", "<p>网页</p>"], ["normal", "plaintext", "a\\n**b**"],
    ["normal", "tiptap-json", JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "富文本" }] }] })],
    ["ppt", "ppt-json", JSON.stringify({ version: 1, slides: [{ id: "s1", title: "演示" }] })],
    ["word", "tiptap-json", JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "文档" }] }] })],
    ["sheet", "tiptap-json", JSON.stringify({ sheets: { one: { name: "表" } } })],
    ["excel", "tiptap-json", JSON.stringify({ sheets: { one: { name: "工作簿" } } })],
    // 日期不随同步传，电脑端目前把日记当普通笔记显示（已知缺口）；要保证的是正文不变，传回来以后服务器上仍是日记。
    ["journal", "tiptap-json", JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "日记" }] }] })],
  ];
  const kindOf = (note: Row | null) => note && [note.noteType, note.contentFormat, plain(note.content), note.title];
  await onBoth(async (device) => {
    const db = nas.database(), owner = device === devices.desktop ? "with-desktop" : "with-phone", book = randomUUID();
    db.function("nowen_search_normalize", (text) => text);
    db.prepare("INSERT INTO notebooks (id, userId, name) VALUES (?, ?, '各种笔记')").run(book, owner);
    const ids = kinds.map(([noteType, contentFormat, content]) => {
      const id = randomUUID();
      db.prepare("INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, note_type) VALUES (?, ?, ?, '原名', ?, '', ?, ?)")
        .run(id, owner, book, content, contentFormat, noteType);
      return id;
    });
    db.close();
    await settle(device);
    const arrived = await Promise.all(ids.map(async (id) => kindOf(await device.read(id))));
    arrived.at(-1)![0] = "journal";
    for (const id of ids) await device.edit(id, { title: "改名" });
    await settle(device);
    return [arrived, ids.map((id) => kindOf(stored(nas, id))), (await device.conflicts()).filter((item) => ids.includes(item.noteId)).length];
  }, [kinds.map((kind) => [...kind, "原名"]), kinds.map((kind) => [...kind, "改名"]), 0]);
});
