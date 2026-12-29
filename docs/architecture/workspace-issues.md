# 工作区议题 V1（#756）

## 数据与生命周期

SQLite v114 新建 `workspace_issues`、`workspace_issue_comments`、`workspace_issue_events`、`notifications`。1.7.0 正式运行时仅使用 SQLite，独立数据库试点留在历史开发分支。

议题编号在工作区内唯一；SQLite 使用立即事务完成编号分配、议题写入和通知写入。评论和状态改变同样与通知一起提交，通知写入失败会回滚业务操作。重复关闭或重开不会重复产生事件或通知。

关闭仅改变状态，不删除讨论。关闭时间、操作者保存在议题行，历次关闭和重开保存在事件表。评论预留 `parentId` 并校验同一议题，V1 以平铺时间线呈现。删除自己的评论会把子回复的 `parentId` 置空，保留子回复。

工作区物理删除级联清理议题、评论、事件和通知；用户删除保留其他成员的讨论并将作者置空；关联笔记删除把关联置空。整库备份使用项目既有的全表枚举与整库恢复机制，自动包含新表。

## 内部接口

所有端点在主服务的 JWT 鉴权之后挂载。V1 未定义公共 API Token scope，API Token 请求明确拒绝，不开放 SDK。

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/workspace-issues?workspaceId=…&status=all/open/closed&q=…&related=all/me` | ACL 校验后的工作区列表、搜索/本人参与组合过滤、筛选总数、当前创建权限、已生效条件 |
| `POST /api/workspace-issues` | 创建，正文含 `workspaceId/title/content/relatedNoteId` |
| `GET /api/workspace-issues/:id` | 详情、关联笔记及当前操作权限 |
| `PATCH /api/workspace-issues/:id` | 修改正文、关联或 `status=open/closed` |
| `GET /api/workspace-issues/:id/activity` | 评论与状态事件时间线 |
| `POST /api/workspace-issues/:id/comments` | 回复，可含同议题 `parentId` |
| `PATCH/DELETE /api/workspace-issues/:id/comments/:commentId` | 编辑或删除自己的回复 |
| `GET /api/notifications?unread=true/false&workspace=…&direct=true/false` | 本人可见通知，过滤后的总数和未读数，全局未读数、可见工作区选项；`workspace=personal` 表示无工作区 |
| `POST /api/notifications/:id/read` | 本人单条通知已读，幂等 |
| `POST /api/notifications/read-all` | 本人当前可见通知全部已读 |
| `POST /api/notifications/read-filtered?workspace=…&direct=true/false` | 仅标记本人当前可见且符合筛选的通知；独立路径防止旧服务端忽略参数后意外全读 |

列表、时间线、通知支持 `limit`（默认 30，上限 100）和非负 `offset`。标题最多 200 字符，正文 100000 字符，回复 20000 字符。前端 Markdown 不启用原始 HTML。

权限以现有 workspace role 为准；每次通知读取和标记已读都重新检查收件人成员身份与资源存在性。笔记关联要求同工作区、未在回收站且可读，详情与列表按读者的笔记 ACL、当前工作区及实际请求的有效目录解锁令牌再次脱敏。搜索只查询议题自身标题、正文和编号，不包含可能隐藏的关联笔记标题。本人参与筛选使用登录身份，不接受指定其他用户。通知筛选与已读修改均以已有可见性检查为前提，不能通过伪造工作区参数取得历史通知。

## 前端

`/issues` 和 `/issues/:id` 复用 `appPathNavigation`，支持 Web、Electron file 路径和 Capacitor 路径；议题导航及服务器地址推断保留反向代理部署前缀。议题详情可通过资源 ID 解析工作区；通知导航先切换工作区再打开资源。手动切换工作区清理草稿并返回议题列表，过期响应不会覆盖新工作区状态。

通知中心在 AppLayout 中挂载一次，快捷栏和侧栏只负责打开它，避免移动抽屉与桌面快捷栏重复轮询。它使用现有 `useVisibleViewport` 避让键盘；议题编辑区域也按实际可见底边限制高度。议题写操作复用现有 HTTP 鉴权、超时和原生 HTTP 机制，但明确跳过离线写队列。

回归覆盖：角色与工作区隔离、创建/回复通知排除自身、关闭重开历史、评论所有权、已读隔离、移除成员、分页、并发编号、关联笔记、通知失败回滚、删除清理、过期请求、输入保留与键盘高度。

## 1.7.0 议题工作流（SQLite v179）

迁移 v179 只添加列、索引、外键、清理触发器和独立工作流事件表。不改变历史议题编号、正文、回复及原有关闭/重开状态。旧客户端继续读写 status=open/closed，open 保持「全部未关闭」的语义。新客户端使用 workflowState=open/in_progress/closed；处理中/退回事件独立保留，关闭与重开使用旧事件表。新版存在性由列表 workflow 标志和详情 canEditWorkflow 控制，旧服务器不展示不能保存的计划控件。

- 优先级 low/normal/high/urgent；截止日为合法日历日期 YYYY-MM-DD 或 null。
- 负责人仅限当前工作区有效成员；editor/admin/owner 可指派，原作者可维护自己的计划但不能替他人指派。具备评论权限的负责人可推进状态。成员删除、账号禁用和用户删除清除负责人，读取再次校验成员关系。
- 关联待办仅引用现有 tasks.id，不复制待办、不改变待办归属、完成状态或原有权限。任务模块被禁用、已归档、被移动到其它工作区或已删除时均不返回标题或 ID；移动或删除会清除引用，模块恢复不改变原关系。议题编辑隐藏引用时不误清已有关系。打开任务前再次向任务 API 验证同空间，复用已有任务导航。
- 新筛选：status=in_progress、priority=all/low/normal/high/urgent、assignment=all/me/unassigned；与 q 和 related 组合在分页之前生效。related=me 也包括当前指派。
- GET /api/workspace-issues/workflow-options?workspaceId=... 返回有效成员（可指派角色）和同空间非归档待办简要信息；未授权成员不能读取。API Token 仍禁止访问。
- 指派通知在同一业务事务中写入，不向自己发送，重复同一负责人不会重复通知。删除预览统计新增的工作流事件。
- 仍为在线协作功能，不伪造离线保存成功；老版本无法打开较新数据库时遵循既有数据库升级保护。真实 Android/Windows/macOS 客户端需单独验收。
