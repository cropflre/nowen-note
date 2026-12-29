/**
 * 大库 + 弱网（Tailscale、NAS 远程访问中继等外网链路）下 Sync V2 全量快照的韧性：
 * - 知识树基线 / 附件目录绑定的全量快照拉不完时，本机修改仍要先推上去，不能一直积压在电脑上；
 * - 绑定快照某一页的响应在路上丢了，客户端原样重拉这一页即可，不必从第一页重来；
 * - 页数安全上限按页大小折算，缩页到 1 条也能拉完上万个实体；游标不前进时立即报错。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { Hono } from "hono";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-sync-snapshot-resilience-"));
process.env.DB_PATH = path.join(temp, "server.db");
process.env.ELECTRON_USER_DATA = temp;
process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

/** 每个用例各用一个服务器账号：一个用例推上去的笔记不会变成另一个用例知识树基线里的"远端多出的节点"。 */
const USERS = [
  "tree-blocked", "asset-blocked", "replan-blocked", "route-repeat", "page-drop", "old-server-repeat",
  "large-knowledge-tree-baseline", "large-asset-snapshot-rebuild",
  "stuck-knowledge-tree-baseline", "stuck-asset-snapshot-rebuild",
] as const;
type User = (typeof USERS)[number];
const notebookOf = (user: string) => `nb-${user}`;
const openDbs: Database.Database[] = [];

test.after(async () => {
  for (const db of openDbs) db.close();
  (await import("../src/db/schema")).closeDb();
  fs.rmSync(temp, { recursive: true, force: true });
});

const noScheduler = { setTimeout: () => 0, clearTimeout: () => {} };
const droppedConnection = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json" },
});

interface ServerFixture {
  app: Hono;
  server: Database.Database;
  pristine: string;
  pristineSequence: Map<string, number>;
}

let fixture: Promise<ServerFixture> | null = null;

function serverFixture(): Promise<ServerFixture> {
  fixture ??= (async () => {
    const { getDb } = await import("../src/db/schema");
    const { default: routes } = await import("../src/routes/sync-v2");
    const server = getDb();
    const insert = server.prepare(`
      INSERT INTO notes(id,userId,notebookId,title,content,contentText,version)
      VALUES (?,?,?,?,?,?,1)
    `);
    for (const user of USERS) {
      server.prepare("INSERT INTO users(id,username,passwordHash) VALUES (?,?,'x')").run(user, user);
      server.prepare("INSERT INTO notebooks(id,userId,name) VALUES (?,?,'弱网')").run(notebookOf(user), user);
      // 足够多的实体，让 limit=50 的快照至少分成三页。
      for (let i = 0; i < 120; i++) {
        insert.run(`${user}-srv-${String(i).padStart(3, "0")}`, user, notebookOf(user), `服务器笔记${i}`, "正文", "正文");
      }
    }
    const pristine = path.join(temp, "pristine-desktop.db");
    await server.backup(pristine);
    const pristineSequence = new Map<string, number>();
    for (const user of USERS) {
      const { seq } = server.prepare("SELECT COALESCE(MAX(sequence),0) AS seq FROM sync_changes_v2 WHERE userId = ?")
        .get(user) as { seq: number };
      pristineSequence.set(user, seq);
    }

    const app = new Hono();
    app.use("*", async (c, next) => {
      const token = (c.req.header("Authorization") || "").replace(/^Bearer /, "");
      if ((USERS as readonly string[]).includes(token)) c.req.raw.headers.set("X-User-Id", token);
      await next();
    });
    app.route("/api/sync/v2", routes);
    return { app, server, pristine, pristineSequence };
  })();
  return fixture;
}

/** 一台电脑：库是服务器数据的副本（相当于早已完成首次下载），知识树与附件目录协议尚未绑定。 */
async function openDesktop(name: User, options: { bootstrapped?: boolean } = {}) {
  const user = name;
  const { pristine, pristineSequence } = await serverFixture();
  const { createProfile, switchActiveProfile, advanceSyncState } = await import("../src/sync/profile");
  const { ensureDevice } = await import("../src/sync/device");
  const file = path.join(temp, `${name}.db`);
  fs.copyFileSync(pristine, file);
  const local = new Database(file);
  openDbs.push(local);
  local.pragma("foreign_keys=ON");
  (await import("../src/lib/searchIndex")).ensureNormalizedSearchFts(local);
  local.prepare("INSERT OR REPLACE INTO sync_device_identity (singletonKey, deviceId) VALUES (1, ?)").run(`device-${name}`);

  const profile = createProfile(local, { name, serverUrl: `http://${name}.test` });
  switchActiveProfile(local, profile.id);
  local.prepare("UPDATE sync_profiles SET remoteUserId=?, localUserId=?, bootstrapStatus='ready' WHERE id=?")
    .run(user, user, profile.id);
  const device = ensureDevice(local, { profileId: profile.id });
  assert.equal(device.id, `device-${name}`);
  if (options.bootstrapped !== false) {
    // 游标停在副本制作时的服务端序号，个人空间不需要重新规划。
    advanceSyncState(local, profile.id, pristineSequence.get(user) ?? 0, "personal");
  }
  return { local, profile, device, user };
}

type Intercept = (url: string, init: any, forward: () => Promise<Response>) => Promise<Response>;

async function remoteClient(user: User, intercept?: Intercept) {
  const { app } = await serverFixture();
  const { SyncRemoteClient } = await import("../src/sync/remote");
  return new SyncRemoteClient({ serverUrl: "http://resilience.test", token: user }, {
    snapshotRetryDelaysMs: [0, 0],
    fetchImpl: async (url: string, init: any) => {
      const forward = () => app.request(url, init) as Promise<Response>;
      return (intercept ? intercept(url, init, forward) : forward()) as any;
    },
  } as any);
}

async function enqueueLocalNote(
  local: Database.Database,
  profileId: string,
  deviceId: string,
  user: string,
  id: string,
): Promise<void> {
  const { enqueueMutation } = await import("../src/sync/outbox");
  enqueueMutation(local, {
    entityType: "note",
    entityId: id,
    operation: "upsert",
    deviceId,
    profileId,
    payload: {
      id,
      notebookId: notebookOf(user),
      title: `本机修改 ${id}`,
      content: "只在电脑上写的正文",
      contentText: "只在电脑上写的正文",
      contentFormat: "markdown",
    },
  });
}

/** The weak-network tests target a real edit of an already synchronized note.
 * A brand-new note is deliberately sent before baseline negotiation, since
 * otherwise its missing remote tree node would look like a structure conflict.
 * Use the actual local write trigger, not a synthetic create with NULL version.
 */
function editLocalSyncedNote(local: Database.Database, profileId: string, user: User): string {
  const id = `${user}-srv-000`;
  assert.equal(local.prepare("UPDATE notes SET title=?, version=version+1 WHERE id=? AND userId=? AND version=1")
    .run(`本机修改 ${id}`, id, user).changes, 1);
  assert.deepEqual(local.prepare("SELECT baseVersion FROM sync_outbox WHERE profileId=? AND entityType='note' AND entityId=?")
    .all(profileId, id), [{ baseVersion: 1 }], "已有笔记修改必须以真实版本入队，不能被当成新建");
  return id;
}

function entityTypesOf(url: string): string {
  return new URL(url).searchParams.get("entityTypes") || "";
}

function serverBinding(server: Database.Database, deviceId: string, user: string): string | null {
  const row = server.prepare(`
    SELECT entitySet FROM sync_v2_clients WHERE deviceId = ? AND userId = ? AND scopeKey = 'personal'
  `).get(deviceId, user) as { entitySet: string | null } | undefined;
  return row?.entitySet ?? null;
}

test("DCC-003: 知识树基线的全量快照拉不完时，本机修改仍先推送到服务器，只按服务端确认出队", async () => {
  const { server } = await serverFixture();
  const { SyncEngine } = await import("../src/sync/engine");
  const { countPendingMutations } = await import("../src/sync/outbox");
  const { local, profile, device, user } = await openDesktop("tree-blocked");
  const noteId = editLocalSyncedNote(local, profile.id, user);

  let snapshotRequests = 0;
  const client = await remoteClient(user, async (url, _init, forward) => {
    if (url.includes("/snapshot?") && entityTypesOf(url).includes("knowledge_tree_node")) {
      assert.equal(entityTypesOf(url).includes("attachment_organization"), false);
      snapshotRequests += 1;
      throw droppedConnection();
    }
    return forward();
  });
  const engine = new SyncEngine({
    db: local, profileId: profile.id, deviceId: device.id, userId: user,
    client, intervalMs: 0, scheduler: noScheduler,
  });
  const status = await engine.syncOnce();
  engine.stop();

  assert.ok(snapshotRequests > 0, "这台电脑应当在做知识树基线的全量快照");
  assert.equal(status.lastError, "NETWORK_UNAVAILABLE", "快照仍没拉完，状态要如实报告网络中断");
  const pushed = server.prepare("SELECT title FROM notes WHERE id = ?").get(noteId) as { title: string } | undefined;
  assert.equal(pushed?.title, `本机修改 ${noteId}`, "本机修改不能因为下载拉不完而一直积压在电脑上");
  assert.equal(countPendingMutations(local, profile.id), 0, "服务端确认后才出队");
});

test("DCC-003: 附件目录绑定的全量快照拉不完时，先推送笔记，附件目录修改留在队列等绑定完成", async () => {
  const { server } = await serverFixture();
  const { SyncEngine } = await import("../src/sync/engine");
  const { enqueueMutation } = await import("../src/sync/outbox");
  const { isKnowledgeTreeSyncReady } = await import("../src/sync/knowledgeTreeReadiness");
  const { SYNC_V2_NEGOTIATED_ENTITY_TYPES } = await import("../src/sync/types");
  const { local, profile, device, user } = await openDesktop("asset-blocked");
  const noteId = editLocalSyncedNote(local, profile.id, user);
  enqueueMutation(local, {
    entityType: "attachment_organization" as any,
    entityId: "asset-blocked-folder",
    operation: "upsert",
    deviceId: device.id,
    profileId: profile.id,
    payload: { id: "asset-blocked-folder", kind: "folder", name: "电脑上新建的附件目录" },
  });

  let assetSnapshotRequests = 0;
  let treeSnapshotRequests = 0;
  const client = await remoteClient(user, async (url, _init, forward) => {
    if (url.includes("/snapshot?")) {
      if (entityTypesOf(url).includes("attachment_organization")) {
        assert.ok(isKnowledgeTreeSyncReady(local, profile.id), "必须先完成知识树基线才能请求附件绑定");
        assetSnapshotRequests += 1;
        throw droppedConnection();
      }
      if (entityTypesOf(url).includes("knowledge_tree_node")) treeSnapshotRequests += 1;
    }
    return forward();
  });
  const engine = new SyncEngine({
    db: local, profileId: profile.id, deviceId: device.id, userId: user,
    client, intervalMs: 0, scheduler: noScheduler,
  });
  const status = await engine.syncOnce();
  engine.stop();

  assert.ok(treeSnapshotRequests > 0, "应先真实协商知识树协议");
  assert.equal(isKnowledgeTreeSyncReady(local, profile.id), true, "知识树基线这一步应当已完成");
  assert.ok(assetSnapshotRequests > 0, "应当卡在附件目录绑定的全量快照");
  assert.equal(status.lastError, "NETWORK_UNAVAILABLE");
  const pushed = server.prepare("SELECT title FROM notes WHERE id = ?").get(noteId) as { title: string } | undefined;
  assert.equal(pushed?.title, `本机修改 ${noteId}`);
  const remaining = local.prepare("SELECT entityType, status, retryCount FROM sync_outbox WHERE profileId = ?")
    .all(profile.id) as Array<{ entityType: string; status: string; retryCount: number }>;
  assert.deepEqual(remaining, [{ entityType: "attachment_organization", status: "pending", retryCount: 0 }],
    "附件目录协议还没绑定，附件目录修改原样留在队列里，不能提前推送");
  assert.equal(serverBinding(server, device.id, user), SYNC_V2_NEGOTIATED_ENTITY_TYPES.join(","),
    "推送不改变服务端为这台设备记录的订阅绑定");
});

test("DCC-006: 个人空间需要重新规划（远端账号身份可能变了）时，快照拉不完也不提前推送本机修改", async () => {
  const { server } = await serverFixture();
  const { SyncEngine } = await import("../src/sync/engine");
  const { countPendingMutations } = await import("../src/sync/outbox");
  const { local, profile, device, user } = await openDesktop("replan-blocked", { bootstrapped: false });
  await enqueueLocalNote(local, profile.id, device.id, user, "replan-blocked-note");

  const client = await remoteClient(user, async (url, _init, forward) => {
    if (url.includes("/snapshot?")) throw droppedConnection();
    return forward();
  });
  const engine = new SyncEngine({
    db: local, profileId: profile.id, deviceId: device.id, userId: user,
    client, intervalMs: 0, scheduler: noScheduler,
  });
  const status = await engine.syncOnce();
  engine.stop();

  assert.equal(status.lastError, "NETWORK_UNAVAILABLE");
  assert.equal(server.prepare("SELECT 1 FROM notes WHERE id = ?").get("replan-blocked-note"), undefined,
    "重新规划完成之前不能把本机修改推给服务器");
  assert.equal(countPendingMutations(local, profile.id), 1);
});

test("DCC-005: 绑定快照会话允许原样重拉上一页（响应在路上丢失），但不能跳页或回退两页", async () => {
  const { app } = await serverFixture();
  const { SYNC_V2_NEGOTIATED_ENTITY_TYPES } = await import("../src/sync/types");
  const user: User = "route-repeat";
  const deviceId = "route-repeat-device";
  const entityTypes = SYNC_V2_NEGOTIATED_ENTITY_TYPES.join(",");
  const page = async (cursor: string | null, snapshotSequence: number) => {
    const params = new URLSearchParams({ scopeKey: "personal", limit: "50", entityTypes, deviceId });
    if (cursor) params.set("cursor", cursor);
    if (snapshotSequence) params.set("snapshotSequence", String(snapshotSequence));
    const response = await app.request(`/api/sync/v2/snapshot?${params}`, { headers: { Authorization: `Bearer ${user}` } });
    return { status: response.status, body: await response.json() as any };
  };

  const first = await page(null, 0);
  assert.equal(first.status, 200);
  const sequence = first.body.snapshotSequence as number;
  assert.ok(first.body.nextCursor, "快照应当不止一页");

  const second = await page(first.body.nextCursor, sequence);
  assert.equal(second.status, 200);
  // 第二页的响应"丢了"：同一游标再要一次，服务端原样再给。
  const repeated = await page(first.body.nextCursor, sequence);
  assert.equal(repeated.status, 200, "响应丢失后必须能重拉同一页");
  assert.deepEqual(
    repeated.body.items.map((item: { entityId: string }) => item.entityId),
    second.body.items.map((item: { entityId: string }) => item.entityId),
  );
  assert.equal(repeated.body.nextCursor, second.body.nextCursor);

  assert.equal((await page("note:zzzzzzzz", sequence)).status, 400, "不能跳过没拉过的页");
  assert.ok(second.body.nextCursor, "快照应当至少三页");
  const third = await page(second.body.nextCursor, sequence);
  assert.equal(third.status, 200);
  assert.equal((await page(first.body.nextCursor, sequence)).status, 400, "只允许重拉最近一页");

  let requested: string = second.body.nextCursor;
  let cursor: string | null = third.body.nextCursor;
  while (cursor) {
    const next = await page(cursor, sequence);
    assert.equal(next.status, 200);
    requested = cursor;
    cursor = next.body.nextCursor;
  }
  // 最后一页的响应同样可能丢：会话已完成也允许重拉最后一页。
  const lastAgain = await page(requested, sequence);
  assert.equal(lastAgain.status, 200);
  assert.equal(lastAgain.body.nextCursor, null);

  const ack = await app.request(`/api/sync/v2/ack?${new URLSearchParams({ scopeKey: "personal", entityTypes, deviceId })}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${user}`, "Content-Type": "application/json" },
    body: JSON.stringify({ scopeKey: "personal", deviceId, sequence }),
  });
  assert.equal(ack.status, 200, "完整走完快照后才能绑定");
});

test("DCC-005: 绑定快照中途丢了一页响应时，客户端原样重拉这一页，当轮完成绑定而不是从第一页重来", async () => {
  const { server } = await serverFixture();
  const { SyncEngine } = await import("../src/sync/engine");
  const { isKnowledgeTreeSyncReady } = await import("../src/sync/knowledgeTreeReadiness");
  const { SYNC_V2_ASSET_ENTITY_TYPES, SYNC_V2_NEGOTIATED_ENTITY_TYPES } = await import("../src/sync/types");
  const { local, profile, device, user } = await openDesktop("page-drop");

  let droppedPages = 0;
  const firstPages: string[] = [];
  const client = await remoteClient(user, async (url, _init, forward) => {
    if (!url.includes("/snapshot?")) return forward();
    const params = new URL(url).searchParams;
    if (!params.get("cursor")) firstPages.push(params.get("entityTypes") || "");
    if (params.get("cursor") && droppedPages === 0) {
      droppedPages += 1;
      await forward(); // 服务端已经发出这一页，响应在路上断了
      throw droppedConnection();
    }
    return forward();
  });
  const engine = new SyncEngine({
    db: local, profileId: profile.id, deviceId: device.id, userId: user,
    client, intervalMs: 0, scheduler: noScheduler,
  });
  const status = await engine.syncOnce();
  engine.stop();

  assert.equal(droppedPages, 1);
  assert.equal(status.lastError, null, JSON.stringify(status));
  assert.deepEqual(firstPages, [SYNC_V2_NEGOTIATED_ENTITY_TYPES.join(","), SYNC_V2_ASSET_ENTITY_TYPES.join(",")],
    "每种订阅只从第一页拉一次，丢页后没有从头重来");
  assert.equal(isKnowledgeTreeSyncReady(local, profile.id), true);
  assert.equal(serverBinding(server, device.id, user), SYNC_V2_ASSET_ENTITY_TYPES.join(","));
  const ready = local.prepare("SELECT ready FROM asset_sync_bindings WHERE profileId = ?").get(profile.id) as { ready: number } | undefined;
  assert.equal(ready?.ready, 1);
});

test("旧版服务端拒绝重拉同一页时仍按网络中断处理，下一轮从头拉取，不把知识树协议判成不支持", async () => {
  const { SyncEngine } = await import("../src/sync/engine");
  const { isKnowledgeTreeSyncReady } = await import("../src/sync/knowledgeTreeReadiness");
  const { local, profile, device, user } = await openDesktop("old-server-repeat");

  let dropped = false;
  let rejected = false;
  const client = await remoteClient(user, async (url, _init, forward) => {
    if (!url.includes("/snapshot?") || !new URL(url).searchParams.get("cursor")) return forward();
    if (!dropped) {
      dropped = true;
      await forward();
      throw droppedConnection();
    }
    if (!rejected) {
      rejected = true; // 模拟 1.6.2 服务端：会话已推进到下一页，拒绝重拉
      return json({ error: "Snapshot 分页游标与实体订阅不匹配", code: "INVALID_PAYLOAD" }, 400);
    }
    return forward();
  });
  const engine = new SyncEngine({
    db: local, profileId: profile.id, deviceId: device.id, userId: user,
    client, intervalMs: 0, scheduler: noScheduler,
  });
  const first = await engine.syncOnce();
  assert.equal(rejected, true);
  assert.equal(first.lastError, "NETWORK_UNAVAILABLE", JSON.stringify(first));
  const second = await engine.syncOnce();
  engine.stop();
  assert.equal(second.lastError, null, JSON.stringify(second));
  assert.equal(isKnowledgeTreeSyncReady(local, profile.id), true, "知识树协议不能因为一次拒绝重拉就被判成不支持");
});

/** 不走真实路由的极简服务端：快照按 limit 分页，limit>1 时一律断流，用来把客户端逼到 limit=1。 */
function largeLibraryClient(
  SyncRemoteClient: typeof import("../src/sync/remote").SyncRemoteClient,
  pages: number,
  stats: { onePageRequests: number },
  cursorFor: (index: number, requested: string | null) => string | null,
) {
  let acked = false;
  return new SyncRemoteClient({ serverUrl: "http://large-library.test", token: "fixture" }, {
    snapshotRetryDelaysMs: [0, 0],
    fetchImpl: async (url: string) => {
      const params = new URL(url).searchParams;
      if (url.includes("/scopes")) {
        return json({ items: [{ scopeKey: "personal", workspaceId: null, accessFingerprint: "fp-large", assetOrganization: "personal-v1" }] }) as any;
      }
      if (url.includes("/plan?")) {
        return json({
          scopeKey: "personal", accessFingerprint: "fp-large", assetOrganization: "personal-v1",
          entityTypes: (params.get("entityTypes") || "").split(","),
          serverSequence: 1, minAvailableSequence: 0, resetRequired: !acked, notebookCount: 0, noteCount: 0, tagCount: 0,
        }) as any;
      }
      if (url.includes("/snapshot?")) {
        if (Number(params.get("limit") || "0") > 1) throw droppedConnection();
        stats.onePageRequests += 1;
        const requested = params.get("cursor");
        const index = requested ? Number(requested.split(":")[1]) : 0;
        return json({
          scopeKey: "personal", accessFingerprint: "fp-large", snapshotSequence: 1, hasMore: index + 1 < pages,
          nextCursor: index + 1 < pages ? cursorFor(index + 1, requested) : null, items: [],
        }) as any;
      }
      if (url.includes("/changes?")) {
        return json({ scopeKey: "personal", accessFingerprint: "fp-large", serverSequence: 1, nextSequence: 1, hasMore: false, resetRequired: false, items: [] }) as any;
      }
      if (url.includes("/ack?")) {
        acked = true;
        return json({ lastSequence: 1, accessFingerprint: "fp-large" }) as any;
      }
      return json({ error: "not found" }, 404) as any;
    },
  } as any);
}

test("快照缩页到 1 条后，超过 1 万个实体的大库也能拉完，不会撞页数安全上限", async () => {
  const { SyncEngine } = await import("../src/sync/engine");
  const { SyncRemoteClient } = await import("../src/sync/remote");
  const { markKnowledgeTreeSyncReady } = await import("../src/sync/knowledgeTreeReadiness");
  const PAGES = 10_050;

  for (const path of ["knowledge-tree-baseline", "asset-snapshot-rebuild"] as const) {
    const { local, profile, device, user } = await openDesktop(`large-${path}`);
    if (path === "asset-snapshot-rebuild") markKnowledgeTreeSyncReady(local, profile.id);
    const stats = { onePageRequests: 0 };
    const client = largeLibraryClient(SyncRemoteClient, PAGES, stats, (index) => `note:${index}`);
    const engine = new SyncEngine({
      db: local, profileId: profile.id, deviceId: device.id, userId: user,
      client, intervalMs: 0, scheduler: noScheduler,
    });
    let status = await engine.syncOnce();
    for (let i = 0; i < 8 && status.lastError; i++) status = await engine.syncOnce();
    engine.stop();
    assert.equal(status.lastError, null, `${path}: ${JSON.stringify(status)}`);
    assert.ok(stats.onePageRequests >= PAGES, `${path}: 应当以每页 1 条拉完全部 ${PAGES} 页（实际 ${stats.onePageRequests}）`);
  }
});

test("快照游标不前进时立即报错，而不是空转到页数安全上限", async () => {
  const { SyncEngine } = await import("../src/sync/engine");
  const { SyncRemoteClient } = await import("../src/sync/remote");
  const { markKnowledgeTreeSyncReady } = await import("../src/sync/knowledgeTreeReadiness");

  for (const path of ["knowledge-tree-baseline", "asset-snapshot-rebuild"] as const) {
    const { local, profile, device, user } = await openDesktop(`stuck-${path}`);
    if (path === "asset-snapshot-rebuild") markKnowledgeTreeSyncReady(local, profile.id);
    const stats = { onePageRequests: 0 };
    // 第二页起服务端一直回同一个游标。
    const client = largeLibraryClient(SyncRemoteClient, 1_000_000, stats, (_index, requested) => requested ?? "note:1");
    const engine = new SyncEngine({
      db: local, profileId: profile.id, deviceId: device.id, userId: user,
      client, intervalMs: 0, scheduler: noScheduler,
    });
    let status = await engine.syncOnce();
    for (let i = 0; i < 8 && status.lastError === "NETWORK_UNAVAILABLE"; i++) status = await engine.syncOnce();
    engine.stop();
    assert.equal(status.lastError, "SERVER_ERROR", `${path}: ${JSON.stringify(status)}`);
    assert.ok(stats.onePageRequests < 10, `${path}: 游标不前进要立刻停下（实际请求 ${stats.onePageRequests} 页）`);
  }
});
