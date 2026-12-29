# 团队用户组动态权限（v177）

- 工作区资源以服务器 SQLite ACL 为权威：新增独立 `knowledge_tree_group_acl(nodeId, groupId, rolePreset)`；不再将用户组复制为多条直接用户 ACL。
- 历史已展开的个人直接 ACL 不能无损辨别来源，迁移**不修改它们**；管理员可在权限面板核查后明确清除。没有数据重写或历史授权猜测。
- 成员进入组即获得组授权，离开组立即撤销组的贡献；相同节点的直接规则优先，多组取最强预设，近节点优先于远祖先，显式 deny 优先于同深度 allow。其他独立授权及上级规则保留。
- 清除组授权/删除组不自动开放原 restricted 目录，管理员可用既有继承开关明确恢复。退出工作区自动清理组籍，重新入职不会复活旧的组授权。资源改变工作区时清除旧组 ACL，且查询同时要求业务资源、树和组属于同一工作区。
- 每次 API 服务端重新解析当前成员与权限；目录批量预取和 shared-with-me 查询使用相同语义。实时协作服务发送和写入时继续走原有逐笔记权限解析。Sync V2 将组规则和参与授权的组员纳入访问指纹并主动通知，断线后按现有 replan 流程处理。
- 原始历史直接 ACL 保持已有兼容语义，升级不会自动扩大或收缩历史授权。旧客户端仍能调用批量 grant API，但不会展示新增独立组规则；建议所有端同步升级。桌面本地同步副本不能创建/修改组规则，请走服务端在线管理；原有粗粒度只读 scope 不因新增用户组而自动放宽。
- 未在线的设备已下载内容不能由服务端凭空擦除。本轮不承诺离线端即时撤权，不清空未确认队列或用户缓存；需专项验证真 Android/桌面重联时权限指纹、缓存和离线稿恢复。真实多端仍待核验；1.7.0 正式运行时仅使用 SQLite `getDb()`。
- DCC-006 回归覆盖真实请求、数据库、成员关系、直接和拒绝规则、继承、批量列表、访问指纹与通知，不以 UI 伪造通过。


### Realtime permission reauthorization (SQLite)

After a committed workspace-group membership, policy, or direct ACL change, the
WebSocket hub rechecks existing subscribed note rooms against the same current
REST ACL resolver. No-read rooms are released from both the note and Yjs
registries immediately and stop receiving updates/presence; a downgrade to
read/comment keeps authorized reads but rejects writes and clears editing
presence. Workspace membership removal separately evicts the workspace room;
intentionally independent shared note ACLs remain valid (the same semantics as
the REST permission resolver). Send-time authorization also protects against a
missed notice. A permission frame contains only a previously subscribed note ID
and effective permission, never note content.

The client immediately applies an authoritative permission frame to the active
editor and Yjs provider. Revocation stops collaborative upload retries, does not
ACK or delete pending operations, and retains IndexedDB drafts. A later grant
is probed using a new join/snapshot before any retained text may be uploaded.
Disconnected clients cannot prove revocation or grant; existing local content and
pending drafts are not wiped. Existing servers without the permission frame
continue paced legacy retries and server-side checks. Collection refreshes after
permission changes use the current workspace or refresh the shared tree.
Native/desktop replica fingerprint reconciliation is still authoritative for
persisted offline scope material; no claim of physically erasing previously
downloaded content or revoking a disconnected device instantaneously.
