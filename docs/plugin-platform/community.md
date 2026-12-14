# 社区插件贡献指南

提交前请确保：

1. 包内只放 Manifest、已构建的插件代码、文档和静态资源。
2. 权限最小化；网络域名必须逐个声明。
3. 日志不包含正文、Token、Cookie、Authorization、密码或 Secret。
4. Action 在 30 秒内完成；长流程拆成可重试的小步骤。
5. 对输入做业务层校验，错误信息不泄露敏感数据。
6. 按下文打包，并在自己的测试实例上安装验证。

信任标记分为 Official、Verified 和 Community。Verified 只是审核标记，不会把 Node 子进程变成安全沙箱。

## 从弄文社区投稿

在扩展中心点「发布我的插件」，用独立的[弄文社区账号](https://community.nowen.cn/plugins/submit)登录。投稿不需要笔记服务器管理员权限，也不向社区发送笔记登录凭据。页面里的「上传插件包」仍用于本地安装。

社区账号注册满 24 小时可保存草稿和投稿。每人最多保留 3 份草稿、2 份待审稿，每 24 小时最多投稿 3 次，同一 IP 最多 10 次。每人有 30 MiB 额度，原始文件、规范化包、截图和社区图片共用。请自行备份源码。

1. 选择源码 ZIP 或 `.nowen-plugin`。可以直接压缩整个文件夹，里面应当只有一份 `manifest.json`。请使用 UTF-8、自包含的脚本或声明式资源。普通 ZIP 压缩前后各不超过 4 MB，最多 200 项。需要编译的项目请先构建，移除依赖目录、密钥和隐藏文件。
2. 核对名称、版本和权限，确认从 README 提取的介绍，选择分类与开源协议。可附最多 3 张 PNG、JPEG 或 WebP 截图，网页会尝试把超过 300 KB 的图片压缩到每张 300 KB 以内。保存草稿后可从「我的插件」继续编辑。
3. 确认开源授权后提交。作者和平台管理员可查看待审包。平台会补充发布信息、分配社区 ID，管理员审核的是最终发布包。通过后进入发布队列，签名目录更新且验证成功才显示「已上架」。公开源码包即安装包，截图随安装包公开，原始压缩文件仍私有。
4. 更新请使用相同社区账号和原插件 ID，并递增正式版本号（如 `1.0.1`）。每版重新审核。被退回可查看原因、替换文件并重提。下架会移除目录条目并发布停用公告，不能收回已公开的副本。

草稿和退回稿保留 7 天，拒绝后最多保留 24 小时。待审核满 15 天仍未处理的稿件将自动过期，社区至少提前 24 小时发站内通知。发布成功且归档核验通过后，原始文件保留 24 小时。到期后仍可查看投稿记录。

社区渠道支持 V2 `sandbox-js` 和零权限的 V2.1 `declarative`。平台代签使用独立的 `community` 发布者，安装 ID 与本地自用包不同，不会自动继承自用包的数据。需要自行管理发布者密钥和命名空间时，可按下文走 Registry PR。

## 打包

预先构建插件需要的代码和静态资源。V3 应用还要更新 `uiAssets` 中各文件的 SHA-256。使用 Nowen Note 源码中的 CLI，Node.js 版本按该 CLI 的 `package.json` 中 `engines` 设置。在插件的 `manifest.json` 所在目录运行以下命令。`pack` 会在 `dist/` 中生成 `.nowen-plugin` 和 `.sha256` 文件。

```bash
NOWEN_PLUGIN_CLI_DIR=/path/to/nowen-note/packages/nowen-plugin-cli
(cd "$NOWEN_PLUGIN_CLI_DIR" && npm ci)
node "$NOWEN_PLUGIN_CLI_DIR/bin/nowen-plugin.mjs" pack
```

## 本地与内网分发

通过内网共享或其他可信渠道把 `.nowen-plugin` 文件交给管理员。管理员在「扩展中心 → 上传插件包」选择文件，安装后在「我的」审核权限并启用。自用插件可直接走这条路径，无需注册 Publisher 或提交 Registry PR。

## 提交到公开 Registry

自行签名的公开收录走 [nowen-plugin-registry 的 Pull Request](https://github.com/cropflre/nowen-plugin-registry/blob/main/CONTRIBUTING.md)。`nowen-plugin publish` 需要支持 `POST /v2/publish` 的服务，官方 GitHub Pages 提供静态索引。公开社区收录目前接受 V2 `sandbox-js` 和零权限的 V2.1 `declarative`（要求 Nowen 1.6.0 或更高版本）。V3 应用可使用上面的本地或内网分发流程。

1. 首次提交时，在 Registry 的本地副本运行 `npm run keys:generate -- --name alice-2026` 生成 Ed25519 密钥对。在 `publishers/alice.json` 填写 `publisher`、显示名称 `name`，并向 `keys` 添加唯一的 `keyId`、`state: "active"` 和有效期 `validFrom`、`validUntil`。`publicKey` 填入 `.secrets/alice-2026-public.pem` 的完整内容。将 `alice` 换成插件 ID 的 Publisher 前缀。私钥保存在本地或 CI 密钥库。 [Publisher 示例](https://github.com/cropflre/nowen-plugin-registry/blob/main/publishers/nowenlab.json)
2. 在插件目录运行 `node "$NOWEN_PLUGIN_CLI_DIR/bin/nowen-plugin.mjs" sign --key /path/to/nowen-plugin-registry/.secrets/alice-2026-private.pem --key-id alice-2026`。CLI 对包的原始 32 字节 SHA-256 摘要签名，并在包旁生成 `.sig.json`。把同一个 `.nowen-plugin` 文件上传到你自己的 GitHub Release。更新包时使用新版本及对应的 Release 资产 URL。
3. 将 Registry 的 `submissions/example-extension.json` 复制到 `extensions/<plugin-id>.json`，填写源码仓库、许可证及版本条目。把 Release 资产链接填入 `artifactUrl`，从 `.sig.json` 复制 `sha256`、`signature` 和 `keyId`（填入 `publisherKeyId`），并填写与包内 Manifest 一致的 API 版本、运行时、兼容范围和权限。 [提交模板](https://github.com/cropflre/nowen-plugin-registry/blob/main/submissions/example-extension.json)
4. 在 Registry 副本运行 `npm test`、`npm run check` 和 `npm run verify:artifacts` 后，提交包含插件条目及所需公钥登记的 PR。CI 会检查元数据、Publisher 签名并下载资产核对 SHA-256。维护者在合并前递增 `registry/release.json` 的 `sequence`，部署流程签署并更新公开索引。 [Registry 校验流程](https://github.com/cropflre/nowen-plugin-registry/blob/main/.github/workflows/validate.yml) · [公开索引](https://cropflre.github.io/nowen-plugin-registry/v2/index.json)

Developer 等级只用于本地目录，不能从远程 Registry 声明。
