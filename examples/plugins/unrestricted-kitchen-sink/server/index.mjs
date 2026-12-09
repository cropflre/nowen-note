// Server entry of the kitchen sink. Runs inside the Nowen process; everything registered through ctx ends on unload.

/** Open event streams; each receives counter changes. */
const streams = new Set();

function broadcast(event) {
  const chunk = new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
  for (const controller of streams) {
    try { controller.enqueue(chunk); } catch { streams.delete(controller); }
  }
}

export async function register(ctx) {
  // The plugin's own database: any SQL, no quota. Nowen's notes are not in here.
  ctx.db.exec(`CREATE TABLE IF NOT EXISTS counters (
    id TEXT PRIMARY KEY, label TEXT NOT NULL DEFAULT '', value INTEGER NOT NULL DEFAULT 0, updatedAt TEXT NOT NULL
  )`);
  const get = (id) => ctx.db.prepare("SELECT id, label, value, updatedAt FROM counters WHERE id = ?").get(id)
    ?? { id, label: "", value: 0, updatedAt: null };
  const increment = (id, label = "") => {
    ctx.db.prepare(`INSERT INTO counters (id, label, value, updatedAt) VALUES (?, ?, 1, ?)
      ON CONFLICT(id) DO UPDATE SET value = value + 1, label = CASE WHEN excluded.label <> '' THEN excluded.label ELSE label END, updatedAt = excluded.updatedAt`)
      .run(id, label, new Date().toISOString());
    const counter = get(id);
    broadcast({ type: "counter", counter });
    return counter;
  };
  const validId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);

  const { router } = ctx;
  router.get("/counters", (c) => c.json(ctx.db.prepare("SELECT id, label, value, updatedAt FROM counters ORDER BY updatedAt DESC LIMIT 50").all()));
  router.get("/counters/:id", (c) => (validId(c.req.param("id")) ? c.json(get(c.req.param("id"))) : c.json({ error: "invalid id" }, 400)));
  router.post("/counters/:id/increment", async (c) => {
    const id = c.req.param("id");
    if (!validId(id)) return c.json({ error: "invalid id" }, 400);
    const body = await c.req.json().catch(() => ({}));
    return c.json(increment(id, typeof body.label === "string" ? body.label.slice(0, 80) : ""));
  });

  // Server-sent events. The frontend reads them with fetch, since EventSource cannot send the login token.
  router.get("/stream", () => {
    let self;
    const body = new ReadableStream({
      start(controller) {
        self = controller;
        streams.add(controller);
        controller.enqueue(new TextEncoder().encode(": connected\n\n"));
      },
      cancel() { streams.delete(self); },
    });
    return new Response(body, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
  });
  // Keeps proxies from closing idle streams; the timer ends with the plugin.
  ctx.scheduler.setInterval(() => broadcast({ type: "ping" }), 25_000);

  // Nowen's own data goes through its API, for the signed-in user, with the usual permissions, versions and sync.
  router.get("/notes/recent", async (c) => {
    const response = await ctx.api.fetch("/api/notes?limit=5");
    const notes = response.ok ? await response.json() : [];
    return c.json((Array.isArray(notes) ? notes : notes.notes || []).slice(0, 5).map((note) => ({ id: note.id, title: note.title })));
  });

  // MCP tools: listed by Nowen's built-in MCP server next to its own tools.
  ctx.mcp.registerTool({
    name: "kitchen_counter_get",
    description: "Read a kitchen sink counter by id.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    handler: async (args) => {
      if (!validId(args.id)) throw new Error("invalid id");
      return get(args.id);
    },
  });
  ctx.mcp.registerTool({
    name: "kitchen_recent_notes",
    description: "Titles of the caller's most recent notes, read through the caller's API token.",
    inputSchema: { type: "object", properties: {} },
    handler: async () => {
      const response = await ctx.api.fetch("/api/notes?limit=5");
      if (!response.ok) throw new Error(`Nowen answered ${response.status}`);
      const notes = await response.json();
      return (Array.isArray(notes) ? notes : notes.notes || []).slice(0, 5).map((note) => note.title);
    },
  });

  ctx.onDispose(() => {
    for (const controller of streams) { try { controller.close(); } catch { /* already closed */ } }
    streams.clear();
  });
  ctx.logger.info("kitchen sink ready");
}
