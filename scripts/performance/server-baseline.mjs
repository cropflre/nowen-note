/**
 * 后端性能基线：对一份合成库，用生产构建测接口耗时、吞吐、事件循环延迟、CPU 和内存。
 *
 *   node scripts/performance/server-baseline.mjs --root <代码目录> --library <seed-library 的输出> --out result.json [--low-power]
 *
 * --low-power 在 macOS 上把后端限制到能效核心，堆上限 512 MB，近似低配 NAS。
 * 耗时包含 HTTP 和 JSON 解析。每次都在库的副本上测，原件不变。
 */
import fs from "node:fs";
import path from "node:path";
import { cloneLibrary, environment, options, signIn, startServer, stats } from "./lib.mjs";

const args = options({ root: process.cwd(), library: "", out: "", "low-power": false, scale: "1" });
const root = path.resolve(args.root), lowPower = args["low-power"], scale = Number(args.scale);
const library = JSON.parse(fs.readFileSync(path.join(args.library, "library.json"), "utf8"));
const data = cloneLibrary(path.resolve(args.library));
const server = await startServer({
  root, data, nodeArgs: lowPower ? ["--max-old-space-size=512"] : [],
  wrapper: lowPower && process.platform === "darwin" ? ["/usr/sbin/taskpolicy", "-b"] : [],
});
const result = { kind: "server", lowPower, environment: environment(root), library: { ...library.totals, databaseMB: Math.round(library.bytes / 2 ** 20) }, startupMs: server.startupMs, phases: {} };
try {
  let { call } = await signIn(server.url, library.account);
  let signedInAt = Date.now();
  // 旧版大库的单个阶段可能耗时数分钟。在单次请求计时前重新登录合成账号，
  // 不延长服务端的 15 分钟令牌期限，也不重试或过滤样本里的失败请求。
  const renewSession = async () => {
    if (Date.now() - signedInAt < 5 * 60_000) return;
    ({ call } = await signIn(server.url, library.account));
    signedInAt = Date.now();
  };
  await new Promise((resolve) => setTimeout(resolve, 1500)); // 等启动后台任务结束
  await server.probe(); // 清零，下一次读到的就是空闲状态
  await new Promise((resolve) => setTimeout(resolve, 2000));
  result.idle = await server.probe();

  /** 先预热再计时；request(i) 返回一次请求。慢接口到 6 秒为止，但至少取 12 次。 */
  const phase = async (name, samples, request, warmup = 5) => {
    const wanted = Math.max(5, Math.round(samples * scale)), deadline = () => performance.now() > begun + 6000 && times.length >= 12;
    await renewSession();
    for (let index = 0; index < warmup; index += 1) await request(index);
    await renewSession();
    await server.probe();
    const times = [], begun = performance.now(); let bytes = 0, failed = 0;
    for (let index = 0; index < wanted && !deadline(); index += 1) {
      await renewSession();
      const started = performance.now();
      try { bytes = Math.max(bytes, (await request(index + warmup)).bytes); } catch { failed += 1; }
      times.push(performance.now() - started);
    }
    const probe = await server.probe(), total = times.length;
    result.phases[name] = { ...stats(times), failed, maxBytes: bytes, cpuMsPerRequest: Number((probe.cpuMs / total).toFixed(1)), eventLoopDelayMs: probe.eventLoopDelayMs, rssMB: probe.rssMB };
    console.log(`${name.padEnd(18)} n=${String(total).padStart(3)} p50=${result.phases[name].p50} p95=${result.phases[name].p95} max=${result.phases[name].max} ms  loop max=${probe.eventLoopDelayMs.max}  rss=${probe.rssMB}MB${failed ? `  FAILED ${failed}` : ""}`);
  };
  const list = "/notes?sortBy=updatedAt&sortOrder=desc&pinnedFirst=1&listPageSize=150";
  const notes = library.sampleNotes, note = (index) => notes[index % notes.length];
  const words = ["同步", "附件 目录", "性能 基线", "release", "冲突 备份", "编辑器", "回归 样本", "数据库 迁移"];

  await phase("list-first", 100, () => call(list));
  const cursors = []; let traversal = 0, seen = new Set(), cursor = null;
  const walked = performance.now();
  do {
    await renewSession();
    const { data: page } = await call(cursor ? `${list}&pageAfter=${encodeURIComponent(cursor)}` : list);
    for (const item of page.items) seen.add(item.id);
    traversal += page.items.length; cursor = page.nextCursor; if (cursor) cursors.push(cursor);
  } while (cursor);
  result.traversal = { ms: Math.round(performance.now() - walked), rows: traversal, unique: seen.size, complete: seen.size === traversal && traversal === library.ownNotes };
  console.log(`traversal          ${result.traversal.ms} ms  rows=${traversal} complete=${result.traversal.complete}`);
  if (cursors.length) await phase("list-next", 60, (index) => call(`${list}&pageAfter=${encodeURIComponent(cursors[(index * 7) % cursors.length])}`));
  await phase("folder-notes", 60, () => call(`/notes?notebookId=${library.folder}&includeDescendants=0`));
  await phase("note", 150, (index) => call(`/notes/${note(index)}`));
  await phase("note-100k", 40, () => call(`/notes/${library.rich100k}`));
  await phase("search", 48, (index) => call(`/search?q=${encodeURIComponent(words[index % words.length])}`));
  await phase("tree", 12, () => call("/knowledge-tree/"), 2);
  await phase("notebooks", 20, () => call("/notebooks"));
  await phase("tags", 30, () => call("/tags"));
  await phase("tag-filter", 40, (index) => call(`/notes?tagIds=${library.tagSample?.[index % library.tagSample.length] ?? "none"}`));
  await phase("favorites", 20, () => call("/notes?isFavorite=1"));
  await phase("files", 40, () => call("/files?page=1&pageSize=50"));
  await phase("versions", 60, (index) => call(`/shares/note/${note(index * 10)}/versions?limit=20&offset=0`));

  const saved = new Map();
  const save = async (id, change) => {
    const current = saved.get(id) ?? (await call(`/notes/${id}`)).data;
    const next = change(current);
    const answer = await call(`/notes/${id}`, { method: "PUT", body: { ...next, version: current.version } });
    saved.set(id, { ...current, ...next, version: answer.data.version });
    return answer;
  };
  const append = (note) => note.contentFormat === "markdown"
    ? { title: note.title, content: `${note.content}\n追加`, contentText: `${note.contentText}\n追加`, contentFormat: note.contentFormat }
    : (() => { const document = JSON.parse(note.content); document.content.push({ type: "paragraph", content: [{ type: "text", text: "追加" }] }); return { title: note.title, content: JSON.stringify(document), contentText: `${note.contentText}\n追加`, contentFormat: note.contentFormat }; })();
  await phase("save-5k", 100, (index) => save(note(index % 20), append));
  await phase("save-100k", 30, () => save(library.rich100k, append));

  // 首次同步：另一台设备把整份快照拉完。
  const snapshot = async () => {
    let cursor = "", sequence = 0, items = 0, bytes = 0;
    do {
      await renewSession();
      const answer = await call(`/sync/v2/snapshot?scopeKey=personal${cursor ? `&cursor=${encodeURIComponent(cursor)}&snapshotSequence=${sequence}` : ""}`);
      items += answer.data.items.length; bytes += answer.bytes; cursor = answer.data.nextCursor ?? ""; sequence = answer.data.snapshotSequence;
    } while (cursor);
    return { items, bytes, sequence };
  };
  await renewSession();
  await server.probe();
  const pulled = performance.now(), full = await snapshot();
  result.snapshot = { ms: Math.round(performance.now() - pulled), items: full.items, megabytes: Number((full.bytes / 2 ** 20).toFixed(1)), ...(await server.probe()) };
  console.log(`snapshot           ${result.snapshot.ms} ms  items=${full.items} ${result.snapshot.megabytes}MB loop max=${result.snapshot.eventLoopDelayMs.max}`);
  await phase("changes-empty", 40, () => call(`/sync/v2/changes?scopeKey=personal&after=${full.sequence}`));

  // 并发 8 秒：7 个客户端读写，另一人每隔 1 秒搜索一次。读写的尾延迟反映主线程被占用的时间。
  await server.probe();
  const times = { read: [], save: [], search: [] }, errors = [];
  const until = performance.now() + 8000, started = performance.now();
  const timed = async (kind, work) => {
    const begun = performance.now();
    try { await work(); } catch (error) { errors.push(`${kind}: ${error.message}`); }
    times[kind].push(performance.now() - begun);
  };
  await Promise.all([
    ...Array.from({ length: 7 }, async (_, client) => {
      for (let step = 0; performance.now() < until; step += 1) {
        if (step % 5 === 4) await timed("save", () => save(note(100 + client), append));
        else await timed("read", () => call(step % 2 ? list : `/notes/${note(step + client * 13)}`));
      }
    }),
    (async () => {
      for (let step = 0; performance.now() < until; step += 1) {
        await timed("search", () => call(`/search?q=${encodeURIComponent(words[step % words.length])}`));
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    })(),
  ]);
  const elapsed = (performance.now() - started) / 1000, requests = Object.values(times).flat().length;
  result.concurrent = { clients: 8, seconds: Number(elapsed.toFixed(1)), requestsPerSecond: Number((requests / elapsed).toFixed(1)), failed: errors.length, errors: errors.slice(0, 5), read: stats(times.read), search: stats(times.search), save: stats(times.save), ...(await server.probe()) };
  console.log(`concurrent x8      ${result.concurrent.requestsPerSecond}/s  read p95=${result.concurrent.read.p95} p99=${result.concurrent.read.p99} save p95=${result.concurrent.save.p95} search p95=${result.concurrent.search.p95} ms  failed=${errors.length} ${errors[0] ?? ""}  peak rss=${result.concurrent.peakRssMB}MB`);

  await new Promise((resolve) => setTimeout(resolve, 3000));
  await server.probe(); await new Promise((resolve) => setTimeout(resolve, 2000));
  result.after = await server.probe();
  result.walMB = fs.existsSync(path.join(data, "nowen-note.db-wal")) ? Math.round(fs.statSync(path.join(data, "nowen-note.db-wal")).size / 2 ** 20) : 0;
} finally {
  await server.stop();
  fs.rmSync(data, { recursive: true, force: true });
}
result.failed = Object.values(result.phases).reduce((sum, item) => sum + item.failed, 0) + (result.concurrent?.failed ?? 0);
if (args.out) fs.writeFileSync(args.out, `${JSON.stringify(result, null, 2)}\n`);
