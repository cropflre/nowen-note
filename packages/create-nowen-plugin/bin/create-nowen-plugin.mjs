#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { stdin, stdout } from "node:process";

const cliArgs = process.argv.slice(2);
const valueOf = (flag) => {
  const index = cliArgs.indexOf(flag);
  return index >= 0 ? cliArgs[index + 1] : "";
};
const directoryArg = cliArgs.find((value, index) => !value.startsWith("--") && (index === 0 || !cliArgs[index - 1].startsWith("--"))) || "";
const rl = readline.createInterface({ input: stdin, output: stdout });
const name = valueOf("--name") || (await rl.question("Plugin Name (Hello Nowen): ")).trim() || "Hello Nowen";
const suggestedId = `com.example.${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
const id = valueOf("--id") || (await rl.question(`Plugin ID (${suggestedId}): `)).trim() || suggestedId;
const description = valueOf("--description") || (await rl.question("Description: ")).trim() || "A Nowen community plugin";
const author = valueOf("--author") || (await rl.question("Author: ")).trim() || "community";
const publisher = valueOf("--publisher") || id.split(".")[0];
const repository = valueOf("--repository") || `https://github.com/${publisher}/${id.split(".").pop()}`;
const template = valueOf("--template") || (await rl.question("Plugin Type (hello/content/ai/importer/exporter/connector/automation/unrestricted): ")).trim() || "hello";
rl.close();

const templates = {
  hello: { action: "hello", actionName: "Hello Nowen", permissions: [], input: { name: { type: "string", required: false } }, body: 'return { text: `Hello ${input.name ?? "Nowen"}!` };' },
  content: { action: "process-content", actionName: "Process Content", permissions: ["notes:read", "notes:write"], input: { noteId: { type: "string", required: true } }, body: 'const note = await nowen.notes.get({ noteId: String(input.noteId) }); return { data: note };' },
  ai: { action: "ai-action", actionName: "AI Action", permissions: ["external:fetch", "secrets:use"], input: { prompt: { type: "string", required: true } }, body: 'return { text: String(input.prompt) };' },
  importer: { action: "import-content", actionName: "Import Content", permissions: ["notes:write", "notebooks:read"], input: { content: { type: "string", required: true } }, body: 'return { data: { accepted: String(input.content).length } };' },
  exporter: { action: "export-content", actionName: "Export Content", permissions: ["notes:read"], input: { noteId: { type: "string", required: true } }, body: 'return { data: await nowen.notes.get({ noteId: String(input.noteId) }) };' },
  connector: { action: "connect", actionName: "Connector", permissions: ["external:fetch", "secrets:use"], input: { url: { type: "string", required: true } }, body: 'return { data: await nowen.external.fetch({ url: String(input.url), connection: "service" }) };' },
  automation: { action: "automate", actionName: "Automation", permissions: ["tasks:read", "tasks:write"], input: { title: { type: "string", required: true } }, body: 'nowen.progress({ current: 1, total: 1, message: "Done" }); return { data: await nowen.tasks.create({ title: String(input.title) }) };' },
};
const selected = templates[template] || templates.hello;

const target = path.resolve(directoryArg || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "nowen-plugin");
// The project may be created elsewhere (../my-plugin); package.json only takes a plain name.
const directoryName = path.basename(target).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-._]+/, "") || "nowen-plugin";
const localSdk = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "nowen-plugin-sdk");
const localCli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "nowen-plugin-cli");
const sdkDependency = fs.existsSync(path.join(localSdk, "package.json")) ? `file:${localSdk.replace(/\\/g, "/")}` : "^2.0.0";
const cliDependency = fs.existsSync(path.join(localCli, "package.json")) ? `file:${localCli.replace(/\\/g, "/")}` : "^2.0.0";
if (fs.existsSync(target) && fs.readdirSync(target).length > 0) throw new Error(`目标目录非空: ${target}`);

const files = template === "unrestricted" ? unrestrictedFiles() : {
  "manifest.json": JSON.stringify({
    id, name, description, version: "1.0.0", apiVersion: 2, publisher,
    engines: { nowen: ">=1.5.0 <2.0.0" }, runtime: "sandbox-js", main: "dist/index.js",
    categories: [template === "hello" ? "development" : template], keywords: [template], repository, license: "MIT",
    permissions: selected.permissions,
    ...(template === "ai" ? { connections: [{ id: "openai", name: "OpenAI", type: "bearer" }] } : {}),
    ...(template === "connector" ? { connections: [{ id: "service", name: "Service API", type: "bearer" }] } : {}),
    actions: [{ id: selected.action, name: selected.actionName, description, execution: template === "automation" ? "background" : "interactive", input: selected.input }],
  }, null, 2) + "\n",
  "package.json": JSON.stringify({
    name: directoryName, version: "1.0.0", private: true, type: "module",
    scripts: { dev: "nowen-plugin dev", build: "nowen-plugin build", validate: "nowen-plugin validate", doctor: "nowen-plugin doctor", test: "nowen-plugin test", pack: "npm run build && nowen-plugin pack" },
    dependencies: { "@nowen/plugin-sdk": sdkDependency },
    devDependencies: { "nowen-plugin": cliDependency, esbuild: "^0.24.0", typescript: "^5.7.3" },
  }, null, 2) + "\n",
  "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true }, include: ["src"] }, null, 2) + "\n",
  "nowen.config.ts": `export default { manifest: "manifest.json", output: "dist/${directoryName}-1.0.0.nowen-plugin" };\n`,
  "src/index.ts": `import { definePlugin } from "@nowen/plugin-sdk";\n\nexport default definePlugin({\n  actions: {\n    "${selected.action}": async ({ input, nowen }) => { ${selected.body} },\n  },\n});\n`,
  "README.md": `# ${name}\n\n${description}\n\n## Development\n\n\`npm install\`, then \`npm run dev\`, \`npm run build\`, or \`npm run pack\`.\n`,
};

if (template !== "unrestricted") {
  fs.mkdirSync(path.join(target, "src"), { recursive: true });
  fs.mkdirSync(path.join(target, "scripts"), { recursive: true });
}
for (const [relative, contents] of Object.entries(files)) {
  const destination = path.join(target, relative);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, contents, { flag: "wx" });
}
stdout.write(template === "unrestricted"
  ? `\nCreated ${name} in ${target}\nNext: copy the folder into plugins-dev/ of the Nowen data directory and scan it, or cd ${directoryName} && npm install && npm run pack\n`
  : `\nCreated ${name} in ${target}\nNext: cd ${path.relative(process.cwd(), target) || "."} && npm install && npm run pack\n`);

/** API V4 full-stack plugin: native ES modules, no build step; JSDoc gives SDK types to editors and `npm run check`. */
function unrestrictedFiles() {
  const tool = `${id.replace(/[^a-z0-9]+/g, "_")}_memos`.slice(0, 64);
  const json = (value) => JSON.stringify(value, null, 2) + "\n";
  return {
    "manifest.json": json({
      id, name, description, version: "0.1.0", apiVersion: 4, runtime: "unrestricted", publisher,
      categories: ["development"],
      entries: { server: "server/index.mjs", frontend: "frontend/index.js", styles: ["frontend/style.css"] },
    }),
    "package.json": json({
      name: directoryName, version: "0.1.0", private: true, type: "module",
      scripts: { validate: "nowen-plugin validate", doctor: "nowen-plugin doctor", pack: "nowen-plugin pack", check: "tsc -p tsconfig.json" },
      devDependencies: { "@nowen/plugin-sdk": sdkDependency, "nowen-plugin": cliDependency, typescript: "^5.7.3" },
    }),
    "tsconfig.json": json({
      compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", lib: ["ES2022", "DOM"], allowJs: true, checkJs: true, noEmit: true, strict: true },
      include: ["server", "frontend"],
    }),
    "server/index.mjs": `// Runs inside the Nowen server. Everything registered through ctx is undone when the plugin is unloaded or reloaded.

/** @param {import("@nowen/plugin-sdk").UnrestrictedServerContext} ctx */
export async function register(ctx) {
  // The plugin's own SQLite database; Nowen's notes are reached through ctx.api.fetch instead.
  ctx.db.exec("CREATE TABLE IF NOT EXISTS memos (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, createdAt TEXT NOT NULL)");
  const list = () => ctx.db.prepare("SELECT id, text, createdAt FROM memos ORDER BY id DESC LIMIT 50").all();

  // Served at /api/ext/${id}/... for signed-in users.
  ctx.router.get("/memos", (c) => c.json(list()));
  ctx.router.post("/memos", async (c) => {
    /** @type {{ text?: unknown }} */
    const body = await c.req.json();
    const text = typeof body.text === "string" ? body.text.trim().slice(0, 500) : "";
    if (!text) return c.json({ error: "text is required" }, 400);
    ctx.db.prepare("INSERT INTO memos (text, createdAt) VALUES (?, ?)").run(text, new Date().toISOString());
    return c.json(list(), 201);
  });

  // Listed by Nowen's built-in MCP server.
  ctx.mcp.registerTool({
    name: "${tool}",
    description: "The latest memos of ${name}.",
    inputSchema: { type: "object", properties: {} },
    handler: async () => list(),
  });
}
`,
    "frontend/index.js": `// Loaded into Nowen's page as a native ES module. Registrations end with the plugin; no cleanup needed.
const PLUGIN_ID = ${JSON.stringify(id)};

/** @param {import("@nowen/plugin-sdk").NowenFrontendHostApi} host */
export function onload(host) {
  const load = async () => /** @type {Array<{ id: number; text: string }>} */ (await (await host.api.extFetch(PLUGIN_ID, "/memos")).json());

  host.ui.registerNavItem({
    id: "memos",
    label: ${JSON.stringify(name)},
    icon: "📝",
    route: "memos",
    render: {
      type: "dom",
      mount: (container) => {
        container.innerHTML = '<div class="memo-page"><form><input name="text" placeholder="写一条备忘" /><button>添加</button></form><ul></ul></div>';
        const list = /** @type {HTMLUListElement} */ (container.querySelector("ul"));
        const paint = (/** @type {Array<{ id: number; text: string }>} */ memos) => {
          list.replaceChildren(...memos.map((memo) => Object.assign(document.createElement("li"), { textContent: memo.text })));
        };
        const form = /** @type {HTMLFormElement} */ (container.querySelector("form"));
        form.addEventListener("submit", async (event) => {
          event.preventDefault();
          const input = /** @type {HTMLInputElement} */ (form.elements.namedItem("text"));
          const response = await host.api.extFetch(PLUGIN_ID, "/memos", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: input.value }) });
          if (!response.ok) return host.ui.showToast("没有保存：请先写点内容", "warning");
          input.value = "";
          paint(await response.json());
        });
        void load().then(paint);
      },
    },
  });

  host.ui.registerCommand({ id: "open", title: ${JSON.stringify(name + "：打开备忘")}, run: () => host.ui.navigate(\`/ext/\${PLUGIN_ID}/memos\`) });

  host.editor.registerSlashCommand({
    id: "insert-latest",
    label: "插入最新备忘",
    keywords: ["memo"],
    run: async ({ editor }) => {
      const [latest] = await load();
      if (latest) editor.insertText(latest.text);
      else host.ui.showToast("还没有备忘", "info");
    },
  });
}

export function onunload() {}
`,
    "frontend/style.css": `.memo-page { padding: 1rem 1.25rem; }
.memo-page form { display: flex; gap: 0.5rem; margin-bottom: 1rem; }
.memo-page input { flex: 1; padding: 0.35rem 0.6rem; border: 1px solid currentColor; border-radius: 6px; background: transparent; }
.memo-page li { padding: 0.25rem 0; }
`,
    "README.md": `# ${name}

${description}

Nowen 开放插件（API V4）：\`server/index.mjs\` 常驻 Nowen 服务端，\`frontend/index.js\` 加载进 Nowen 页面，都是原生 ES 模块，不需要构建。

## 开发

1. 把整个目录复制（或软链接）到 Nowen 数据目录下的 \`plugins-dev/\`，在扩展中心选「管理员操作 → 扫描本地开发插件」。
2. 改代码后再扫描一次即可热重载，页面不用刷新。
3. \`npm install\` 后可用 \`npm run check\` 做类型检查（JSDoc + @nowen/plugin-sdk），\`npm run doctor\` 检查入口，\`npm run pack\` 生成可上传的 \`.nowen-plugin\`。

读写笔记、任务等 Nowen 数据请用 \`ctx.api.fetch("/api/...")\`，插件自己的数据放在 \`ctx.db\`。详见 Nowen 仓库的 \`docs/plugin-platform/unrestricted-plugin-guide.md\`。
`,
  };
}
