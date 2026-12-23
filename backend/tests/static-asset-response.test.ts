import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { compress } from "hono/compress";

import {
  createStaticAssetHeaders,
  inlineScriptSources,
  isImmutableFrontendAsset,
  isStaticAssetNotModified,
  mergeVaryHeader,
  selectStaticContentEncoding,
} from "../src/lib/static-asset-response";

const stat = {
  size: 4_948_304,
  mtime: new Date("2026-08-04T09:00:00.000Z"),
  mtimeMs: Date.parse("2026-08-04T09:00:00.000Z"),
};

test("hashed Vite assets are immutable for one year", () => {
  assert.equal(
    isImmutableFrontendAsset("/assets/index-Bejiefi6.js", "/app/frontend/dist/assets/index-Bejiefi6.js"),
    true,
  );
  const headers = createStaticAssetHeaders(
    "/assets/index-Bejiefi6.js",
    "/app/frontend/dist/assets/index-Bejiefi6.js",
    stat,
  );
  assert.equal(headers["Cache-Control"], "public, max-age=31536000, immutable");
  assert.match(headers.ETag, /^W\/\"[a-f0-9]+-[a-f0-9]+\"$/);
});

test("HTML is revalidated and unhashed assets get a short cache", () => {
  assert.equal(
    createStaticAssetHeaders("/", "/app/frontend/dist/index.html", stat)["Cache-Control"],
    "no-cache",
  );
  assert.equal(
    createStaticAssetHeaders("/favicon.svg", "/app/frontend/dist/favicon.svg", stat)["Cache-Control"],
    "public, max-age=3600",
  );
});

test("conditional requests match ETag or Last-Modified", () => {
  const responseHeaders = createStaticAssetHeaders(
    "/assets/index-Bejiefi6.js",
    "/app/frontend/dist/assets/index-Bejiefi6.js",
    stat,
  );
  assert.equal(
    isStaticAssetNotModified(new Headers({ "If-None-Match": responseHeaders.ETag }), responseHeaders),
    true,
  );
  assert.equal(
    isStaticAssetNotModified(new Headers({ "If-Modified-Since": responseHeaders["Last-Modified"] }), responseHeaders),
    true,
  );
  assert.equal(isStaticAssetNotModified(new Headers(), responseHeaders), false);
});

test("precompressed negotiation prefers Brotli and honors q=0", () => {
  assert.equal(
    selectStaticContentEncoding("gzip, deflate, br", { br: true, gzip: true }),
    "br",
  );
  assert.equal(
    selectStaticContentEncoding("br;q=0, gzip;q=0.8", { br: true, gzip: true }),
    "gzip",
  );
  assert.equal(
    selectStaticContentEncoding("*;q=0", { br: true, gzip: true }),
    null,
  );
  assert.equal(
    selectStaticContentEncoding("br", { br: false, gzip: true }),
    null,
  );
});

test("Vary preserves existing values without duplicates", () => {
  assert.equal(mergeVaryHeader("Origin", "Accept-Encoding"), "Origin, Accept-Encoding");
  assert.equal(
    mergeVaryHeader("Origin, accept-encoding", "Accept-Encoding"),
    "Origin, accept-encoding",
  );
});

test("Hono compresses large JavaScript assets when gzip is accepted", async () => {
  const app = new Hono();
  app.use("*", compress());
  const source = "const value = 'nowen-note';\n".repeat(2_000);
  app.get("/assets/index-testhash.js", (c) => c.body(source, 200, {
    "Content-Type": "application/javascript",
  }));

  const response = await app.request("/assets/index-testhash.js", {
    headers: { "Accept-Encoding": "gzip" },
  });
  assert.equal(response.headers.get("content-encoding"), "gzip");
  // Hono 4.6's generic compression middleware does not add Vary. The dedicated static delivery
  // runtime owns that header because it performs explicit Brotli/gzip representation negotiation.
  assert.ok((await response.arrayBuffer()).byteLength < source.length);
});

test("production static route serves ESM assets with a JavaScript MIME type", () => {
  const indexSource = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(indexSource, /"\.mjs":\s*"application\/javascript"/);
});

const sha256Source = (script: string) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`;

test("inline script sources skip external scripts and hash line endings as browsers do", () => {
  const html = "<script>\r\n  boot('启动');\r\n</script><style>a{}</style><script src=\"./a.js\"></script><SCRIPT type=\"module\">b()</SCRIPT>";
  assert.deepEqual(inlineScriptSources(html), [sha256Source("\n  boot('启动');\n"), sha256Source("b()")]);
  assert.deepEqual(inlineScriptSources("<!doctype html><p>no scripts</p>"), []);
});

test("SPA documents allow exactly the inline startup scripts they ship with", async () => {
  const profile = mkdtempSync(path.join(os.tmpdir(), "nowen-spa-document-"));
  const dist = path.join(profile, "dist");
  const indexPath = path.join(dist, "index.html");
  const page = (...scripts: string[]) => `<!doctype html>${scripts.map((script) => `<script>${script}</script>`).join("\n")}<script type="module" src="./assets/index.js"></script>`;
  mkdirSync(dist);
  writeFileSync(indexPath, page("window.theme = 1;", "\n  window.splash = '加载中';\n"));

  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.hardened.ts"], {
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(port),
      FRONTEND_DIST: dist,
      DB_PATH: path.join(profile, "test.db"),
      ELECTRON_USER_DATA: profile,
      BACKUP_DIR: path.join(profile, "backups"),
      BACKUP_AUTO_ENABLED: "false",
      JWT_SECRET: "spa-document-test-only-secret",
      DISABLE_MDNS: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const open = (headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}/notes/example`, { headers });
  const scriptSources = (response: Response) => response.headers.get("content-security-policy")
    ?.split("; ").find((directive) => directive.startsWith("script-src "));

  try {
    for (let attempt = 0; attempt < 200 && child.exitCode === null; attempt += 1) {
      if (await fetch(`http://127.0.0.1:${port}/api/health`).then((response) => response.ok, () => false)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const first = await open().catch(() => assert.fail(output));
    assert.equal(first.status, 200);
    const allowed = `script-src 'self' 'wasm-unsafe-eval' ${sha256Source("window.theme = 1;")} ${sha256Source("\n  window.splash = '加载中';\n")}`;
    assert.equal(scriptSources(first), allowed);

    // The browser keeps the cached page on a 304, so an upgraded server must refresh its policy here.
    const revalidated = await open({ "If-None-Match": first.headers.get("etag")! });
    assert.equal(revalidated.status, 304);
    assert.equal(scriptSources(revalidated), allowed);

    // A hot update or rebuild replaces the page while the server keeps running.
    writeFileSync(indexPath, page("window.theme = 'replaced';"));
    assert.equal(scriptSources(await open()), `script-src 'self' 'wasm-unsafe-eval' ${sha256Source("window.theme = 'replaced';")}`);
  } finally {
    child.kill();
    await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 2_000))]);
    rmSync(profile, { recursive: true, force: true });
  }
});
