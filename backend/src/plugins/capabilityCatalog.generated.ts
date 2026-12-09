// 此文件由 scripts/generate-plugin-host-api.mjs 根据 packages/nowen-plugin-sdk/host-api-contract.json, packages/nowen-plugin-sdk/contribution-contract.json, packages/nowen-plugin-sdk/error-code-contract.json 生成，请勿手动修改。
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

export const EXTENSION_CAPABILITY_CATALOG_DIGEST = "82a699bd840091ff2692c5d8cb24b527e5a49c50d1f09befa74bb6eca16ae10f" as const;
export const EXTENSION_CAPABILITY_CATALOG = deepFreeze({
  "catalogVersion": 1,
  "hostApi": {
    "contractVersion": 6,
    "budgets": {
      "ipcMessageBytes": 2097152,
      "hostCallArgsBytes": 262144,
      "hostCallResultBytes": 1048576
    },
    "platforms": [
      {
        "id": "android",
        "kind": "ui",
        "description": "Android UI"
      },
      {
        "id": "desktop",
        "kind": "ui",
        "description": "Electron desktop UI"
      },
      {
        "id": "desktop-full",
        "kind": "runtime",
        "description": "Desktop runtime with full host services"
      },
      {
        "id": "ios",
        "kind": "ui",
        "description": "iOS UI"
      },
      {
        "id": "server",
        "kind": "runtime",
        "description": "Self-hosted/server runtime"
      },
      {
        "id": "web",
        "kind": "ui",
        "description": "Browser UI"
      }
    ],
    "permissions": [
      {
        "id": "ai:invoke",
        "description": "Invoke the user configured AI model through the host",
        "risk": "network"
      },
      {
        "id": "attachments:read",
        "description": "Read attachment metadata visible to the invoking user",
        "risk": "data-read"
      },
      {
        "id": "attachments:write",
        "description": "Create or update attachments as the invoking user",
        "risk": "data-write"
      },
      {
        "id": "capture:write",
        "description": "Import a public HTTPS article and images into an accessible notebook",
        "risk": "data-write"
      },
      {
        "id": "diary:read",
        "description": "Read diary entries visible to the invoking user",
        "risk": "sensitive-read"
      },
      {
        "id": "diary:write",
        "description": "Create diary entries",
        "risk": "sensitive-write"
      },
      {
        "id": "editor:write",
        "description": "Read and modify active editor content and side panels",
        "risk": "data-write"
      },
      {
        "id": "external:fetch",
        "description": "Make host-brokered network requests to declared hosts",
        "risk": "network"
      },
      {
        "id": "mindmaps:read",
        "description": "Read mind map documents",
        "risk": "data-read"
      },
      {
        "id": "mindmaps:write",
        "description": "Create or update mind maps",
        "risk": "data-write"
      },
      {
        "id": "notebooks:read",
        "description": "Read notebook metadata",
        "risk": "data-read"
      },
      {
        "id": "notebooks:write",
        "description": "Create or update notebook structure",
        "risk": "data-write"
      },
      {
        "id": "notes:read",
        "description": "Read notes visible to the invoking user",
        "risk": "data-read"
      },
      {
        "id": "notes:write",
        "description": "Create or update notes as the invoking user",
        "risk": "data-write"
      },
      {
        "id": "plugin-storage:read",
        "description": "Read this extension's scoped storage",
        "risk": "extension-storage"
      },
      {
        "id": "plugin-storage:write",
        "description": "Write this extension's scoped storage",
        "risk": "extension-storage"
      },
      {
        "id": "secrets:use",
        "description": "Use declared connection secrets for brokered requests and cryptographic operations",
        "risk": "secret-use"
      },
      {
        "id": "tags:read",
        "description": "Read tag metadata",
        "risk": "data-read"
      },
      {
        "id": "tags:write",
        "description": "Create tags and change note-tag membership",
        "risk": "data-write"
      },
      {
        "id": "tasks:read",
        "description": "Read tasks visible to the invoking user",
        "risk": "data-read"
      },
      {
        "id": "tasks:write",
        "description": "Create or update tasks",
        "risk": "data-write"
      }
    ],
    "combinationPermissions": [
      "secrets:use"
    ],
    "templates": {
      "extensionId": "<publisher>.<extension>",
      "contributionId": "<pluginId>/<contributionId>",
      "v21EngineRange": ">=1.6.0",
      "declarativeRuntime": "declarative"
    },
    "methods": [
      {
        "method": "ai.chat",
        "sinceApiVersion": 2,
        "permission": "ai:invoke",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {
          "type": "object"
        },
        "examples": [
          {
            "input": {
              "messages": [
                {
                  "role": "user",
                  "content": "Hello"
                }
              ]
            }
          }
        ],
        "sdkSignature": "chat(input: { messages: Array<{ role: \"system\" | \"user\" | \"assistant\"; content: string }>; temperature?: number; maxTokens?: number; timeoutMs?: number }): Promise<{ text: string }>;"
      },
      {
        "method": "attachments.get",
        "sinceApiVersion": 1,
        "permission": "attachments:read",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "attachmentId": "attachment-id"
            }
          }
        ],
        "sdkSignature": "get(input: { attachmentId: string }): Promise<Attachment>;"
      },
      {
        "method": "attachments.inspect",
        "sinceApiVersion": 3,
        "permission": "attachments:read",
        "runtimes": [
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object",
          "properties": {
            "id": {
              "type": "string"
            }
          },
          "required": [
            "id"
          ],
          "additionalProperties": false
        },
        "outputSchema": {
          "type": "object"
        },
        "examples": [
          {
            "input": {
              "id": "selected-resource-id"
            }
          }
        ],
        "sdkSignature": "inspect(input: { id: string }): Promise<Record<string, unknown>>;"
      },
      {
        "method": "attachments.list",
        "sinceApiVersion": 1,
        "permission": "attachments:read",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "limit": 50
            }
          }
        ],
        "sdkSignature": "list(input?: { limit?: number }): Promise<Attachment[]>;"
      },
      {
        "method": "capture.importUrl",
        "sinceApiVersion": 2,
        "permission": "capture:write",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {}
          }
        ],
        "sdkSignature": "importUrl(input: { url: string; notebookId: string; tags?: string[]; comment?: string }): Promise<{ id: string; title: string; imagesImported: number; imagesSkipped: number }>;"
      },
      {
        "method": "data.delete",
        "sinceApiVersion": 3,
        "permission": "plugin-storage:write",
        "runtimes": [
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {}
          }
        ],
        "sdkSignature": "delete(input: { collection: string; id: string; schemaVersion: number; expectedRevision: number }): Promise<{ success: true }>;"
      },
      {
        "method": "data.export",
        "sinceApiVersion": 3,
        "permission": "plugin-storage:read",
        "runtimes": [
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {}
          }
        ],
        "sdkSignature": "export(): Promise<{ format: 1; pluginId: string; digest: string; entries: Array<{ key: string; value: unknown }> }>;"
      },
      {
        "method": "data.get",
        "sinceApiVersion": 3,
        "permission": "plugin-storage:read",
        "runtimes": [
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {}
          }
        ],
        "sdkSignature": "get(input: { collection: string; id: string }): Promise<{ schemaVersion: number; revision: number; item: { id: string; value: Record<string, unknown>; revision: number; updatedAt: string } | null }>;"
      },
      {
        "method": "data.import",
        "sinceApiVersion": 3,
        "permission": "plugin-storage:write",
        "runtimes": [
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {}
          }
        ],
        "sdkSignature": "import(input: { expectedDigest: string; snapshot: { format: 1; pluginId: string; digest: string; entries: Array<{ key: string; value: unknown }> } }): Promise<{ success: true; digest: string }>;"
      },
      {
        "method": "data.migrate",
        "sinceApiVersion": 3,
        "permission": "plugin-storage:write",
        "runtimes": [
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {}
          }
        ],
        "sdkSignature": "migrate(input: { collection: string; expectedRevision: number; fromVersion: number; toVersion: number; defaults: Record<string, unknown> }): Promise<{ schemaVersion: number; revision: number; total: number; items: unknown[] }>;"
      },
      {
        "method": "data.put",
        "sinceApiVersion": 3,
        "permission": "plugin-storage:write",
        "runtimes": [
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {}
          }
        ],
        "sdkSignature": "put(input: { collection: string; id: string; value: Record<string, unknown>; schemaVersion: number; expectedRevision: number }): Promise<{ id: string; value: Record<string, unknown>; revision: number; updatedAt: string }>;"
      },
      {
        "method": "data.query",
        "sinceApiVersion": 3,
        "permission": "plugin-storage:read",
        "runtimes": [
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {}
          }
        ],
        "sdkSignature": "query(input: { collection: string; where?: Record<string, string | number | boolean | null>; orderBy?: string; descending?: boolean; offset?: number; limit?: number }): Promise<{ schemaVersion: number; revision: number; total: number; items: Array<{ id: string; value: Record<string, unknown>; revision: number; updatedAt: string }> }>;"
      },
      {
        "method": "data.restore",
        "sinceApiVersion": 3,
        "permission": "plugin-storage:write",
        "runtimes": [
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {}
          }
        ],
        "sdkSignature": "restore(input: { collection: string; expectedRevision: number }): Promise<{ schemaVersion: number; revision: number; total: number; items: unknown[] }>;"
      },
      {
        "method": "diary.create",
        "sinceApiVersion": 1,
        "permission": "diary:write",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "contentText": "Today..."
            }
          }
        ],
        "sdkSignature": "create(input: { workspaceId?: string | null; contentText: string; mood?: string; createdAt?: string }): Promise<{ id: string }>;"
      },
      {
        "method": "diary.get",
        "sinceApiVersion": 1,
        "permission": "diary:read",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "diaryId": "diary-id"
            }
          }
        ],
        "sdkSignature": "get(input: { diaryId: string }): Promise<DiaryEntry>;"
      },
      {
        "method": "diary.list",
        "sinceApiVersion": 1,
        "permission": "diary:read",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "limit": 30
            }
          }
        ],
        "sdkSignature": "list(input?: { limit?: number }): Promise<DiaryEntry[]>;"
      },
      {
        "method": "external.fetch",
        "sinceApiVersion": 1,
        "permission": "external:fetch",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "url": "https://api.example.com/data",
              "method": "GET"
            }
          }
        ],
        "sdkSignature": "fetch(input: { url: string; method?: string; headers?: Record<string, string>; body?: unknown; connection?: string }): Promise<{ status: number; ok: boolean; headers: { \"content-type\": string | null }; body: string }>;"
      },
      {
        "method": "mindmaps.create",
        "sinceApiVersion": 1,
        "permission": "mindmaps:write",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "title": "Architecture"
            }
          }
        ],
        "sdkSignature": "create(input: { workspaceId?: string | null; title?: string; data?: unknown }): Promise<{ id: string }>;"
      },
      {
        "method": "mindmaps.get",
        "sinceApiVersion": 1,
        "permission": "mindmaps:read",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "mindmapId": "mindmap-id"
            }
          }
        ],
        "sdkSignature": "get(input: { mindmapId: string }): Promise<Mindmap>;"
      },
      {
        "method": "mindmaps.list",
        "sinceApiVersion": 1,
        "permission": "mindmaps:read",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "limit": 50
            }
          }
        ],
        "sdkSignature": "list(input?: { limit?: number }): Promise<Mindmap[]>;"
      },
      {
        "method": "mindmaps.update",
        "sinceApiVersion": 1,
        "permission": "mindmaps:write",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "mindmapId": "mindmap-id",
              "title": "Updated"
            }
          }
        ],
        "sdkSignature": "update(input: { mindmapId: string; title?: string; data?: unknown }): Promise<{ id: string }>;"
      },
      {
        "method": "notebooks.create",
        "sinceApiVersion": 1,
        "permission": "notebooks:write",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "name": "Research"
            }
          }
        ],
        "sdkSignature": "create(input: { name: string; workspaceId?: string | null; parentId?: string | null; icon?: string; color?: string | null }): Promise<{ id: string }>;"
      },
      {
        "method": "notebooks.get",
        "sinceApiVersion": 1,
        "permission": "notebooks:read",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "notebookId": "notebook-id"
            }
          }
        ],
        "sdkSignature": "get(input: { notebookId: string }): Promise<Notebook | null>;"
      },
      {
        "method": "notebooks.list",
        "sinceApiVersion": 1,
        "permission": "notebooks:read",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {}
          }
        ],
        "sdkSignature": "list(): Promise<Notebook[]>;"
      },
      {
        "method": "notes.create",
        "sinceApiVersion": 1,
        "permission": "notes:write",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "notebookId": "notebook-id",
              "title": "New note"
            }
          }
        ],
        "sdkSignature": "create(input: { notebookId: string; title?: string; content?: string; contentFormat?: \"markdown\" | \"html\" | \"tiptap-json\" }): Promise<{ id: string; version?: number }>;"
      },
      {
        "method": "notes.get",
        "sinceApiVersion": 1,
        "permission": "notes:read",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "noteId": "note-id"
            }
          }
        ],
        "sdkSignature": "get(input: { noteId: string }): Promise<Note | null>;"
      },
      {
        "method": "notes.inspect",
        "sinceApiVersion": 3,
        "permission": "notes:read",
        "runtimes": [
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object",
          "properties": {
            "id": {
              "type": "string"
            }
          },
          "required": [
            "id"
          ],
          "additionalProperties": false
        },
        "outputSchema": {
          "type": "object"
        },
        "examples": [
          {
            "input": {
              "id": "selected-resource-id"
            }
          }
        ],
        "sdkSignature": "inspect(input: { id: string }): Promise<Record<string, unknown>>;"
      },
      {
        "method": "notes.list",
        "sinceApiVersion": 1,
        "permission": "notes:read",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "limit": 50
            }
          }
        ],
        "sdkSignature": "list(input?: { limit?: number }): Promise<NoteSummary[]>;"
      },
      {
        "method": "notes.update",
        "sinceApiVersion": 1,
        "permission": "notes:write",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "noteId": "note-id",
              "title": "Updated"
            }
          }
        ],
        "sdkSignature": "update(input: { noteId: string; title?: string; content?: string; contentFormat?: \"markdown\" | \"html\" | \"tiptap-json\" }): Promise<{ id: string; version: number }>;"
      },
      {
        "method": "runtime.capabilities",
        "sinceApiVersion": 1,
        "permission": null,
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {}
          }
        ],
        "sdkSignature": "capabilities(): Promise<RuntimeCapabilities>;"
      },
      {
        "method": "secrets.crypt",
        "sinceApiVersion": 2,
        "permission": "secrets:use",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {}
          }
        ],
        "sdkSignature": "crypt(input: { connection: string; operation: \"encrypt\" | \"decrypt\"; data: string }): Promise<string>;"
      },
      {
        "method": "secrets.digest",
        "sinceApiVersion": 2,
        "permission": "secrets:use",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {}
          }
        ],
        "sdkSignature": "digest(input: { connection: string; algorithm: \"sha1\" | \"sha256\"; parts: string[]; sort?: boolean }): Promise<string>;"
      },
      {
        "method": "settings.get",
        "sinceApiVersion": 2,
        "permission": null,
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {}
          }
        ],
        "sdkSignature": "get(): Promise<Record<string, unknown>>;"
      },
      {
        "method": "storage.delete",
        "sinceApiVersion": 1,
        "permission": "plugin-storage:write",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "key": "preferences"
            }
          }
        ],
        "sdkSignature": "delete(input: { key: string; scopeType?: \"user\" | \"workspace\"; scopeId?: string }): Promise<{ success: true }>;"
      },
      {
        "method": "storage.get",
        "sinceApiVersion": 1,
        "permission": "plugin-storage:read",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "key": "preferences"
            }
          }
        ],
        "sdkSignature": "get(input: { key: string; scopeType?: \"user\" | \"workspace\"; scopeId?: string }): Promise<unknown>;"
      },
      {
        "method": "storage.set",
        "sinceApiVersion": 1,
        "permission": "plugin-storage:write",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "key": "preferences",
              "value": {
                "enabled": true
              }
            }
          }
        ],
        "sdkSignature": "set(input: { key: string; value: unknown; scopeType?: \"user\" | \"workspace\"; scopeId?: string }): Promise<{ success: true }>;"
      },
      {
        "method": "tags.addToNote",
        "sinceApiVersion": 1,
        "permission": "tags:write",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "noteId": "note-id",
              "tagId": "tag-id"
            }
          }
        ],
        "sdkSignature": "addToNote(input: { noteId: string; tagId: string }): Promise<{ success: true }>;"
      },
      {
        "method": "tags.create",
        "sinceApiVersion": 1,
        "permission": "tags:write",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "name": "AI"
            }
          }
        ],
        "sdkSignature": "create(input: { name: string; color?: string; workspaceId?: string | null }): Promise<{ id: string }>;"
      },
      {
        "method": "tags.list",
        "sinceApiVersion": 1,
        "permission": "tags:read",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {}
          }
        ],
        "sdkSignature": "list(): Promise<Tag[]>;"
      },
      {
        "method": "tags.removeFromNote",
        "sinceApiVersion": 1,
        "permission": "tags:write",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "noteId": "note-id",
              "tagId": "tag-id"
            }
          }
        ],
        "sdkSignature": "removeFromNote(input: { noteId: string; tagId: string }): Promise<{ success: true }>;"
      },
      {
        "method": "tasks.create",
        "sinceApiVersion": 1,
        "permission": "tasks:write",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "title": "Review spec"
            }
          }
        ],
        "sdkSignature": "create(input: { title: string; workspaceId?: string | null; description?: string; priority?: number; dueDate?: string | null; noteId?: string | null }): Promise<{ id: string }>;"
      },
      {
        "method": "tasks.get",
        "sinceApiVersion": 1,
        "permission": "tasks:read",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "taskId": "task-id"
            }
          }
        ],
        "sdkSignature": "get(input: { taskId: string }): Promise<Task>;"
      },
      {
        "method": "tasks.inspect",
        "sinceApiVersion": 3,
        "permission": "tasks:read",
        "runtimes": [
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object",
          "properties": {
            "id": {
              "type": "string"
            }
          },
          "required": [
            "id"
          ],
          "additionalProperties": false
        },
        "outputSchema": {
          "type": "object"
        },
        "examples": [
          {
            "input": {
              "id": "selected-resource-id"
            }
          }
        ],
        "sdkSignature": "inspect(input: { id: string }): Promise<Record<string, unknown>>;"
      },
      {
        "method": "tasks.list",
        "sinceApiVersion": 1,
        "permission": "tasks:read",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "limit": 50
            }
          }
        ],
        "sdkSignature": "list(input?: { limit?: number }): Promise<Task[]>;"
      },
      {
        "method": "tasks.update",
        "sinceApiVersion": 1,
        "permission": "tasks:write",
        "runtimes": [
          "node-action",
          "sandbox-js"
        ],
        "platforms": [
          "server",
          "desktop-full"
        ],
        "maxArgsBytes": 262144,
        "maxResultBytes": 1048576,
        "inputSchema": {
          "type": "object"
        },
        "outputSchema": {},
        "examples": [
          {
            "input": {
              "taskId": "task-id",
              "isCompleted": true
            }
          }
        ],
        "sdkSignature": "update(input: { taskId: string; title?: string; description?: string; isCompleted?: boolean; priority?: number; dueDate?: string | null }): Promise<{ id: string }>;"
      }
    ]
  },
  "contributions": {
    "contractVersion": 5,
    "namespaceTemplate": "<pluginId>/<contributionId>",
    "runtimes": [
      "declarative",
      "sandbox-js",
      "node-action"
    ],
    "types": [
      {
        "id": "automationTemplates",
        "since": "2.0",
        "runtimes": [
          "declarative",
          "sandbox-js",
          "node-action"
        ],
        "declarative": true,
        "description": "Static automation templates installed by explicit user action"
      },
      {
        "id": "commands",
        "since": "2.0",
        "runtimes": [
          "sandbox-js",
          "node-action"
        ],
        "declarative": false,
        "description": "Command palette and host command registrations"
      },
      {
        "id": "editorActions",
        "since": "2.2",
        "runtimes": [
          "sandbox-js",
          "node-action"
        ],
        "declarative": false,
        "description": "Host-rendered editor actions (slash menu, selection bubble, editor toolbar) that run a declared command or prompt and return bounded Markdown text"
      },
      {
        "id": "inboundWebhooks",
        "since": "2.0",
        "runtimes": [
          "sandbox-js",
          "node-action"
        ],
        "declarative": false,
        "description": "Host-owned capability-token HTTP callbacks with bounded requests and responses"
      },
      {
        "id": "menus",
        "since": "2.0",
        "runtimes": [
          "sandbox-js",
          "node-action"
        ],
        "declarative": false,
        "description": "Host-owned menu placements referencing declared commands"
      },
      {
        "id": "noteTemplates",
        "since": "2.1",
        "runtimes": [
          "declarative",
          "sandbox-js",
          "node-action"
        ],
        "declarative": true,
        "description": "Static note templates rendered/imported by the host"
      },
      {
        "id": "noteThemes",
        "since": "2.1",
        "runtimes": [
          "declarative",
          "sandbox-js",
          "node-action"
        ],
        "declarative": true,
        "description": "Safe note-scoped visual themes rendered by the host without changing app chrome"
      },
      {
        "id": "promptPacks",
        "since": "2.1",
        "runtimes": [
          "declarative",
          "sandbox-js",
          "node-action"
        ],
        "declarative": true,
        "description": "Static prompt packs with explicit variable schemas"
      },
      {
        "id": "settings",
        "since": "2.0",
        "runtimes": [
          "declarative",
          "sandbox-js",
          "node-action"
        ],
        "declarative": true,
        "description": "Host-rendered extension settings"
      },
      {
        "id": "uiComponents",
        "since": "2.1",
        "runtimes": [
          "declarative",
          "sandbox-js",
          "node-action"
        ],
        "declarative": true,
        "description": "Host-rendered UI actions placed in user-controlled extension slots"
      }
    ],
    "noteTheme": {
      "schemaVersion": 1,
      "bases": [
        "nowen.default"
      ],
      "editableTokens": [
        "surface",
        "text",
        "heading",
        "muted",
        "border",
        "accent",
        "accentHover",
        "inlineCodeBackground",
        "inlineCodeText",
        "preBackground",
        "preText",
        "quoteBorder",
        "quoteText",
        "softBackground",
        "tableStripe",
        "markBackground",
        "selection",
        "contentMaxWidth",
        "lineHeight"
      ],
      "maxThemesPerPlugin": 20
    },
    "noteTemplate": {
      "schemaVersion": 1,
      "maxTemplatesPerPlugin": 100,
      "maxBodyBytes": 262144
    },
    "promptPack": {
      "schemaVersion": 1,
      "maxPromptsPerPlugin": 100,
      "maxPromptBytes": 65536
    },
    "uiComponent": {
      "schemaVersion": 1,
      "kinds": [
        "action"
      ],
      "slots": [
        "floating-layer"
      ],
      "actions": [
        "navigation.open"
      ],
      "maxComponentsPerPlugin": 50
    },
    "editorAction": {
      "schemaVersion": 1,
      "placements": [
        "editor.slash",
        "editor.selection",
        "editor.toolbar.actions"
      ],
      "editors": [
        "tiptap",
        "markdown"
      ],
      "selectionModes": [
        "none",
        "text",
        "optional-text"
      ],
      "resultModes": [
        "none",
        "insert",
        "replace-selection",
        "open-preview"
      ],
      "icons": [
        "sparkles",
        "wand",
        "quote",
        "list",
        "case",
        "template",
        "translate",
        "summary",
        "text"
      ],
      "maxActionsPerPlugin": 30,
      "maxInputBytes": 32768,
      "maxResultBytes": 65536
    }
  },
  "errors": {
    "contractVersion": 2,
    "errors": [
      {
        "code": "CAPTURE_EXTRACTION_FAILED",
        "category": "validation",
        "retryable": false,
        "description": "No readable HTML article was found"
      },
      {
        "code": "CAPTURE_FETCH_FAILED",
        "category": "network",
        "retryable": true,
        "description": "Public article capture failed at the network layer"
      },
      {
        "code": "CAPTURE_TOO_LARGE",
        "category": "budget",
        "retryable": false,
        "description": "Capture exceeds the article content budget"
      },
      {
        "code": "CAPTURE_URL_DENIED",
        "category": "network",
        "retryable": false,
        "description": "Capture URL is invalid or resolves to a non-public address"
      },
      {
        "code": "EXTERNAL_FETCH_DENIED",
        "category": "network",
        "retryable": false,
        "description": "Destination is outside the declared network allowlist"
      },
      {
        "code": "EXTERNAL_FETCH_DNS_ERROR",
        "category": "network",
        "retryable": true,
        "description": "External fetch DNS resolution failed"
      },
      {
        "code": "EXTERNAL_FETCH_INVALID_REDIRECT",
        "category": "network",
        "retryable": false,
        "description": "External fetch redirect target is invalid or unsafe"
      },
      {
        "code": "EXTERNAL_FETCH_INVALID_URL",
        "category": "network",
        "retryable": false,
        "description": "External fetch URL is invalid or unsafe"
      },
      {
        "code": "EXTERNAL_FETCH_NETWORK_ERROR",
        "category": "network",
        "retryable": true,
        "description": "External fetch failed at the network layer"
      },
      {
        "code": "EXTERNAL_FETCH_REDIRECT_LIMIT",
        "category": "network",
        "retryable": false,
        "description": "External fetch exceeded the redirect limit"
      },
      {
        "code": "EXTERNAL_FETCH_RESPONSE_TOO_LARGE",
        "category": "budget",
        "retryable": false,
        "description": "External fetch response exceeds the configured budget"
      },
      {
        "code": "EXTERNAL_FETCH_TIMEOUT",
        "category": "network",
        "retryable": true,
        "description": "External fetch exceeded its deadline"
      },
      {
        "code": "HOST_ARGS_TOO_LARGE",
        "category": "budget",
        "retryable": false,
        "description": "Host API arguments exceed the budget"
      },
      {
        "code": "HOST_METHOD_NOT_FOUND",
        "category": "contract",
        "retryable": false,
        "description": "Requested Host API method does not exist"
      },
      {
        "code": "HOST_METHOD_UNSUPPORTED",
        "category": "contract",
        "retryable": false,
        "description": "Host API method is not supported by this API/runtime"
      },
      {
        "code": "HOST_RESULT_TOO_LARGE",
        "category": "budget",
        "retryable": false,
        "description": "Host API result exceeds the budget"
      },
      {
        "code": "INVALID_ARGUMENT",
        "category": "validation",
        "retryable": false,
        "description": "Input does not satisfy the method contract"
      },
      {
        "code": "NETWORK_UNAVAILABLE",
        "category": "network",
        "retryable": true,
        "description": "Network is currently unavailable"
      },
      {
        "code": "PLUGIN_ACTION_MISMATCH",
        "category": "contract",
        "retryable": false,
        "description": "Runtime actions do not match the manifest contract"
      },
      {
        "code": "PLUGIN_CANCELLED",
        "category": "runtime",
        "retryable": false,
        "description": "Execution was cancelled"
      },
      {
        "code": "PLUGIN_CONTRIBUTION_INVALID",
        "category": "validation",
        "retryable": false,
        "description": "A declarative contribution failed validation"
      },
      {
        "code": "PLUGIN_DATA_BACKUP_MISSING",
        "category": "validation",
        "retryable": false,
        "description": "No collection migration snapshot is available"
      },
      {
        "code": "PLUGIN_DATA_CONFLICT",
        "category": "validation",
        "retryable": false,
        "description": "Record, schema or snapshot changed; reload before retrying"
      },
      {
        "code": "PLUGIN_DATA_DISABLED",
        "category": "validation",
        "retryable": false,
        "description": "Structured plugin data is disabled"
      },
      {
        "code": "PLUGIN_DATA_INVALID",
        "category": "validation",
        "retryable": false,
        "description": "Invalid structured data input"
      },
      {
        "code": "PLUGIN_DATA_QUOTA_EXCEEDED",
        "category": "validation",
        "retryable": false,
        "description": "Plugin data capacity or record budget exceeded"
      },
      {
        "code": "PLUGIN_DECLARATIVE_NOT_EXECUTABLE",
        "category": "runtime",
        "retryable": false,
        "description": "Declarative extensions cannot execute actions"
      },
      {
        "code": "PLUGIN_EDITOR_ACTIONS_DISABLED",
        "category": "feature-gate",
        "retryable": false,
        "description": "Editor actions are disabled by the host"
      },
      {
        "code": "PLUGIN_EDITOR_ACTION_BUSY",
        "category": "budget",
        "retryable": true,
        "description": "Too many editor actions are running for this user"
      },
      {
        "code": "PLUGIN_EDITOR_ACTION_INVALID_RESULT",
        "category": "contract",
        "retryable": false,
        "description": "The editor action returned an invalid or oversized result"
      },
      {
        "code": "PLUGIN_EDITOR_ACTION_NOT_FOUND",
        "category": "resource",
        "retryable": false,
        "description": "The editor action is not declared by an enabled plugin"
      },
      {
        "code": "PLUGIN_EDITOR_ACTION_UNSUPPORTED",
        "category": "contract",
        "retryable": false,
        "description": "The editor action does not support this editor or selection"
      },
      {
        "code": "PLUGIN_EDITOR_AI_FAILED",
        "category": "runtime",
        "retryable": true,
        "description": "The AI model request for a prompt editor action failed"
      },
      {
        "code": "PLUGIN_EDITOR_AI_NOT_CONFIGURED",
        "category": "feature-gate",
        "retryable": false,
        "description": "Prompt editor actions need an enabled and configured AI model"
      },
      {
        "code": "PLUGIN_EDITOR_NOTE_FORBIDDEN",
        "category": "permission",
        "retryable": false,
        "description": "The current user cannot run this editor action on the note"
      },
      {
        "code": "PLUGIN_EDITOR_NOTE_PROTECTED",
        "category": "permission",
        "retryable": false,
        "description": "Locked, encrypted or password-protected content is never sent to editor actions"
      },
      {
        "code": "PLUGIN_ERROR",
        "category": "runtime",
        "retryable": false,
        "description": "Unclassified extension failure"
      },
      {
        "code": "PLUGIN_PERMISSION_DENIED",
        "category": "permission",
        "retryable": false,
        "description": "Declared permission is not granted"
      },
      {
        "code": "PLUGIN_PREFLIGHT_FAILED",
        "category": "lifecycle",
        "retryable": false,
        "description": "Extension preflight failed"
      },
      {
        "code": "PLUGIN_TIMEOUT",
        "category": "runtime",
        "retryable": true,
        "description": "Extension execution exceeded its deadline"
      },
      {
        "code": "PLUGIN_UI_FEATURE_DISABLED",
        "category": "feature-gate",
        "retryable": false,
        "description": "UI contributions are disabled by the host"
      },
      {
        "code": "PLUGIN_V21_FEATURE_DISABLED",
        "category": "feature-gate",
        "retryable": false,
        "description": "V2.1 capability is disabled by the host"
      },
      {
        "code": "RESOURCE_FORBIDDEN",
        "category": "permission",
        "retryable": false,
        "description": "Invoker cannot access the requested resource"
      },
      {
        "code": "RESOURCE_NOT_FOUND",
        "category": "resource",
        "retryable": false,
        "description": "Requested resource does not exist"
      }
    ]
  },
  "digest": "82a699bd840091ff2692c5d8cb24b527e5a49c50d1f09befa74bb6eca16ae10f"
} as const);
