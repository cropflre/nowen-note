# WorkBuddy 服务端账号授权（可选）

网页不需要 Nowen 设备配对码。通过 WorkBuddy 官方登录网页完成一次账号授权，
同一实例上的同一 Nowen 用户即可在浏览器、远程服务模式桌面端及远程连接的手机上使用。
设备关机不影响常开的服务端，但本机部署的服务关机后自然不可用。纯离线桌面不调用远程服务。

- 默认关闭，普通 Docker/NAS/Cloudflare 部署不变；Cloudflare Worker 不能启动原生 CLI。
- 用户在设置 → AI 助手 → WorkBuddy 账号登录，点击登录，在新页面完成官方账号确认。
  原窗口等待登录完成后启用；若刷新页面，可点击「启用」。登录后可选择当前账户官方返回的模型，模型配置在同一 Nowen 账号的各端共享，默认自动；退出后全端停止并清除选择。
- 同一个 Nowen 容器内的独立进程使用官方 Linux 相应架构的 WorkBuddy CLI bundle（`bin/codebuddy`
  和 `dist/codebuddy-lite-wb.mjs`），不迁移桌面登录令牌。不保证 CodeBuddy 国际站及国内 WorkBuddy
  的模型、额度或账号互通；必须以官方实际登录和模型测试为准。
- 运行器以独立非 root 用户处理文本，默认无法进入存放数据库、附件和备份的 `/app`。请勿挂载 Docker Socket、宿主机 HOME 或其他敏感目录。
  仅保留独立的逐用户账号目录。网关绑定回环且密码保护，外部客户端不直接接触 CLI 网关。
  只接受 Nowen 服务端凭据及固定身份，不代理 shell/files/PTY；不自动切换供应商。
- 主应用的授权选择按 Nowen 用户保存，不包含供应商令牌。明确退出 WorkBuddy 将撤销所选模式，
  独立账号目录由运行器移除；若运行器离线需恢复后再次注销以完成远端凭证清理。

## Docker/NAS 单容器部署

在服务器上准备与架构匹配的官方 Linux WorkBuddy CLI 完整目录，确保容器内 UID 1001 可读取该目录、执行 `bin/codebuddy`。将 `WORKBUDDY_CLI_DIR` 设为该目录的绝对路径，目录将只读挂载。首次从旧版独立运行器迁移时，先停用旧服务并保留原卷，新版使用独立账号卷 `nowen-workbuddy-local`，需重新登录。

在源码目录使用原 Compose 项目名和数据卷构建并启动。

```sh
docker compose -f docker-compose.yml -f docker-compose.workbuddy.yml up -d --build nowen-note
```

如需同时启用[豆包 CLI](doubao-server-account.md)，可合并三个配置文件，仍只启动一个 Nowen 容器。

```sh
docker compose -f docker-compose.yml -f docker-compose.workbuddy.yml -f docker-compose.doubao.yml up -d --build nowen-note
```

本地镜像为 `nowen-note:ai-local`，升级时重新构建。进程共享容器网络和资源，使用独立系统用户和账号目录。临时服务凭据由主进程自动生成，无需手工配置密钥或开放额外端口。真实 Linux 发行包的网页授权、模型和额度需用本人账号验证。

参考腾讯官方 [Daemon 模式](https://cloud.tencent.com/document/product/1831/137052)、
[CLI 安装和登录](https://cloud.tencent.com/document/product/1831/137000)，
[HTTP API](https://cloud.tencent.com/document/product/1831/137064)。官方账号登录接口随版本变化，
必须验证实际发行包；不应暴露完整 WorkBuddy HTTP Gateway、终端或文件端点。
