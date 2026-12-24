/**
 * Nowen Note OpenAPI 规范自动生成
 *
 * 从路由定义自动生成 OpenAPI 3.0 JSON，
 * 提供 /api/openapi.json 端点供 Swagger UI 等工具消费。
 */

import { migrationOpenApiPaths, migrationOpenApiSchemas } from "./migrationOpenapi";
import { migrationP1OpenApiPaths, migrationP1OpenApiSchemas } from "./migrationP1Openapi";

export function generateOpenAPISpec(): Record<string, any> {
  return {
    openapi: "3.0.3",
    info: {
      title: "Nowen Note API",
      version: "1.0.0",
      description: "Nowen Note 笔记系统完整 REST API 文档",
      contact: { name: "Nowen Note" },
    },
    servers: [
      { url: "http://localhost:3001", description: "本地开发" },
    ],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
        },
      },
      schemas: {
        ...migrationOpenApiSchemas,
        ...migrationP1OpenApiSchemas,
        Notebook: {
          type: "object",
          properties: {
            id: { type: "string", format: "uuid" },
            name: { type: "string" },
            icon: { type: "string" },
            color: { type: "string" },
            parentId: { type: "string", nullable: true },
            noteCount: { type: "integer" },
            createdAt: { type: "string", format: "date-time" },
            updatedAt: { type: "string", format: "date-time" },
          },
        },
        Note: {
          type: "object",
          properties: {
            id: { type: "string", format: "uuid" },
            notebookId: { type: "string" },
            title: { type: "string" },
            content: { type: "string", description: "笔记内容；contentFormat=markdown 时为 Markdown 源文，tiptap-json 时为 Tiptap JSON" },
            contentText: { type: "string", description: "纯文本内容" },
            contentFormat: { type: "string", enum: ["tiptap-json", "markdown", "html", "plaintext"], description: "内容格式" },
            isPinned: { type: "integer", enum: [0, 1] },
            isFavorite: { type: "integer", enum: [0, 1] },
            isLocked: { type: "integer", enum: [0, 1] },
            isTrashed: { type: "integer", enum: [0, 1] },
            version: { type: "integer" },
            tags: { type: "array", items: { $ref: "#/components/schemas/Tag" } },
            createdAt: { type: "string", format: "date-time" },
            updatedAt: { type: "string", format: "date-time" },
          },
        },
        Tag: {
          type: "object",
          properties: {
            id: { type: "string", format: "uuid" },
            name: { type: "string" },
            color: { type: "string" },
            noteCount: { type: "integer" },
          },
        },
        Task: {
          type: "object",
          properties: {
            id: { type: "string", format: "uuid" },
            title: { type: "string" },
            isCompleted: { type: "integer", enum: [0, 1] },
            priority: { type: "integer", description: "1=低 2=中 3=高" },
            dueDate: { type: "string", nullable: true },
            noteId: { type: "string", nullable: true },
            createdAt: { type: "string", format: "date-time" },
          },
        },
        MindMap: {
          type: "object",
          properties: {
            id: { type: "string", format: "uuid" },
            title: { type: "string" },
            data: { type: "string", description: "JSON 格式的导图数据" },
            noteId: { type: "string", nullable: true },
          },
        },
        Plugin: {
          type: "object",
          properties: {
            name: { type: "string" },
            version: { type: "string" },
            description: { type: "string" },
            author: { type: "string" },
            status: { type: "string", enum: ["active", "error", "disabled"] },
            capabilities: { type: "array", items: { type: "object" } },
          },
        },
        Webhook: {
          type: "object",
          properties: {
            id: { type: "string" },
            url: { type: "string", format: "uri" },
            events: { type: "array", items: { type: "string" } },
            isActive: { type: "integer" },
            description: { type: "string" },
          },
        },
        AuditLog: {
          type: "object",
          properties: {
            id: { type: "string" },
            userId: { type: "string" },
            category: { type: "string" },
            action: { type: "string" },
            level: { type: "string", enum: ["info", "warn", "error"] },
            targetType: { type: "string" },
            targetId: { type: "string" },
            details: { type: "string" },
            createdAt: { type: "string", format: "date-time" },
          },
        },
        BackupInfo: {
          type: "object",
          properties: {
            id: { type: "string" },
            filename: { type: "string" },
            size: { type: "integer" },
            type: { type: "string", enum: ["full", "db-only"] },
            noteCount: { type: "integer" },
            notebookCount: { type: "integer" },
            checksum: { type: "string" },
            createdAt: { type: "string", format: "date-time" },
          },
        },
        AttachmentStorageConfig: {
          type: "object",
          properties: {
            enabled: { type: "boolean" },
            directDownload: { type: "boolean", default: false },
            directPreview: { type: "boolean", default: false },
            customDomain: { type: "string" },
            customDomainPublic: { type: "boolean", default: false },
            endpoint: { type: "string" },
            region: { type: "string" },
            bucket: { type: "string" },
            accessKeyId: { type: "string" },
            prefix: { type: "string" },
            secretAccessKeySet: { type: "boolean" },
            source: { type: "string", enum: ["settings", "env", "default"] },
            updatedAt: { type: "string", nullable: true },
          },
        },
        AttachmentStorageStatus: {
          type: "object",
          properties: {
            storage: {
              type: "object",
              properties: {
                driver: { type: "string", enum: ["local", "s3"] },
                localDir: { type: "string" },
                bucket: { type: "string" },
                endpoint: { type: "string" },
                customDomain: { type: "string" },
                prefix: { type: "string" },
                migrationCommand: { type: "string" },
              },
            },
            database: { type: "object" },
            local: { type: "object" },
            migrationCommand: { type: "string", nullable: true },
            checkedAt: { type: "string", format: "date-time" },
          },
        },
        AttachmentRemoteStorageCheck: {
          type: "object",
          properties: {
            ok: { type: "boolean" },
            skipped: { type: "boolean" },
            reason: { type: "string" },
            storage: { type: "object" },
            total: { type: "integer" },
            limit: { type: "integer" },
            checked: { type: "integer" },
            exists: { type: "integer" },
            missing: { type: "array", items: { type: "object" } },
            errors: { type: "array", items: { type: "object" } },
            checkedAt: { type: "string", format: "date-time" },
          },
        },
        AttachmentUploadResponse: {
          type: "object",
          properties: {
            id: { type: "string", format: "uuid" },
            url: { type: "string", example: "/api/attachments/8b6e..." },
            mimeType: { type: "string" },
            size: { type: "integer" },
            filename: { type: "string" },
            category: { type: "string", enum: ["image", "file"] },
            createdAt: { type: "string", format: "date-time" },
            deduplicated: { type: "boolean", nullable: true },
          },
        },
        FileItem: {
          type: "object",
          properties: {
            id: { type: "string", format: "uuid" },
            filename: { type: "string" },
            mimeType: { type: "string" },
            size: { type: "integer" },
            createdAt: { type: "string", format: "date-time" },
            category: { type: "string", enum: ["image", "file"] },
            url: { type: "string" },
            thumbnailUrl: { type: "string" },
            hash: { type: "string", nullable: true },
            folderId: { type: "string", nullable: true },
            folderName: { type: "string", nullable: true },
            primaryNote: { type: "object", nullable: true },
          },
        },
        FileListResponse: {
          type: "object",
          properties: {
            items: { type: "array", items: { $ref: "#/components/schemas/FileItem" } },
            total: { type: "integer" },
            page: { type: "integer" },
            pageSize: { type: "integer" },
          },
        },
        FileStats: {
          type: "object",
          properties: {
            total: { type: "integer" },
            images: { type: "integer" },
            files: { type: "integer" },
            bytes: { type: "integer" },
          },
        },
        Error: {
          type: "object",
          properties: {
            error: { type: "string" },
          },
        },
      },
    },
    security: [{ BearerAuth: [] }],
    paths: {
      ...migrationOpenApiPaths,
      ...migrationP1OpenApiPaths,
      // ===== 认证 =====
      "/api/auth/login": {
        post: {
          tags: ["认证"],
          summary: "用户登录",
          security: [],
          requestBody: { content: { "application/json": { schema: { type: "object", properties: { username: { type: "string" }, password: { type: "string" } }, required: ["username", "password"] } } } },
          responses: { "200": { description: "登录成功，返回 JWT Token" } },
        },
      },
      "/api/auth/verify": {
        get: { tags: ["认证"], summary: "验证 Token", responses: { "200": { description: "Token 有效" } } },
      },
      "/api/auth/change-password": {
        post: { tags: ["认证"], summary: "修改密码", requestBody: { content: { "application/json": { schema: { type: "object", properties: { oldPassword: { type: "string" }, newPassword: { type: "string" } } } } } }, responses: { "200": { description: "密码修改成功" } } },
      },

      // ===== 笔记本 =====
      "/api/notebooks": {
        get: { tags: ["笔记本"], summary: "获取笔记本列表（树形结构）", responses: { "200": { description: "笔记本列表", content: { "application/json": { schema: { type: "array", items: { $ref: "#/components/schemas/Notebook" } } } } } } },
        post: { tags: ["笔记本"], summary: "创建笔记本", requestBody: { content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" }, parentId: { type: "string" }, icon: { type: "string" }, color: { type: "string" } }, required: ["name"] } } } }, responses: { "201": { description: "创建成功" } } },
      },
      "/api/notebooks/{id}": {
        put: { tags: ["笔记本"], summary: "更新笔记本", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "更新成功" } } },
        delete: { tags: ["笔记本"], summary: "删除笔记本", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "删除成功" } } },
      },

      // ===== 笔记 =====
      "/api/notes": {
        get: { tags: ["笔记"], summary: "获取笔记列表", parameters: [{ name: "notebookId", in: "query", schema: { type: "string" } }, { name: "isFavorite", in: "query", schema: { type: "string" } }, { name: "isTrashed", in: "query", schema: { type: "string" } }, { name: "search", in: "query", schema: { type: "string" } }], responses: { "200": { description: "笔记列表" } } },
        post: { tags: ["笔记"], summary: "创建笔记", requestBody: { content: { "application/json": { schema: { type: "object", properties: { notebookId: { type: "string" }, title: { type: "string" }, content: { type: "string" }, contentText: { type: "string" }, contentFormat: { type: "string", enum: ["tiptap-json", "markdown", "html", "plaintext"], default: "tiptap-json" } }, required: ["notebookId"] } } } }, responses: { "201": { description: "创建成功" } } },
      },
      "/api/notes/{id}": {
        get: { tags: ["笔记"], summary: "获取笔记详情", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "笔记详情", content: { "application/json": { schema: { $ref: "#/components/schemas/Note" } } } } } },
        put: { tags: ["笔记"], summary: "更新笔记", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], requestBody: { content: { "application/json": { schema: { type: "object", properties: { title: { type: "string" }, content: { type: "string" }, contentText: { type: "string" }, contentFormat: { type: "string", enum: ["tiptap-json", "markdown", "html", "plaintext"] }, version: { type: "integer", description: "内容类更新必须携带当前笔记 version" }, baseTitle: { type: "string", description: "只改标题时可选：改之前看到的标题。服务器上的标题和格式仍是这一份时，version 过期也会写入；带正文时不生效。调用方手里若留有旧正文，之后不能拿返回的新 version 去提交它" } } } } } }, responses: { "200": { description: "更新成功" }, "409": { description: "VERSION_CONFLICT：笔记已被更新，返回 currentVersion" } } },
        delete: { tags: ["笔记"], summary: "永久删除回收站笔记（旧入口）", deprecated: true, description: "普通删除使用 PUT isTrashed=1。活动笔记返回 409 NOTE_NOT_TRASHED；不会自动软删。", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "删除成功" }, "403": { description: "无管理权限或笔记已锁定" }, "409": { description: "NOTE_NOT_TRASHED：请先移入回收站" } } },
      },
      "/api/notes/{id}/permanent": {
        delete: { tags: ["笔记"], summary: "永久删除已在回收站的笔记", description: "需要管理权限。活动笔记返回 NOTE_NOT_TRASHED，正文、历史、附件保持原样。", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "删除成功" }, "403": { description: "无管理权限或笔记已锁定" }, "409": { description: "NOTE_NOT_TRASHED：请先移入回收站" } } },
      },

      // ===== 标签 =====
      "/api/tags": {
        get: { tags: ["标签"], summary: "获取标签列表", responses: { "200": { description: "标签列表" } } },
        post: { tags: ["标签"], summary: "创建标签", responses: { "201": { description: "创建成功" } } },
      },

      // ===== 任务 =====
      "/api/tasks": {
        get: { tags: ["任务"], summary: "获取任务列表", responses: { "200": { description: "任务列表" } } },
        post: {
          tags: ["任务"], summary: "创建任务",
          description: "需要重试时带上 requestId：没收到响应就用同一个值重发，已经创建过会返回原任务，不会重复创建。",
          parameters: [{ name: "workspaceId", in: "query", schema: { type: "string" }, description: "团队空间；省略或 personal 为个人空间。API Token 只支持个人空间" }],
          requestBody: { content: { "application/json": { schema: { type: "object", required: ["title"], properties: {
            title: { type: "string" },
            description: { type: "string" },
            startDate: { type: "string", nullable: true, description: "本地日期 YYYY-MM-DD" },
            dueDate: { type: "string", nullable: true, description: "本地日期 YYYY-MM-DD，不能早于 startDate" },
            parentId: { type: "string", nullable: true, description: "父任务，须在同一空间" },
            projectId: { type: "string", nullable: true },
            priority: { type: "integer", enum: [1, 2, 3], description: "1=低 2=中 3=高" },
            sortOrder: { type: "integer", description: "同级任务里的顺序，小的在前，默认 0" },
            requestId: { type: "string", format: "uuid", description: "客户端生成的 UUID，创建后就是任务 id" },
          } } } } },
          responses: {
            "201": { description: "创建成功" },
            "200": { description: "同一 requestId 已创建过，返回原任务" },
            "400": { description: "字段无效" },
            "403": { description: "无权访问该空间，或该空间已关闭任务功能" },
            "409": { description: "REQUEST_ID_CONFLICT：requestId 已被其他人或其他空间使用；TASK_DELETED：该任务已删除；TASK_ARCHIVED：父任务已归档" },
          },
        },
      },
      "/api/tasks/stats/summary": {
        get: { tags: ["任务"], summary: "任务统计", responses: { "200": { description: "统计数据" } } },
      },
      "/api/tasks/{id}/toggle": {
        patch: { tags: ["任务"], summary: "切换任务完成状态", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "状态已切换" } } },
      },
      "/api/tasks/{id}": {
        put: {
          tags: ["任务"], summary: "更新任务",
          description: "只修改请求体中出现的字段，不能修改所属空间；已归档任务需先恢复。API Token 需要 tasks:write，只能修改本人个人任务，不能关联工作区或笔记。",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: { content: { "application/json": { schema: { type: "object", properties: {
            title: { type: "string" },
            description: { type: "string" },
            dueDate: { type: "string", nullable: true, description: "本地日期 YYYY-MM-DD，null 清除" },
            dueAt: { type: "string", nullable: true, description: "本地截止时间 YYYY-MM-DDTHH:mm，不带时区，null 清除" },
            priority: { type: "integer", enum: [1, 2, 3], description: "1=低 2=中 3=高" },
            status: { type: "string", enum: ["todo", "doing", "blocked", "done"], description: "done 同时标记完成" },
            isCompleted: { type: "integer", enum: [0, 1] },
            parentId: { type: "string", nullable: true },
            projectId: { type: "string", nullable: true },
          } } } } },
          responses: { "200": { description: "{ task, generatedTask }：更新后的任务；循环任务完成时附带新生成的下一次" }, "400": { description: "字段无效" }, "403": { description: "无权修改该任务" }, "404": { description: "任务不存在" }, "409": { description: "TASK_ARCHIVED：请先恢复已归档任务" } },
        },
        delete: {
          tags: ["任务"], summary: "永久删除任务及其全部子任务",
          description: "任务没有回收站，删除后只保留同步墓碑，无法恢复。mode=series 删除整个循环系列；mode=single 删除未完成的循环任务时可能按规则生成下一次。请求体带 expectedRevision 时按删除预览校验，预览后任务树有任何变化都整体拒绝。API Token 需要 tasks:write，只能删除本人个人任务（限定笔记本的 Token 同样适用），且必须先调用删除预览，再提交 expectedRevision 与 confirmation=DELETE_TASK。",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "mode", in: "query", schema: { type: "string", enum: ["single", "series"], default: "single" } },
          ],
          requestBody: { required: false, content: { "application/json": { schema: { type: "object", properties: {
            expectedRevision: { type: "string", description: "删除预览返回的 revision；API Token 必填" },
            confirmation: { type: "string", enum: ["DELETE_TASK"], description: "API Token 必填" },
          } } } } },
          responses: { "200": { description: "{ success, affected, ids }：实际删除的任务数和 ID" }, "400": { description: "mode 无效" }, "403": { description: "无权操作部分任务，或 Token 无权访问该任务" }, "404": { description: "任务不存在" }, "409": { description: "MCP_PREVIEW_REQUIRED / MCP_CONFIRMATION_REQUIRED：Token 未提交预览或确认；TASK_DELETION_CONFLICT：预览后任务已变化，请重新预览" } },
        },
      },
      "/api/tasks/{id}/deletion-preview": {
        get: {
          tags: ["任务"], summary: "预览删除任务",
          description: "列出删除会移除的全部任务（含各级子任务；mode=series 含整个循环系列）和 revision，不修改数据。API Token 需要 tasks:read，只能预览本人个人任务。",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "mode", in: "query", schema: { type: "string", enum: ["single", "series"], default: "single" } },
          ],
          responses: { "200": { description: "{ taskId, mode, affected, revision, mayGenerateNextOccurrence, tasks }" }, "400": { description: "mode 无效" }, "403": { description: "无权操作部分任务" }, "404": { description: "任务不存在" } },
        },
      },
      "/api/tasks/batch": {
        post: {
          tags: ["任务"], summary: "批量完成或删除任务",
          description: "只处理前 100 个 ID 中当前用户有权管理的任务；删除会连同子任务永久删除，无法恢复。API Token 不能调用此接口，请逐个使用删除预览和 DELETE /api/tasks/{id}。",
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: {
            ids: { type: "array", items: { type: "string" } },
            action: { type: "string", enum: ["complete", "delete"] },
          }, required: ["ids", "action"] } } } },
          responses: { "200": { description: "{ success, affected, generatedCount? }" }, "400": { description: "ids 为空或 action 无效" }, "403": { description: "没有可管理的任务，或使用了 API Token" }, "409": { description: "TASK_ARCHIVED：批量完成包含已归档任务" } },
        },
      },

      // ===== 思维导图 =====
      "/api/mindmaps": {
        get: { tags: ["思维导图"], summary: "获取导图列表", responses: { "200": { description: "导图列表" } } },
        post: { tags: ["思维导图"], summary: "创建导图", responses: { "201": { description: "创建成功" } } },
      },

      // ===== 搜索 =====
      "/api/search": {
        get: {
          tags: ["搜索"],
          summary: "全文搜索笔记",
          description: "默认返回最靠前的 100 条；传 listPageSize 后按页返回全部命中。目录、收藏和标签条件同时生效，在分页之前收窄；带任一条件时只返回笔记，不含脑图。",
          parameters: [
            { name: "q", in: "query", required: true, schema: { type: "string" } },
            { name: "workspaceId", in: "query", schema: { type: "string" }, description: "团队空间 ID；不传为个人空间" },
            { name: "treeParentId", in: "query", schema: { type: "string" }, description: "只搜索该目录及其子目录；root 表示整个目录树" },
            { name: "notebookId", in: "query", schema: { type: "string" }, description: "只搜索该笔记本及其子笔记本；同时传 treeParentId 时忽略" },
            { name: "isFavorite", in: "query", schema: { type: "string", enum: ["1"] }, description: "只搜索当前用户收藏的笔记" },
            { name: "tagIds", in: "query", schema: { type: "string" }, description: "逗号分隔的标签 ID，笔记须带有全部标签" },
            { name: "matchField", in: "query", schema: { type: "string", enum: ["title", "content"] }, description: "只看标题命中，或只看正文、标签、附件命中" },
            { name: "sortBy", in: "query", schema: { type: "string", enum: ["updatedAt"] }, description: "按修改时间从新到旧排列；不传时按相关度" },
            { name: "pinnedFirst", in: "query", schema: { type: "string", enum: ["1"] }, description: "置顶的笔记排在最前" },
            { name: "listPageSize", in: "query", schema: { type: "integer", minimum: 1, maximum: 500 }, description: "每页条数；传入后响应改为 { items, nextCursor }" },
            { name: "pageAfter", in: "query", schema: { type: "string" }, description: "上一页返回的 nextCursor；翻页期间内容有变动时，同一篇可能再次出现，按 id 去重即可" },
          ],
          responses: { "200": { description: "搜索结果数组；分页时为 { items, nextCursor }，nextCursor 为 null 表示没有更多" }, "400": { description: "分页参数无效" }, "403": { description: "无权访问该工作区" } },
        },
      },

      // ===== AI =====
      "/api/ai/chat": {
        post: { tags: ["AI"], summary: "AI 写作助手（SSE 流式）", requestBody: { content: { "application/json": { schema: { type: "object", properties: { action: { type: "string" }, text: { type: "string" }, customPrompt: { type: "string" } } } } } }, responses: { "200": { description: "SSE 流式响应" } } },
      },
      "/api/ai/ask": {
        post: { tags: ["AI"], summary: "知识库问答（SSE 流式）", requestBody: { content: { "application/json": { schema: { type: "object", properties: { question: { type: "string" } } } } } }, responses: { "200": { description: "SSE 流式响应" } } },
      },
      "/api/ai/settings": {
        get: { tags: ["AI"], summary: "获取 AI 设置", responses: { "200": { description: "AI 配置" } } },
        put: { tags: ["AI"], summary: "更新 AI 设置", responses: { "200": { description: "更新成功" } } },
      },
      "/api/ai/models": {
        get: { tags: ["AI"], summary: "获取可用模型列表", responses: { "200": { description: "模型列表" } } },
      },
      "/api/ai/knowledge-stats": {
        get: { tags: ["AI"], summary: "知识库统计", responses: { "200": { description: "统计数据" } } },
      },

      // ===== 插件 =====
      "/api/plugins": {
        get: { tags: ["插件"], summary: "获取已加载插件列表", responses: { "200": { description: "插件列表", content: { "application/json": { schema: { type: "array", items: { $ref: "#/components/schemas/Plugin" } } } } } } },
      },
      "/api/plugins/reload": {
        post: { tags: ["插件"], summary: "重新扫描加载插件", responses: { "200": { description: "加载结果" } } },
      },
      "/api/plugins/{name}/execute": {
        post: { tags: ["插件"], summary: "执行指定插件", parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "执行结果" } } },
      },

      // ===== Webhook =====
      "/api/webhooks": {
        get: { tags: ["Webhook"], summary: "获取 Webhook 列表", responses: { "200": { description: "Webhook 列表", content: { "application/json": { schema: { type: "array", items: { $ref: "#/components/schemas/Webhook" } } } } } } },
        post: { tags: ["Webhook"], summary: "创建 Webhook", requestBody: { content: { "application/json": { schema: { type: "object", properties: { url: { type: "string" }, events: { type: "array", items: { type: "string" } }, description: { type: "string" } }, required: ["url"] } } } }, responses: { "201": { description: "创建成功" } } },
      },
      "/api/webhooks/{id}": {
        put: { tags: ["Webhook"], summary: "更新 Webhook", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "更新成功" } } },
        delete: { tags: ["Webhook"], summary: "删除 Webhook", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "删除成功" } } },
      },
      "/api/webhooks/{id}/test": {
        post: { tags: ["Webhook"], summary: "发送测试事件", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "测试事件已发送" } } },
      },
      "/api/webhooks/{id}/deliveries": {
        get: { tags: ["Webhook"], summary: "查看投递日志", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "投递日志列表" } } },
      },

      // ===== 审计 =====
      "/api/audit": {
        get: { tags: ["审计日志"], summary: "查询审计日志", parameters: [{ name: "category", in: "query", schema: { type: "string" } }, { name: "level", in: "query", schema: { type: "string" } }, { name: "dateFrom", in: "query", schema: { type: "string" } }, { name: "dateTo", in: "query", schema: { type: "string" } }, { name: "limit", in: "query", schema: { type: "integer" } }], responses: { "200": { description: "审计日志", content: { "application/json": { schema: { type: "object", properties: { logs: { type: "array", items: { $ref: "#/components/schemas/AuditLog" } }, total: { type: "integer" } } } } } } } },
      },
      "/api/audit/stats": {
        get: { tags: ["审计日志"], summary: "审计统计", responses: { "200": { description: "统计数据" } } },
      },

      // ===== 备份 =====
      "/api/backups": {
        get: { tags: ["备份恢复"], summary: "列出备份", responses: { "200": { description: "备份列表", content: { "application/json": { schema: { type: "array", items: { $ref: "#/components/schemas/BackupInfo" } } } } } } },
        post: { tags: ["备份恢复"], summary: "创建备份", requestBody: { content: { "application/json": { schema: { type: "object", properties: { type: { type: "string", enum: ["full", "db-only"] }, description: { type: "string" } } } } } }, responses: { "201": { description: "备份信息" } } },
      },
      "/api/backups/{filename}/download": {
        get: { tags: ["备份恢复"], summary: "下载备份文件", parameters: [{ name: "filename", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "备份文件" } } },
      },
      "/api/backups/{filename}/restore": {
        post: { tags: ["备份恢复"], summary: "从备份恢复", parameters: [{ name: "filename", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "恢复结果" } } },
      },

      // ===== 导出 =====
      "/api/export/markdown-package/jobs": {
        post: { tags: ["导出"], summary: "创建 Markdown 包导出作业", requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["notes"], properties: { notes: { type: "array", items: { type: "object", required: ["id", "markdown"], properties: { id: { type: "string" }, title: { type: "string" }, markdown: { type: "string", description: "客户端准备的 Markdown 正文，不是 content 字段" } } } } } } } } }, responses: { "202": { description: "作业已创建；查询状态，ready 后下载并校验产物" } } },
      },
      "/api/export/markdown-package/jobs/{id}": {
        get: { tags: ["导出"], summary: "查询 Markdown 导出作业状态", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "作业状态及 ready 时的 downloadToken" }, "404": { description: "作业不存在或无权访问" } } },
      },
      "/api/export/download/{token}": {
        get: { tags: ["导出"], summary: "使用下载能力令牌读取导出文件", parameters: [{ name: "token", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "实际导出字节；下载成功不代表重新导入已验证" }, "404": { description: "下载令牌不存在或已失效" } } },
      },

      // ===== 附件 / 文件 =====
      "/api/attachments": {
        post: {
          tags: ["附件"],
          summary: "上传并绑定到指定笔记的附件",
          description: "复用 Web 编辑器上传入口。请求必须是 multipart/form-data，file 和 noteId 均必填；后端会校验当前用户对 noteId 的 write 权限。",
          requestBody: {
            required: true,
            content: {
              "multipart/form-data": {
                schema: {
                  type: "object",
                  properties: {
                    file: { type: "string", format: "binary" },
                    noteId: { type: "string", description: "目标笔记 ID" },
                  },
                  required: ["file", "noteId"],
                },
              },
            },
          },
          responses: {
            "201": { description: "上传成功", content: { "application/json": { schema: { $ref: "#/components/schemas/AttachmentUploadResponse" } } } },
            "200": { description: "去重命中时返回已存在附件的新绑定记录", content: { "application/json": { schema: { $ref: "#/components/schemas/AttachmentUploadResponse" } } } },
            "400": { description: "multipart body 或 noteId 不合法", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
            "403": { description: "无权向该笔记上传附件" },
          },
        },
      },
      "/api/attachments/{id}": {
        get: {
          tags: ["附件"],
          summary: "下载或内联预览附件",
          description: "该下载 handler 挂在 JWT 中间件之前，以支持浏览器原生 <img src>。私有部署可结合签名 URL 或不可枚举 UUID 使用。",
          security: [],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "download", in: "query", schema: { type: "string", enum: ["1"] }, description: "强制下载" },
            { name: "proxy", in: "query", schema: { type: "string", enum: ["1"] }, description: "跳过 S3 直链，使用服务器中转" },
            { name: "inline", in: "query", schema: { type: "string", enum: ["1"] }, description: "非图片附件内联预览" },
            { name: "w", in: "query", schema: { type: "integer" }, description: "图片缩略图宽度" },
          ],
          responses: {
            "200": { description: "附件二进制内容" },
            "302": { description: "按管理员设置，预览、播放或下载原件时跳转到 60 秒有效的 S3 预签名链接" },
            "404": { description: "附件不存在或物理文件缺失" },
          },
        },
        delete: {
          tags: ["附件"],
          summary: "删除单个附件",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": { description: "删除成功" },
            "403": { description: "无权删除该附件" },
            "404": { description: "附件不存在" },
          },
        },
      },
      "/api/files": {
        get: {
          tags: ["文件"],
          summary: "列出文件管理中的附件",
          parameters: [
            { name: "category", in: "query", schema: { type: "string", enum: ["all", "image", "file"], default: "all" } },
            { name: "filter", in: "query", schema: { type: "string", enum: ["unreferenced", "myUploads"] } },
            { name: "myUploadsRef", in: "query", schema: { type: "string", enum: ["referenced", "unreferenced"] } },
            { name: "mime", in: "query", schema: { type: "string" } },
            { name: "notebookId", in: "query", schema: { type: "string" } },
            { name: "noteId", in: "query", schema: { type: "string" }, description: "只返回被该笔记引用过的附件" },
            { name: "folderId", in: "query", schema: { type: "string" }, description: "附件文件夹 ID；__unarchived 表示未归档" },
            { name: "q", in: "query", schema: { type: "string" } },
            { name: "sort", in: "query", schema: { type: "string", enum: ["name_asc", "name_desc", "size_asc", "size_desc", "created_asc", "created_desc"] } },
            { name: "page", in: "query", schema: { type: "integer", default: 1, minimum: 1 } },
            { name: "pageSize", in: "query", schema: { type: "integer", default: 50, minimum: 1, maximum: 200 } },
            { name: "workspaceId", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": { description: "文件列表", content: { "application/json": { schema: { $ref: "#/components/schemas/FileListResponse" } } } },
          },
        },
      },
      "/api/files/stats": {
        get: {
          tags: ["文件"],
          summary: "获取文件统计",
          parameters: [{ name: "workspaceId", in: "query", schema: { type: "string" } }],
          responses: { "200": { description: "文件统计", content: { "application/json": { schema: { $ref: "#/components/schemas/FileStats" } } } } },
        },
      },
      "/api/files/{id}": {
        get: {
          tags: ["文件"],
          summary: "获取文件详情和反向引用",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": { description: "文件详情", content: { "application/json": { schema: { $ref: "#/components/schemas/FileItem" } } } },
            "404": { description: "文件不存在" },
          },
        },
        patch: {
          tags: ["文件"],
          summary: "重命名文件",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: { content: { "application/json": { schema: { type: "object", properties: { filename: { type: "string" } }, required: ["filename"] } } } },
          responses: { "200": { description: "重命名成功" }, "400": { description: "文件名不合法" }, "403": { description: "无权重命名" } },
        },
        delete: {
          tags: ["文件"],
          summary: "删除文件",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "删除成功" }, "403": { description: "无权删除" }, "404": { description: "文件不存在" } },
        },
      },
      "/api/files/upload": {
        post: {
          tags: ["文件"],
          summary: "上传未绑定笔记的文件",
          description: "文件管理页上传入口。后端会创建或复用隐藏的“文件管理（自动）/未归档文件”占位笔记来满足附件外键。",
          parameters: [{ name: "workspaceId", in: "query", schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: {
              "multipart/form-data": {
                schema: {
                  type: "object",
                  properties: {
                    file: { type: "string", format: "binary" },
                    folderId: { type: "string", description: "附件文件夹 ID，可选" },
                  },
                  required: ["file"],
                },
              },
            },
          },
          responses: {
            "201": { description: "上传成功", content: { "application/json": { schema: { $ref: "#/components/schemas/AttachmentUploadResponse" } } } },
            "200": { description: "去重命中", content: { "application/json": { schema: { $ref: "#/components/schemas/AttachmentUploadResponse" } } } },
          },
        },
      },
      "/api/files/batch-delete": {
        post: {
          tags: ["文件"],
          summary: "批量删除文件",
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { ids: { type: "array", items: { type: "string" }, maxItems: 200 } },
                  required: ["ids"],
                },
              },
            },
          },
          responses: { "200": { description: "批量删除结果" }, "400": { description: "ids 不合法" } },
        },
      },

      // ===== Attachment Storage =====
      "/api/attachments/_storage/status": {
        get: {
          tags: ["Attachment Storage"],
          summary: "Get attachment storage status and migration summary",
          responses: { "200": { description: "Attachment storage status", content: { "application/json": { schema: { $ref: "#/components/schemas/AttachmentStorageStatus" } } } } },
        },
      },
      "/api/attachments/_storage/config": {
        get: {
          tags: ["Attachment Storage"],
          summary: "Get object storage config",
          responses: { "200": { description: "Object storage config", content: { "application/json": { schema: { $ref: "#/components/schemas/AttachmentStorageConfig" } } } } },
        },
        put: {
          tags: ["Attachment Storage"],
          summary: "Save object storage config (admin sudo required)",
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    enabled: { type: "boolean" },
                    directDownload: { type: "boolean", default: false },
                    directPreview: { type: "boolean", default: false },
                    customDomain: { type: "string", description: "Optional custom domain base URL for direct download/preview links (without bucket segment)." },
                    customDomainPublic: { type: "boolean", default: false, description: "When true with customDomain set, direct links omit S3 SigV4 query parameters (for public/CDN custom domains)." },
                    endpoint: { type: "string" },
                    region: { type: "string", default: "auto" },
                    bucket: { type: "string" },
                    accessKeyId: { type: "string" },
                    secretAccessKey: { type: "string", description: "Leave empty to keep the saved secret." },
                    prefix: { type: "string" },
                  },
                  required: ["enabled"],
                },
              },
            },
          },
          responses: { "200": { description: "Saved object storage config", content: { "application/json": { schema: { $ref: "#/components/schemas/AttachmentStorageConfig" } } } } },
        },
        delete: {
          tags: ["Attachment Storage"],
          summary: "Delete saved object storage config and return to env/default source (admin sudo required)",
          responses: { "200": { description: "Effective config after deletion", content: { "application/json": { schema: { $ref: "#/components/schemas/AttachmentStorageConfig" } } } } },
        },
      },
      "/api/attachments/_storage/test": {
        post: {
          tags: ["Attachment Storage"],
          summary: "Test current object storage config (admin sudo required)",
          responses: { "200": { description: "Test result", content: { "application/json": { schema: { type: "object", properties: { ok: { type: "boolean" }, error: { type: "string" } } } } } } },
        },
      },
      "/api/attachments/_storage/remote-check": {
        get: {
          tags: ["Attachment Storage"],
          summary: "Sample-check whether DB attachment paths exist in remote object storage",
          parameters: [{ name: "limit", in: "query", schema: { type: "integer", default: 50, minimum: 1, maximum: 200 } }],
          responses: { "200": { description: "Remote check result", content: { "application/json": { schema: { $ref: "#/components/schemas/AttachmentRemoteStorageCheck" } } } } },
        },
      },

      // ===== 分享 =====
      "/api/shares": {
        get: { tags: ["分享"], summary: "获取分享列表", responses: { "200": { description: "分享列表" } } },
        post: { tags: ["分享"], summary: "创建分享链接", responses: { "201": { description: "分享信息" } } },
      },

      // ===== 系统 =====
      "/api/health": {
        get: { tags: ["系统"], summary: "健康检查", security: [], responses: { "200": { description: "服务状态" } } },
      },
      "/api/settings": {
        get: { tags: ["系统"], summary: "获取系统设置", security: [], responses: { "200": { description: "设置信息" } } },
        put: { tags: ["系统"], summary: "更新系统设置", responses: { "200": { description: "更新成功" } } },
      },
      "/api/me": {
        get: { tags: ["系统"], summary: "获取当前登录用户信息", responses: { "200": { description: "用户信息" } } },
      },
      "/api/openapi.json": {
        get: { tags: ["系统"], summary: "获取 OpenAPI 规范", security: [], responses: { "200": { description: "OpenAPI JSON" } } },
      },
    },
    tags: [
      { name: "迁移", description: "NMF v1 migration preparation, human approval and recoverable background jobs" },
      { name: "认证", description: "用户认证管理" },
      { name: "笔记本", description: "笔记本 CRUD" },
      { name: "笔记", description: "笔记 CRUD（含收藏、置顶、回收站）" },
      { name: "标签", description: "标签管理" },
      { name: "任务", description: "待办任务管理" },
      { name: "思维导图", description: "思维导图管理" },
      { name: "搜索", description: "全文搜索" },
      { name: "AI", description: "AI 写作助手与知识库问答" },
      { name: "插件", description: "插件管理与执行" },
      { name: "Webhook", description: "Webhook 事件推送" },
      { name: "审计日志", description: "操作审计日志" },
      { name: "备份恢复", description: "数据备份与恢复" },
      { name: "导出", description: "笔记导出" },
      { name: "附件", description: "附件上传、下载与删除" },
      { name: "文件", description: "文件管理列表、详情、上传、重命名和删除" },
      { name: "Attachment Storage", description: "Local attachment and S3-compatible object storage management" },
      { name: "分享", description: "笔记分享" },
      { name: "系统", description: "系统设置与健康检查" },
    ],
  };
}
