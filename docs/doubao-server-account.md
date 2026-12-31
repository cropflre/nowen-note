# 豆包 CLI 网页账号（实验性）

## 单容器部署

在 Nowen Note 源码目录执行以下命令。现有用户请沿用原来的 Compose 项目名、环境文件和数据卷。若曾单独部署豆包运行器，请先停止旧运行器，保留账号卷，避免两个进程同时操作同一份登录数据。

```sh
docker compose -f docker-compose.yml -f docker-compose.doubao.yml up -d --build nowen-note
```

只启动一个 `nowen-note` 容器，对外沿用原有端口。构建时需要联网下载 [豆包 CLI](https://www.doubao.com/work/docs/zh-cn/doubao-cli#hc-cli-get-started) 官方 npm 包 `@bytedance/doubao-cli@2.43.1` 和 Linux 运行库。生成本地镜像 `nowen-note:ai-local`，升级时重新执行同一命令。普通镜像不含 CLI，无需为普通版安装 AI 依赖。低内存 NAS 可以在同架构设备上构建后导入镜像。

1. 登录网页版，打开「设置 → AI 助手 → 豆包 CLI」，点击「扫码登录」。
2. 官方 CLI 成功生成二维码后，用豆包扫码确认。授权成功后选择模型并点击「启用」。
3. 连接同一实例并登录同一 Nowen 账号的网页、桌面端和手机共用该选择。无需桌面配对。退出后各端停用。切换页签不会切换对话供应商。

## 数据和权限

- 笔记仍在原来的 `/app/data`。账号卷 `nowen-doubao-profile` 只保存豆包配置、登录数据和账号绑定。首个发起登录的 Nowen 用户会绑定该卷，一个卷仅供一个 Nowen 账号使用。不要删除或共享账号卷。
- CLI 以独立非 root 用户运行，默认无法进入 `/app`。数据库、附件和备份请放在 `/app` 下。不要挂载宿主机 HOME、Docker socket 或其他可被 CLI 读取的敏感目录。进程仍共享容器网络和系统资源。内部服务仅监听回环地址，启动时自动生成临时凭据，无需设置额外端口或密钥。
- 使用官方 `login --qr=png` 和 `model list --json`，不读取浏览器 Cookie。启用前不会自动切换服务。模型调用可能消耗额度并向豆包发送内容。不提供 Embedding。
- CLI 使用 `--permission-mode ask_always`，运行器不批准工具。检测到工具事件、未知协议、失败或超时会拒绝结果。首次调用先用合成文本检查协议。真实对话及工具行为仍需已授权账号验收。

## 排查

「服务不可用」时检查当前是否为上述命令构建的镜像、账号卷权限及是否已被另一账号绑定。若已出现「未登录」但扫码时报 `DOUBAO_AUTH_UNAVAILABLE`，需要检查官方 CLI 的登录服务。此前 Linux ARM64 的 2.43.1 和 2.42.1 曾返回设备注册错误 `auth_unavailable`。服务健康检查通过不代表账号授权成功。

## 验收记录

Linux ARM64 单容器实测通过了未登录状态、笔记库访问拒绝、进程恢复和重启后账号绑定保留检查。通过 Nowen 网页接口请求二维码时，官方 2.43.1 在本次环境返回设备注册错误，未获得二维码。真实扫码、模型列表、生成及 x86_64 设备仍待验证。

已构建镜像后，可运行以下回归。测试使用一次性容器、匿名卷和模拟 Nowen 账号，禁用外网，不请求真实授权。

```sh
NOWEN_TEST_AI_IMAGE=nowen-note:ai-local node --test scripts/tests/docker-embedded-ai.test.mjs
```

如果镜像同时构建了两种服务，可再设置 `NOWEN_TEST_WORKBUDDY=1`，通过临时模拟 CLI 验证 WorkBuddy 登录流程。
