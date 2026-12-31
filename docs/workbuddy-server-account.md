# WorkBuddy 服务端账号授权（可选）

网页不需要 Nowen 设备配对码。通过 WorkBuddy 官方登录网页完成一次账号授权，
同一实例上的同一 Nowen 用户即可在浏览器、远程服务模式桌面端及远程连接的手机上使用。
设备关机不影响常开的服务端，但本机部署的服务关机后自然不可用。纯离线桌面不调用远程服务。

- 默认关闭，普通 Docker/NAS/Cloudflare 部署不变；Cloudflare Worker 不能启动原生 CLI。
- 用户在设置 → AI 助手 → WorkBuddy 账号登录，点击登录，在新页面完成官方账号确认。
  原窗口等待登录完成后启用；若刷新页面，可点击「启用」。登录后可选择当前账户官方返回的模型，模型配置在同一 Nowen 账号的各端共享，默认自动；退出后全端停止并清除选择。
- 运行器必须独立于数据服务，使用官方 Linux 相应架构的 WorkBuddy CLI bundle（`bin/codebuddy`
  和 `dist/codebuddy-lite-wb.mjs`），不迁移桌面登录令牌。不保证 CodeBuddy 国际站及国内 WorkBuddy
  的模型、额度或账号互通；必须以官方实际登录和模型测试为准。
- 运行器只处理文本，不挂载 Nowen 数据库、附件、Docker Socket、宿主机 HOME 或其他 CLI 用户配置，
  仅保留独立的逐用户账号目录。网关绑定回环且密码保护，外部客户端不直接接触 CLI 网关。
  只接受 Nowen 服务端凭据及固定身份，不代理 shell/files/PTY；不自动切换供应商。
- 主应用的授权选择按 Nowen 用户保存，不包含供应商令牌。明确退出 WorkBuddy 将撤销所选模式，
  独立账号目录由运行器移除；若运行器离线需恢复后再次注销以完成远端凭证清理。

## Docker/NAS 自部署（待真实 Linux 容器验收）

1. 先在源码仓库执行 `npm run build:backend`。
2. 确认官方 WorkBuddy Linux CLI bundle 与设备架构兼容；配置 `WORKBUDDY_CLI_DIR` 到该目录。
3. 配置长度至少 32 的随机 `NOWEN_WORKBUDDY_RUNNER_TOKEN`，仅存服务端，不提交 Git。
4. `docker compose -f docker-compose.yml -f docker-compose.build.yml -f docker-compose.workbuddy.yml up -d --build`。
   两个容器应在同一私有实例网络；不对外发布 37921。
5. 打开网页，为自己的 Nowen 账号完成官方登录，再从另一台设备用同一账号连接同一实例。

参考腾讯官方 [Daemon 模式](https://cloud.tencent.com/document/product/1831/137052)、
[CLI 安装和登录](https://cloud.tencent.com/document/product/1831/137000)，
[HTTP API](https://cloud.tencent.com/document/product/1831/137064)。官方账号登录接口随版本变化，
必须验证实际发行包；不应暴露完整 WorkBuddy HTTP Gateway、终端或文件端点。
