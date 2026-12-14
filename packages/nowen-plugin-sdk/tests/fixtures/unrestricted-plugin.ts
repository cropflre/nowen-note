// A V4 plugin written against the SDK's published declarations; tests/unrestricted.test.mjs compiles it.
import { defineFrontendPlugin, defineServerPlugin, type PluginManifestV4, type PluginRouteContext } from "../../dist/index.js";

export const manifest: PluginManifestV4 = {
  id: "dev.typed", name: "Typed", description: "SDK fixture", version: "1.0.0", apiVersion: 4, runtime: "unrestricted",
  entries: { server: "server/index.mjs", frontend: "frontend/index.js" },
};

export const server = defineServerPlugin({
  async register(ctx) {
    ctx.db.exec("CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, title TEXT)");
    const rows = ctx.db.prepare("SELECT id, title FROM items").all() as Array<{ id: string; title: string }>;
    ctx.router.get("/items", (c: PluginRouteContext) => c.json(rows));
    ctx.router.post("/notes", async (c) => {
      const response = await ctx.api.fetch("/api/notes", { method: "POST", body: JSON.stringify(await c.req.json()) });
      return c.json(await response.json(), response.status);
    });
    ctx.mcp.registerTool({ name: "typed_items", description: "Items", inputSchema: { type: "object" }, handler: async (_args, meta) => ({ userId: meta.userId, rows }) });
    const stop = ctx.scheduler.cron("0 * * * *", () => ctx.logger.info("hourly"));
    ctx.onDispose(stop);
  },
});

export const frontend = defineFrontendPlugin({
  async onload(host) {
    const { Node } = (await host.editor.libraries()).tiptap.core;
    host.editor.registerTiptapExtension({ id: "block", createExtension: () => Node.create({ name: "typedBlock" }) });
    host.ui.registerNavItem({ id: "home", label: "Typed", route: "home", render: { type: "dom", mount: (element, props) => { element.textContent = props.path; } } });
    host.ui.registerCommand({ id: "hello", title: "Hello", shortcut: "Mod+Shift+H", run: () => host.ui.showToast("hello", "success") });
    host.editor.on("note.open", (payload) => host.ui.showToast(String(payload.noteId)));
    const state = host.context.getState();
    if (state.theme === "dark") host.ui.navigate("/ext/dev.typed/home");
  },
});
