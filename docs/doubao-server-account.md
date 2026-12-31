# 豆包 CLI 网页账号（实验性）
采用官方 npm 包 `@bytedance/doubao-cli`，当前验证版本 2.43.1。官方二进制保留完整目录，不重新分发。网页 QR 来自官方 `doubao login --qr=png`，不采集浏览器 Cookie、不伪造登录，也不绕过服务的设备注册。扫码以后需要用户点击启用，才切换对话供应商。

- 一次独立 Linux 容器绑定一个 Nowen 账号；网页、远程桌面及移动端同账号共享。没有账号会话或 PAT 不可访问账号接口。
- Docker 只读根文件系统、非 root 用户、无系统权限、无宿主机目录、数据库、附件、Docker socket 或其他账号挂载；仅独立账号 profile 可写。不要在主后端容器中安装豆包，不要在 1GB 路由器默认启用。
- 通过官方 `model list --json` 获取模型目录，无假数据；同一账号的选定模型用于实际调用。不提供 Embedding。
- 官方 CLI 无明确禁用全部工具的参数。使用 `--permission-mode ask_always`，绝不批准工具，不使用无限权限模式。只向前端交付完整成功的公开文本，任何工具事件、未知协议、失败或超时均拒绝。模型首次调用先发送固定合成文本验证协议，才可发送用户请求；仍需实际登录后的安全回归，暂列实验性。
- 账号授权保存在容器专用卷。退出并取消执行使用官方 logout；旧 WorkBuddy 登录凭据不受影响。提供者启用互斥。
- 启动：构建后端；管理员提供经官方 SHA256 校验的 Linux CLI 完整目录 `DOUBAO_CLI_DIR`，设置独立秘密 `NOWEN_DOUBAO_RUNNER_TOKEN`。与 `docker-compose.yml`、`docker-compose.build.yml` 一起添加 `docker-compose.doubao.yml`。该运行器不发布外部端口。

## Linux ARM64 验收记录
- npm 2.43.1 公布的 macOS ARM64 与 Linux ARM64 归档 SHA256 均匹配；macOS 原生 HOME 不能保证隔离，故不使用原生执行。
- Linux ARM64 Docker 运行器启动并能查询未登录状态。官方 2.43.1 和 2.42.1 的 Linux ARM64 二进制在独立环境中均返回相同设备注册错误。官方二维码登录命令实际返回 `auth_unavailable: 设备注册服务返回了无效结果，请联系支持`，未取得授权二维码，因此不能宣称真实登录或真实对话成功。当时运行器的健康检查成功，但登录接口返回 `DOUBAO_AUTH_UNAVAILABLE`。部署时需单独验证官方登录和生成。
- 运行器和页面代码可测试；官方账号登录、真实模型目录、真实工具审批语义与 Linux x64 / NAS 实机后续验证。
