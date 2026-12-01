import { Hono } from "hono";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getDb } from "../db/schema";
import { parseFolderUnlockTokens } from "../lib/knowledgeTreePasswordAccess";
import { getUserWorkspaceRole, hasRole, isSystemAdmin } from "../middleware/acl";
import {
  getRoundTripImportBatch,
  listRoundTripImportBatches,
  RoundTripImportUndoError,
} from "../services/roundTripImportBatches";
import { undoRoundTripImportBatchWithLinksAndPermissions } from "../services/roundTripImportPermissionUndo";
import { canManageRoundTripPermissions } from "../services/roundTripPermissionTransfer";
import { broadcastToUser } from "../services/realtime";
import {
  NOWEN_PACKAGE_CHUNK_BYTES,
  NowenPackageUploadError,
  appendNowenPackageChunk,
  claimNowenPackageUpload,
  createNowenPackageUpload,
  deleteNowenPackageUpload,
  discardNowenPackageUpload,
  getNowenPackageUpload,
} from "../services/nowenPackageUploads";

const app = new Hono();

function parseWorkspaceFilter(raw: string | undefined): string | null | undefined {
  if (raw === undefined || raw === "" || raw === "all") return undefined;
  return raw === "personal" ? null : raw;
}

function parsePackageWorkspace(raw: string | undefined): string | null {
  const value = String(raw || "").trim();
  return !value || value === "personal" ? null : value;
}

function personalFeatureDisabled(
  userId: string,
  workspaceId: string | null,
  column: "personalExportEnabled" | "personalImportEnabled",
): boolean {
  if (workspaceId || isSystemAdmin(userId)) return false;
  const row = getDb().prepare(`SELECT ${column} AS enabled FROM users WHERE id = ?`).get(userId) as
    | { enabled: number }
    | undefined;
  return row?.enabled === 0;
}

type PackagePermissionOptions =
  | { applyPermissions: boolean; permissionMappings: Record<string, string> }
  | { error: string; code: string; status: 400 | 403 };

/** 恢复成员与权限的校验：整包上传与分片暂存两条导入路径共用，保证检查完全一致。 */
function packagePermissionOptions(
  userId: string,
  workspaceId: string | null,
  applyRaw: unknown,
  mappingsRaw: unknown,
): PackagePermissionOptions {
  const applyPermissions = applyRaw === true || String(applyRaw || "") === "true";
  if (applyPermissions && !workspaceId) {
    return { error: "成员与权限只能恢复到工作区", code: "PERMISSION_IMPORT_REQUIRES_WORKSPACE", status: 400 };
  }
  if (applyPermissions && !canManageRoundTripPermissions(userId, workspaceId)) {
    return { error: "只有目标工作区 owner/admin 可以恢复成员与权限", code: "PERMISSION_IMPORT_FORBIDDEN", status: 403 };
  }

  let parsed: unknown = mappingsRaw;
  if (typeof mappingsRaw === "string") {
    if (!mappingsRaw.trim()) {
      parsed = {};
    } else {
      try {
        parsed = JSON.parse(mappingsRaw);
      } catch {
        return { error: "permissionMappings 必须是有效 JSON", code: "INVALID_PERMISSION_MAPPINGS", status: 400 };
      }
    }
  }
  const permissionMappings = parsed && typeof parsed === "object"
    ? Object.fromEntries(Object.entries(parsed as Record<string, unknown>)
      .map(([source, target]) => [String(source || "").trim(), String(target || "").trim()])
      .filter(([source, target]) => source && target))
    : {};
  return { applyPermissions, permissionMappings };
}

function uploadErrorResponse(c: Context, error: unknown): Response {
  if (!(error instanceof NowenPackageUploadError)) throw error;
  return c.json({
    code: error.code,
    error: error.message,
    ...(error.offset === undefined ? {} : { offset: error.offset }),
  }, error.status);
}

function announcePackageImported(userId: string, result: { rootNotebookId?: unknown; counts?: unknown }): void {
  try {
    broadcastToUser(userId, {
      type: "notes:imported",
      payload: { rootNotebookId: result.rootNotebookId, counts: result.counts },
    } as any);
    broadcastToUser(userId, { type: "notebooks:changed", payload: {} } as any);
  } catch { /* best effort */ }
}

const PACKAGE_IMPORT_MODES = ["new-root", "into-target", "merge", "sync"] as const;

function errorStatus(error: unknown): number {
  const value = Number((error as { status?: unknown })?.status);
  return Number.isInteger(value) && value >= 400 && value <= 599 ? value : 500;
}

app.get("/package", async (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const workspaceId = parsePackageWorkspace(c.req.query("workspaceId"));
  const includePermissions = c.req.query("includePermissions") === "true";
  if (personalFeatureDisabled(userId, workspaceId, "personalExportEnabled")) {
    return c.json({ error: "管理员已禁用你的个人空间导出功能", code: "FEATURE_DISABLED" }, 403);
  }
  if (includePermissions && !workspaceId) {
    return c.json({ error: "成员与权限只能随工作区 Nowen 无损包导出", code: "PERMISSION_EXPORT_REQUIRES_WORKSPACE" }, 400);
  }
  if (includePermissions && !canManageRoundTripPermissions(userId, workspaceId)) {
    return c.json({ error: "只有工作区 owner/admin 可以导出成员与权限清单", code: "PERMISSION_EXPORT_FORBIDDEN" }, 403);
  }

  try {
    const { createStableNowenPackageExport } = await import("../services/nowenPackageExportStable");
    const result = await createStableNowenPackageExport({
      userId,
      workspaceId,
      notebookId: c.req.query("notebookId") || undefined,
      includeSubNotebooks: c.req.query("includeSubNotebooks") !== "false",
      includeTrashed: c.req.query("includeTrashed") === "true",
      includePermissions,
      folderUnlockTokens: parseFolderUnlockTokens(c.req.header("X-Folder-Unlock-Tokens")),
    });
    return new Response(new Uint8Array(result.buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${encodeURIComponent(result.filename)}"`,
        "X-Export-Notes": String(result.stats.notes),
        "X-Export-Attachments": String(result.stats.attachments),
        "X-Export-Warnings": String(result.stats.warnings),
        "X-Export-Permission-Principals": String((result.stats as any).permissionPrincipals || 0),
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ error: message, code: String((error as { code?: unknown })?.code || "ROUNDTRIP_EXPORT_FAILED") }, errorStatus(error) as any);
  }
});

app.post("/package", async (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const workspaceId = parsePackageWorkspace(c.req.query("workspaceId"));
  const dryRun = c.req.query("dryRun") === "1" || c.req.query("dryRun") === "true";
  const importMode = (c.req.query("importMode") as "new-root" | "into-target" | "merge" | "sync") || "new-root";
  const targetNotebookId = c.req.query("targetNotebookId") || undefined;
  if (personalFeatureDisabled(userId, workspaceId, "personalImportEnabled")) {
    return c.json({ error: "管理员已禁用你的个人空间导入功能", code: "FEATURE_DISABLED" }, 403);
  }

  try {
    const body = await c.req.parseBody();
    const file = body.file;
    if (!file || !(file instanceof File)) return c.json({ error: "No file uploaded", code: "NO_FILE" }, 400);
    const permissions = packagePermissionOptions(
      userId,
      workspaceId,
      body.applyPermissions,
      typeof body.permissionMappings === "string" ? body.permissionMappings : "",
    );
    if ("error" in permissions) {
      return c.json({ error: permissions.error, code: permissions.code }, permissions.status);
    }
    const { applyPermissions, permissionMappings } = permissions;

    const zipBuffer = Buffer.from(await file.arrayBuffer());
    const { importNowenPackage } = await import("../services/nowenPackageImport");
    const result = await importNowenPackage(zipBuffer, {
      userId,
      workspaceId,
      targetNotebookId,
      importMode,
      dryRun,
      applyPermissions,
      permissionMappings,
    });
    if (!result.success) return c.json(result, 400);

    if (!dryRun) announcePackageImported(userId, result);
    return c.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ error: message, code: "ROUNDTRIP_IMPORT_FAILED" }, errorStatus(error) as any);
  }
});

// ---------------------------------------------------------------------------
// 分片暂存：大包只上传一次，预演、切换策略与正式导入都以异步任务读取这份暂存
// ---------------------------------------------------------------------------

app.post("/package/uploads", bodyLimit({ maxSize: 16 * 1024 }), async (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  const workspaceId = parsePackageWorkspace(typeof body?.workspaceId === "string" ? body.workspaceId : undefined);
  if (personalFeatureDisabled(userId, workspaceId, "personalImportEnabled")) {
    return c.json({ error: "管理员已禁用你的个人空间导入功能", code: "FEATURE_DISABLED" }, 403);
  }
  try {
    return c.json(createNowenPackageUpload(userId, body), 201);
  } catch (error) {
    return uploadErrorResponse(c, error);
  }
});

app.get("/package/uploads/:uploadId", (c) => {
  try {
    return c.json(getNowenPackageUpload(c.req.header("X-User-Id") || "", c.req.param("uploadId")));
  } catch (error) {
    return uploadErrorResponse(c, error);
  }
});

app.put(
  "/package/uploads/:uploadId/chunks",
  bodyLimit({
    maxSize: NOWEN_PACKAGE_CHUNK_BYTES,
    onError: (c) => c.json({ code: "NOWEN_PACKAGE_CHUNK_TOO_LARGE", error: "上传分片不能超过 4MiB" }, 413),
  }),
  async (c) => {
    const rawOffset = c.req.query("offset") || "";
    if (!/^\d+$/.test(rawOffset)) {
      return c.json({ code: "NOWEN_PACKAGE_UPLOAD_OFFSET", error: "请提供上传偏移" }, 400);
    }
    try {
      const chunk = new Uint8Array(await c.req.arrayBuffer());
      return c.json(await appendNowenPackageChunk(
        c.req.header("X-User-Id") || "",
        c.req.param("uploadId"),
        Number(rawOffset),
        chunk,
      ));
    } catch (error) {
      return uploadErrorResponse(c, error);
    }
  },
);

app.delete("/package/uploads/:uploadId", (c) => {
  try {
    deleteNowenPackageUpload(c.req.header("X-User-Id") || "", c.req.param("uploadId"));
    return c.json({ ok: true });
  } catch (error) {
    return uploadErrorResponse(c, error);
  }
});

app.post("/package/jobs", bodyLimit({ maxSize: 256 * 1024 }), async (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return c.json({ error: "导入参数无效", code: "INVALID_INPUT" }, 400);
  }
  const workspaceId = parsePackageWorkspace(typeof body.workspaceId === "string" ? body.workspaceId : undefined);
  if (personalFeatureDisabled(userId, workspaceId, "personalImportEnabled")) {
    return c.json({ error: "管理员已禁用你的个人空间导入功能", code: "FEATURE_DISABLED" }, 403);
  }
  const permissions = packagePermissionOptions(userId, workspaceId, body.applyPermissions, body.permissionMappings);
  if ("error" in permissions) {
    return c.json({ error: permissions.error, code: permissions.code }, permissions.status);
  }
  const dryRun = body.dryRun === true;
  const importMode = PACKAGE_IMPORT_MODES.find((mode) => mode === body.importMode) ?? "new-root";
  const targetNotebookId = typeof body.targetNotebookId === "string" && body.targetNotebookId
    ? body.targetNotebookId
    : undefined;
  const uploadId = typeof body.uploadId === "string" ? body.uploadId : "";

  let claimed: Awaited<ReturnType<typeof claimNowenPackageUpload>>;
  try {
    claimed = await claimNowenPackageUpload(userId, uploadId);
  } catch (error) {
    return uploadErrorResponse(c, error);
  }
  try {
    const { startNowenPackageImportJob } = await import("../services/nowenPackageImportJobs");
    const job = startNowenPackageImportJob(
      claimed.buffer,
      { userId, workspaceId, targetNotebookId, importMode, dryRun, ...permissions },
      (result) => {
        if (!dryRun) announcePackageImported(userId, result);
      },
      (result) => {
        claimed.release();
        // 正式导入成功后不再需要暂存；失败时保留，重试不必重新上传。
        if (!dryRun && result?.success) discardNowenPackageUpload(uploadId);
      },
    );
    return c.json(job, 202);
  } catch (error) {
    claimed.release();
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ error: message, code: "ROUNDTRIP_IMPORT_FAILED" }, errorStatus(error) as any);
  }
});

app.get("/package/jobs/:jobId", async (c) => {
  const { getNowenPackageImportJob } = await import("../services/nowenPackageImportJobs");
  const job = getNowenPackageImportJob(c.req.param("jobId"), c.req.header("X-User-Id") || "");
  if (!job) return c.json({ error: "导入任务不存在或已过期", code: "IMPORT_JOB_NOT_FOUND" }, 404);
  return c.json(job);
});

app.get("/", (c) => {
  const userId = c.req.header("X-User-Id")!;
  const workspaceId = parseWorkspaceFilter(c.req.query("workspaceId"));
  const limit = Number(c.req.query("limit"));
  return c.json({
    items: listRoundTripImportBatches(userId, {
      workspaceId,
      limit: Number.isFinite(limit) ? limit : undefined,
    }),
  });
});

app.get("/:id", (c) => {
  const userId = c.req.header("X-User-Id")!;
  const item = getRoundTripImportBatch(userId, c.req.param("id"));
  if (!item) return c.json({ error: "导入批次不存在", code: "IMPORT_BATCH_NOT_FOUND" }, 404);
  return c.json(item);
});

app.post("/:id/undo", async (c) => {
  const userId = c.req.header("X-User-Id")!;
  const batchId = c.req.param("id");
  const existing = getRoundTripImportBatch(userId, batchId);
  if (!existing) return c.json({ error: "导入批次不存在", code: "IMPORT_BATCH_NOT_FOUND" }, 404);
  if (
    existing.workspaceId
    && !isSystemAdmin(userId)
    && !hasRole(getUserWorkspaceRole(existing.workspaceId, userId), "editor")
  ) {
    return c.json({ error: "当前已无权修改该工作区，不能撤销历史导入", code: "WORKSPACE_FORBIDDEN" }, 403);
  }

  try {
    const item = await undoRoundTripImportBatchWithLinksAndPermissions(userId, batchId);
    try {
      broadcastToUser(userId, {
        type: "notes:imported",
        payload: {
          reason: "import-batch-undone",
          batchId: item.id,
          workspaceId: item.workspaceId,
        },
      } as any);
      broadcastToUser(userId, { type: "notebooks:changed", payload: {} } as any);
    } catch { /* refresh is best effort */ }
    return c.json(item);
  } catch (error) {
    if (error instanceof RoundTripImportUndoError) {
      return c.json({
        error: error.message,
        code: error.code,
        conflicts: error.conflicts,
      }, error.status);
    }
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ error: message, code: "IMPORT_BATCH_UNDO_FAILED" }, 500);
  }
});

export default app;
