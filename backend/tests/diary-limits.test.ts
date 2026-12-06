import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { Hono } from "hono";
import { getDb } from "../src/db/schema";
import { initApiTokensTable } from "../src/lib/api-tokens";
import diaryRouter, { getDiaryLimits } from "../src/routes/diary";
import { enforceApiTokenAccess } from "../src/middleware/api-token-resource-scope";

initApiTokensTable(getDb());

const app = new Hono();
app.use("/api/*", async (c, next) => {
  const tokenMode = c.req.header("X-Test-Token-Mode");
  if (tokenMode) {
    c.req.raw.headers.set("X-Auth-Mode", "api-token");
    c.req.raw.headers.set("X-Api-Resource-Mode", tokenMode);
    c.req.raw.headers.set("X-Api-Token-Id", "test-pat-1");
    c.req.raw.headers.set("X-Api-Scopes", c.req.header("X-Test-Token-Scopes") ?? "");
    return enforceApiTokenAccess(c, next);
  }
  await next();
});
app.route("/api/diary", diaryRouter);

const USER_ID = "diary-limits-user";
const ORIG_MAX_IMAGES = process.env.NOWEN_DIARY_MAX_IMAGES;
const ORIG_MAX_VIDEOS = process.env.NOWEN_DIARY_MAX_VIDEOS;

function restoreEnv() {
  if (ORIG_MAX_IMAGES === undefined) delete process.env.NOWEN_DIARY_MAX_IMAGES;
  else process.env.NOWEN_DIARY_MAX_IMAGES = ORIG_MAX_IMAGES;
  if (ORIG_MAX_VIDEOS === undefined) delete process.env.NOWEN_DIARY_MAX_VIDEOS;
  else process.env.NOWEN_DIARY_MAX_VIDEOS = ORIG_MAX_VIDEOS;
}

function seedMedia(count: number, mimeType: "image/png" | "video/mp4" = "image/png"): string[] {
  const db = getDb();
  const stmt = db.prepare(
    `INSERT INTO diary_attachments (id, diaryId, userId, workspaceId, kind, mimeType, size, path)
     VALUES (?, NULL, ?, NULL, 'media', ?, 128, ?)`,
  );
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = crypto.randomUUID();
    stmt.run(id, USER_ID, mimeType, `test-${id}.${mimeType === "video/mp4" ? "mp4" : "png"}`);
    ids.push(id);
  }
  return ids;
}

async function req(
  method: string,
  path: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
) {
  const headers: Record<string, string> = {
    "X-User-Id": USER_ID,
    ...extraHeaders,
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await app.request(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}

beforeEach(() => {
  restoreEnv();
  const db = getDb();
  db.prepare("INSERT OR IGNORE INTO users (id, username, passwordHash, role) VALUES (?, ?, 'hash', 'user')").run(
    USER_ID,
    USER_ID,
  );
  db.prepare("DELETE FROM diary_attachments WHERE userId = ?").run(USER_ID);
  db.prepare("DELETE FROM diaries WHERE userId = ?").run(USER_ID);
});

afterEach(() => {
  restoreEnv();
});

test("默认上限为 18 图 / 1 视频，支持 18 图发布且第 19 张返回 400（文案含 18）", async () => {
  delete process.env.NOWEN_DIARY_MAX_IMAGES;
  delete process.env.NOWEN_DIARY_MAX_VIDEOS;

  const limitsRes = await req("GET", "/api/diary/limits");
  assert.equal(limitsRes.status, 200);
  assert.deepEqual(limitsRes.json, {
    maxImages: 18,
    maxVideos: 1,
    maxImageBytes: 10 * 1024 * 1024,
    maxVideoBytes: 100 * 1024 * 1024,
    allowMixedImageVideo: false,
  });

  // 18 张图可以发布成功
  const ids18 = seedMedia(18, "image/png");
  const okRes = await req("POST", "/api/diary", {
    contentText: "旅行连拍 18 图",
    images: ids18,
  });
  assert.equal(okRes.status, 201);
  assert.equal(okRes.json.images.length, 18);

  // 第 19 张图被 400 拒绝，错误文案包含实际数字 18
  const ids19 = seedMedia(19, "image/png");
  const failRes = await req("POST", "/api/diary", {
    contentText: "超过 18 图",
    images: ids19,
  });
  assert.equal(failRes.status, 400);
  assert.equal(failRes.json.code, "DIARY_MAX_IMAGES_EXCEEDED");
  assert.match(String(failRes.json.error), /18/);
});

test("配置 NOWEN_DIARY_MAX_IMAGES=9 行为与旧版一致，且边界值自动收敛在 1–30", async () => {
  process.env.NOWEN_DIARY_MAX_IMAGES = "9";
  const limitsRes = await req("GET", "/api/diary/limits");
  assert.equal(limitsRes.status, 200);
  assert.equal(limitsRes.json.maxImages, 9);

  const ids9 = seedMedia(9, "image/png");
  const ok9 = await req("POST", "/api/diary", { contentText: "九宫格", images: ids9 });
  assert.equal(ok9.status, 201);
  assert.equal(ok9.json.images.length, 9);

  const ids10 = seedMedia(10, "image/png");
  const fail10 = await req("POST", "/api/diary", { contentText: "十张图", images: ids10 });
  assert.equal(fail10.status, 400);
  assert.equal(fail10.json.code, "DIARY_MAX_IMAGES_EXCEEDED");
  assert.match(String(fail10.json.error), /9/);

  // 边界与非法值回退检查
  process.env.NOWEN_DIARY_MAX_IMAGES = "0";
  assert.equal(getDiaryLimits().maxImages, 1);
  process.env.NOWEN_DIARY_MAX_IMAGES = "99";
  assert.equal(getDiaryLimits().maxImages, 30);
  process.env.NOWEN_DIARY_MAX_IMAGES = "not-a-number";
  assert.equal(getDiaryLimits().maxImages, 18);
});

test("图片与视频严格互斥：发布与编辑接口均返回明确 400 DIARY_MEDIA_MIXED", async () => {
  const [imgId] = seedMedia(1, "image/png");
  const [vidId] = seedMedia(1, "video/mp4");

  // 1) 通过 media 字段混排
  const mixMedia = await req("POST", "/api/diary", {
    contentText: "图文混发",
    media: [
      { id: imgId, type: "image" },
      { id: vidId, type: "video" },
    ],
  });
  assert.equal(mixMedia.status, 400);
  assert.equal(mixMedia.json.code, "DIARY_MEDIA_MIXED");
  assert.equal(mixMedia.json.error, "暂不支持图片和视频混发");

  // 2) 通过旧 images 字段偷偷夹带视频 ID，服务端按真实 MIME 检出后同样拒绝
  const mixImages = await req("POST", "/api/diary", {
    contentText: "伪装混发",
    images: [imgId, vidId],
  });
  assert.equal(mixImages.status, 400);
  assert.equal(mixImages.json.code, "DIARY_MEDIA_MIXED");

  // 3) 先发纯图说说，再 PUT 混加视频 -> 拒绝
  const created = await req("POST", "/api/diary", { contentText: "纯图", images: [imgId] });
  assert.equal(created.status, 201);
  const editMix = await req("PUT", `/api/diary/${created.json.id}`, {
    media: [
      { id: imgId, type: "image" },
      { id: vidId, type: "video" },
    ],
  });
  assert.equal(editMix.status, 400);
  assert.equal(editMix.json.code, "DIARY_MEDIA_MIXED");
});

test("受限 API Token（diary:publish）可查询 GET /api/diary/limits，未授权 Token 被 403 拒绝", async () => {
  const allowed = await req("GET", "/api/diary/limits", undefined, {
    "X-Test-Token-Mode": "restricted",
    "X-Test-Token-Scopes": "diary:publish",
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.json.maxImages, 18);

  const denied = await req("GET", "/api/diary/limits", undefined, {
    "X-Test-Token-Mode": "restricted",
    "X-Test-Token-Scopes": "notes:read",
  });
  assert.equal(denied.status, 403);
});
