<!-- 此文件由 scripts/generate-plugin-host-api.mjs 生成，请勿手动修改。 -->
# Host API 合同

合同版本：6

固定预算：IPC 消息 2097152 字节，Host Call 参数 262144 字节，Host Call 结果 1048576 字节。

| 方法 | 起始 API | 权限 | Runtime | 平台 | 参数上限 | 结果上限 |
| --- | --- | --- | --- | --- | ---: | ---: |
| `ai.chat` | V2 | `ai:invoke` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `attachments.get` | V1 | `attachments:read` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `attachments.inspect` | V3 | `attachments:read` | `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `attachments.list` | V1 | `attachments:read` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `capture.importUrl` | V2 | `capture:write` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `data.delete` | V3 | `plugin-storage:write` | `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `data.export` | V3 | `plugin-storage:read` | `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `data.get` | V3 | `plugin-storage:read` | `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `data.import` | V3 | `plugin-storage:write` | `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `data.migrate` | V3 | `plugin-storage:write` | `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `data.put` | V3 | `plugin-storage:write` | `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `data.query` | V3 | `plugin-storage:read` | `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `data.restore` | V3 | `plugin-storage:write` | `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `diary.create` | V1 | `diary:write` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `diary.get` | V1 | `diary:read` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `diary.list` | V1 | `diary:read` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `external.fetch` | V1 | `external:fetch` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `mindmaps.create` | V1 | `mindmaps:write` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `mindmaps.get` | V1 | `mindmaps:read` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `mindmaps.list` | V1 | `mindmaps:read` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `mindmaps.update` | V1 | `mindmaps:write` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `notebooks.create` | V1 | `notebooks:write` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `notebooks.get` | V1 | `notebooks:read` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `notebooks.list` | V1 | `notebooks:read` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `notes.create` | V1 | `notes:write` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `notes.get` | V1 | `notes:read` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `notes.inspect` | V3 | `notes:read` | `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `notes.list` | V1 | `notes:read` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `notes.update` | V1 | `notes:write` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `runtime.capabilities` | V1 | 无 | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `secrets.crypt` | V2 | `secrets:use` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `secrets.digest` | V2 | `secrets:use` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `settings.get` | V2 | 无 | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `storage.delete` | V1 | `plugin-storage:write` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `storage.get` | V1 | `plugin-storage:read` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `storage.set` | V1 | `plugin-storage:write` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `tags.addToNote` | V1 | `tags:write` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `tags.create` | V1 | `tags:write` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `tags.list` | V1 | `tags:read` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `tags.removeFromNote` | V1 | `tags:write` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `tasks.create` | V1 | `tasks:write` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `tasks.get` | V1 | `tasks:read` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `tasks.inspect` | V3 | `tasks:read` | `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `tasks.list` | V1 | `tasks:read` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |
| `tasks.update` | V1 | `tasks:write` | `node-action`, `sandbox-js` | `server`, `desktop-full` | 262144 | 1048576 |

说明：`progress` 是运行时事件，不是 Broker Host Call。R1 不开放 `attachments:write`；`secrets:use` 仅允许 Host 代注入已声明 Connection。
