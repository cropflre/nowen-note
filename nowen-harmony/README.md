# Nowen Note · HarmonyOS

鸿蒙版直接打包安卓使用的 React 前端，首页、导航、笔记列表、编辑器、任务、设置和登录入口共用业务代码。
ArkWeb 从应用内的 `https://localhost/` 加载资源，无需服务器也能进入“仅此设备”模式。

## 架构与数据边界

- `scripts/build-harmony-web.mjs` 构建共用前端并复制到被 Git 忽略的 `entry/src/main/resources/rawfile/web/`。
- `runtime/harmony-runtime.js` 在业务代码之前注册 Harmony 原生平台和 Capacitor 插件适配。平台标识保持 `harmony`。
- `NativeDatabase.ets` 将共用 `NativeDatabase` / `NativeLocalRepository` 的 SQL 映射到 Harmony RDB；沿用账号哈希、数据库迁移、事务、Outbox 和同步引擎。
- `NativeFiles.ets` 提供应用私有目录内的附件读写、分块校验和重命名；`WebAssets.ets` 提供内置资源和本地附件 URL。
- `NativeHost.ets` 提供原生 HTTP、系统 Asset Store 安全存储、网络、状态栏和外部浏览器。SQLite 操作串行，慢网络请求不会占用本地数据库队列。
- `WebViewPage.ets` 接入共享返回键逻辑、键盘、安全区、网络变化和系统文件选择器。原生代理只授权内置 HTTPS origin，阻止主页面跳转到其他来源。

业务数据和 Outbox 在同一事务内提交，失败时共同回滚。仅此设备模式不发送同步请求；本地保存成功不表示服务器已确认。
安全存储仅在 Harmony 构建中替换第三方 Web 实现，凭据写入系统 Asset Store，失败时不会退回明文 localStorage。
原有服务器配置页和偏好保留用于旧版兼容，新的服务器绑定和登录入口使用共用前端。升级不会清空旧来源的 Web 存储或迁移其中的凭据。

## 构建

需安装前端依赖、DevEco Studio 和 HarmonyOS SDK，并完成首次运行协议确认。
以下命令在仓库根目录执行，默认 DevEco 安装在 `/Applications/DevEco-Studio.app`：

```bash
npm run build:harmony:web
cd nowen-harmony
env NODE_HOME=/Applications/DevEco-Studio.app/Contents/tools/node \
  JAVA_HOME=/Applications/DevEco-Studio.app/Contents/jbr/Contents/Home \
  DEVECO_SDK_HOME=/Applications/DevEco-Studio.app/Contents/sdk \
  /Applications/DevEco-Studio.app/Contents/tools/hvigor/bin/hvigorw \
  --mode module -p product=default -p module=entry@default \
  -p buildMode=debug assembleHap --no-daemon
```

未配置签名时输出 `entry/build/default/outputs/default/entry-default-unsigned.hap`。
每次更新前端后都必须重新执行 `build:harmony:web` 再构建 HAP。
也可在 DevEco 中打开 `nowen-harmony/`、同步项目并运行。

`agconnect-services.json` 是服务配置，不能替代签名证书和 Provision Profile。
真机安装和发布需要单独配置签名；模拟器安装成功不代表真机或发布验收通过。

## 华为应用市场发布

[HarmonyOS AppGallery 工作流](../.github/workflows/harmony-store-publish.yml)提供三种操作：

| 操作 | 行为 |
| --- | --- |
| `build` | 从所选分支生成已验签的 `.app`，保存在 Actions 产物。可用尚未创建的版本标签构建候选包。 |
| `upload` | 从同名 Git tag 构建，上传至华为，等待解析并核对版本。在运行摘要中查看包 ID 和 SHA-256。 |
| `submit` | 输入版本标签和华为包 ID。只有当前全网发布草稿关联该包且解析通过时，才提交华为审核。通过后按华为发布设置上架。 |

在 GitHub Actions 的 `harmony-store` Environment 配置以下项目。DevEco 下载应无需交互登录，SHA-256 应来自官方发布页。签名使用该应用已有的发布密钥及其匹配的证书和 Profile。

| 类型 | 名称 | 值 |
| --- | --- | --- |
| Secret | `HARMONY_DEVECO_DMG_URL` | 包含 SDK 6.1.1 / API 24 的 DevEco Studio ARM64 DMG 下载地址 |
| Variable | `HARMONY_DEVECO_DMG_SHA256` | 对应 DMG 的 SHA-256 |
| Secret | `HARMONY_SIGNING_FILES_JSON` | JSON 对象，`p12`、`cer`、`p7b` 分别为文件内容的 Base64 |
| Secret | `HARMONY_STORE_PASSWORD`、`HARMONY_KEY_PASSWORD`、`HARMONY_KEY_ALIAS` | 密钥库密码、私钥密码、私钥别名 |
| Secret | `HARMONY_SERVICE_ACCOUNT_JSON` | 华为开发者中心下载的服务账号 JSON，账号对该应用具备 APP 管理员权限 |
| Variable | `HARMONY_APP_ID`、`HARMONY_CHINESE_MAINLAND` | 鸿蒙应用 ID（数字）、是否分发中国大陆（`1` 或 `0`） |

将工作流合入默认分支后可在 Actions 手动运行。首轮先用 `build` 验证云端构建，再用 `upload` 验证华为草稿。核对草稿的更新说明、截图、审核资料和测试账号后，使用 `submit`。如需更新简体中文版本说明，可在手动上传或送审时输入，留空时使用华为草稿已有文案。

验证通过后，将仓库级 Variable `HARMONY_AUTO_UPLOAD` 设置为 `1`，正式 GitHub Release 发布后即可自动构建、签名和上传。仓库的 `Publish Verified Release` 在 GitHub 发布成功后直接调用此工作流，覆盖使用 Actions 自带 `GITHUB_TOKEN` 时 GitHub 不会再触发 Release 工作流的情况。

本机已有 DevEco 和前端依赖时，可运行 `bash scripts/build-harmony-store.sh v1.6.3 /tmp/NowenNote-v1.6.3.app`。为该命令提供 `HARMONY_SIGNING_DIR`（含 `nowen-release.p12`、`nowen-release.cer` 和 `nowen-release.p7b`）以及 `NOWEN_STORE_PASSWORD`、`NOWEN_KEY_PASSWORD`、`NOWEN_KEY_ALIAS` 三个环境变量。

- [华为 HarmonyOS Publishing API](https://developer.huawei.com/consumer/cn/doc/app/agc-help-publish-api-guide-0000002271134665/)
- [华为服务账号授权](https://developer.huawei.com/consumer/cn/doc/App/agc-help-connect-api-obtain-server-auth-0000002271134661/)
- [GitHub 工作流触发规则](https://docs.github.com/en/actions/concepts/security/github_token#when-github_token-triggers-workflow-runs)

## 模拟器

已使用 DevEco Studio 26.0.0.851、HarmonyOS 6.1.1 / API 24 ARM64 手机镜像构建调试。
通过 Device Manager 下载镜像并创建设备后，可使用官方 CLI 启动：

```bash
/Applications/DevEco-Studio.app/Contents/tools/emulator/Emulator \
  -start NowenNote_API24 \
  -instancePath "$HOME/.Huawei/Emulator/deployed" \
  -imageRoot "$HOME/Library/Huawei/Sdk"
```

设备名和路径按本机配置替换。首次启动需要完成系统输入法设置。安装和启动：

```bash
/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/toolchains/hdc \
  -t 127.0.0.1:5555 install nowen-harmony/entry/build/default/outputs/default/entry-default-unsigned.hap
/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/toolchains/hdc \
  -t 127.0.0.1:5555 shell aa start -a EntryAbility -b com.nowen.note
```

## 回归验证

```bash
npm run test:harmony
node scripts/data-consistency-contract.mjs --verify
# 先构建内置前端并启动模拟器，再运行：
npm run test:harmony:emulator
```

`test:harmony` 执行真实 ArkTS 适配器的 SQLite 持久化、事务回滚、账号隔离、桥接回调、附件分块和启动顺序测试。
前端 `harmonyNativeAdapters.test.ts` 将同一适配器测试纳入 DCC-002/003/006/009；
`harmonySecureStorage.test.ts` 检查安全存储桥、作用域隔离及失败不降级。

模拟器测试临时打包测试页面，直接调用共用 Repository、附件存储和安全存储，在隔离测试账号中写入中文笔记及 500KB 附件，
强制停止并重启应用后核对内容、Outbox、事务失败回滚和账号隔离。测试结束（包括失败）恢复正常应用入口、移除测试页面并重新构建安装。
不会清空用户账号、数据库或待同步数据。可通过 `HDC_TARGET` 和 `DEVECO_STUDIO_HOME` 覆盖设备标识及 DevEco Contents 路径。

2026-10-17：上述模拟器数据测试通过；正常界面也完成新建富文本笔记、中文标题/正文输入、显示“已保存到本机”、强制重启后列表及正文恢复验证。
临时界面测试笔记已移到回收站，正常应用入口已恢复。此结果不包含服务器往返或真机验收。

## 尚需验收

华为应用市场上架材料和当前缺项见 [上架准备记录](distribution/release-readiness.md) 与[文案草稿](distribution/store-listing.zh-CN.md)。

共用前端并不意味着每个 Android 插件已经移植。以下能力不能据此视为完成：

- 实际服务器登录、Sync V2 双设备往返与故障恢复，需要可用服务器和测试账号验证。
- 中文输入法下的光标/候选词、文件选择和取消、大附件/视频播放需真机交互验收。
- Android 专有的相册导出、HEIC 转码、媒体缓存、指纹快捷登录、分享接收和推送需要对应 Harmony 原生实现。
- 当前 HAP 未签名；尚未完成真机签名安装、商店审核或发布。
