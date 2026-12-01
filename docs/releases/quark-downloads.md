# 夸克网盘下载镜像

夸克镜像读取已经公开的 GitHub 正式 Release。每个版本的分享链接会写入该版本的 GitHub Release 正文。Windows 安装版和便携版、macOS DMG、Linux AppImage 和 DEB、Android APK、飞牛 FPK、绿联 UPK、剪藏插件 ZIP 按发布页提供的产物同步。分享同时提供 `SHA256SUMS`。

任务对照 GitHub Release 的 SHA-256 校验每个安装包，再上传并核对分享页的文件名和大小。失败时保留已校验的本地文件和夸克回执。重跑时核对远端文件 ID、文件名和大小，避免重复传输。发布页内容只在分享校验通过后更新，夸克任务独立于 GitHub 构建和发布。

## 在常开的机器上运行

1. 安装 Node.js 24、GitHub CLI 和[夸克网盘官方 CLI](https://github.com/quark-clouddrive/quarkclouddrive_offical)。在 Codex 的本地会话中执行 `node /绝对路径/quark-drive.cjs login` 并完成浏览器授权。GitHub 认证需要此仓库的 Contents 写入权限。
2. 将 `scripts/release-quark.mjs` 和 `scripts/lib/release-cloud-contract.mjs` 复制到运行目录，保留 `scripts/lib` 相对位置。配置 `QUARK_RELEASE_CLI` 为官方 CLI 的绝对路径、`QUARK_RELEASE_STATE` 为仅当前账号可读写的状态目录绝对路径。单个版本需预留约 2 GB 空间。
3. 先运行 `node scripts/release-quark.mjs --tag v1.6.3 --plan` 核对文件清单。手动同步某个已发版本时去掉 `--plan`。
4. 在已授权的本地 Codex 环境中，将 `node scripts/release-quark.mjs --since 2026-11-30T07:20:00Z` 配置为单实例自动化。用 UTC 发布时间选择需要覆盖的最早版本，边界包含该次发布。这一示例覆盖 v1.6.3 及之后的正式版本。夸克 CLI 要求受支持的 Agent 运行环境，部署时可用 `node /绝对路径/quark-drive.cjs resolve-agent` 确认。授权机器与本地自动化恢复运行后，会处理离线期间发布的版本。

任务会输出同步成功的链接或失败原因。授权过期时，在同一台机器上重新运行官方 CLI 的 `login`，下次定时执行会重试。单独手动重跑前先暂停定时任务，以免同时处理同一版本。可用以下命令验证发版规则和失败重试。

```sh
node --test scripts/tests/release-quark.test.mjs
```
