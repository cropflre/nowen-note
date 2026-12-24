import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import type { Context } from "hono";

import { databaseStamp } from "./databaseStamp.js";
import { noteListBucket } from "./noteListBuckets.js";

/**
 * 目录树只回有变化的部分。
 *
 * 万篇笔记的目录树有十几 MB，而启动、同步完成、新建和改名都会重读一次。服务端按返回顺序把节点切成小段，
 * 切点由节点编号决定，中间插入或删除只影响所在的那一段；并记住每份结果各段的摘要。客户端带着上次的凭据来时：
 *  - 期间没有任何写入：不读数据，直接回 `{ unchanged, stamp }`；
 *  - 有写入：照常读取和检查权限，再和那份结果比对，回 `{ stamp, keep, nodes }`。keep 的每一项 [from, to, added]
 *    表示照旧用手里的第 from 到 to 个，后面接上 nodes 里接下来的 added 个。
 * 摘要只留在内存里，找不到时（重启、隔得太久、换了账号或空间）返回完整目录树。
 */
interface Segments {
  context: string;
  digests: string[];
  /** 每段最后一个节点之后的位置。 */
  ends: number[];
}

const remembered = new Map<string, Segments>();
const MAX_REMEMBERED = 50;

function segmentsOf(nodes: ReadonlyArray<{ id: string }>, context: string): { segments: Segments; json: string[] } {
  const segments: Segments = { context, digests: [], ends: [] };
  const json: string[] = [];
  let start = 0;
  nodes.forEach((_, index) => {
    const end = index + 1;
    if (end < nodes.length && noteListBucket(nodes[end].id) !== 0) return;
    const rows = JSON.stringify(nodes.slice(start, end)).slice(1, -1);
    json.push(rows);
    segments.digests.push(createHash("sha256").update(rows).digest("base64url").slice(0, 16));
    segments.ends.push(end);
    start = end;
  });
  return { segments, json };
}

function difference(before: Segments, now: Segments, json: string[]): { keep: number[][]; changed: string[] } {
  const known = new Map(before.digests.map((digest, index) => [digest, index]));
  const keep: number[][] = [];
  const changed: string[] = [];
  let current = [0, 0, 0];
  now.digests.forEach((digest, index) => {
    const at = known.get(digest);
    if (at === undefined) {
      changed.push(json[index]);
      current[2] += now.ends[index] - (now.ends[index - 1] ?? 0);
      return;
    }
    const from = before.ends[at - 1] ?? 0;
    if (current[2] || current[1] !== from) {
      keep.push(current);
      current = [from, from, 0];
    }
    current[1] = before.ends[at];
  });
  keep.push(current);
  return { keep, changed };
}

export function respondWithTree<Node extends { id: string }>(
  c: Context,
  db: Database.Database,
  context: unknown[],
  read: () => Node[],
  rest: (nodes: Node[]) => Record<string, unknown> = () => ({}),
): Response {
  c.header("Cache-Control", "private, no-store");
  // 目录解锁会自己过期，和数据库内容无关；API Token 的结果还要在外层按授权过滤。这两种请求每次都完整返回。
  const complete = Boolean(c.req.header("X-Folder-Unlock-Tokens")) || Boolean(c.req.header("X-Api-Token-Id"));
  const stamp = complete ? null : databaseStamp(db, "tree", ...context);
  const known = c.req.query("known") ?? "";
  if (stamp && known === stamp) return c.json({ unchanged: true, stamp });

  const nodes = read();
  if (!stamp) return c.json({ nodes, ...rest(nodes) });

  const key = JSON.stringify(context);
  const before = remembered.get(known);
  const { segments, json } = segmentsOf(nodes, key);
  remembered.delete(stamp);
  remembered.set(stamp, segments);
  if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value!);

  const fields = JSON.stringify({ stamp, ...rest(nodes) }).slice(1);
  c.header("Content-Type", "application/json; charset=UTF-8");
  if (before?.context !== key) return c.body(`{"nodes":[${json.join(",")}],${fields}`);
  const { keep, changed } = difference(before, segments, json);
  if (!changed.length && keep.length === 1 && keep[0][1] === (before.ends.at(-1) ?? 0)) return c.json({ unchanged: true, stamp });
  return c.body(`{"keep":${JSON.stringify(keep)},"nodes":[${changed.join(",")}],${fields}`);
}
