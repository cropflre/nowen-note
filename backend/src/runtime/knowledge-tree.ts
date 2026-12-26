import { getDb } from "../db/schema.js";
import { enforceKnowledgeExportCapabilities } from "../middleware/knowledgeExportCapabilityGuard.js";
import { ensureKnowledgeGuardSchema, installCanonicalGuard, registerKnowledgeMiddleware } from "./knowledge-route-guards.js";
import knowledgeTreeRouter from "../routes/knowledge-tree.js";
import notebooksRouter from "../routes/notebooks.js";
import notesRouter from "../routes/notes.js";
import offlineSyncRouter from "../routes/offline-sync.js";
import tagsRouter from "../routes/tags.js";
import searchRouter from "../routes/search.js";
import exportRouter from "../routes/export.js";
import filesRouter from "../routes/files.js";

export { wrapKnowledgeRoute } from "./knowledge-route-guards.js";

const INSTALL_KEY = Symbol.for("nowen.knowledgeTree.runtimeInstalled");
const globals = globalThis as typeof globalThis & Record<symbol, boolean>;

ensureKnowledgeGuardSchema(getDb());
registerKnowledgeMiddleware("/api/export", enforceKnowledgeExportCapabilities);

if (!globals[INSTALL_KEY]) {
  globals[INSTALL_KEY] = true;
  installCanonicalGuard("/api/knowledge-tree", knowledgeTreeRouter);
  installCanonicalGuard("/api/notebooks", notebooksRouter);
  installCanonicalGuard("/api/notes", notesRouter);
  installCanonicalGuard("/api/offline-sync", offlineSyncRouter);
  installCanonicalGuard("/api/tags", tagsRouter);
  installCanonicalGuard("/api/search", searchRouter);
  installCanonicalGuard("/api/export", exportRouter);
  installCanonicalGuard("/api/files", filesRouter);
}
