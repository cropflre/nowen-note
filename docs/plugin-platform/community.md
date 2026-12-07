# 社区插件贡献指南

提交前请确保：

1. 包内只放 Manifest、已构建的插件代码、文档和静态资源。
2. 权限最小化；网络域名必须逐个声明。
3. 日志不包含正文、Token、Cookie、Authorization、密码或 Secret。
4. Action 在 30 秒内完成；长流程拆成可重试的小步骤。
5. 对输入做业务层校验，错误信息不泄露敏感数据。
6. 按下文打包，并在自己的测试实例上安装验证。

信任标记分为 Official、Verified 和 Community。Verified 只是审核标记，不会把 Node 子进程变成安全沙箱。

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

公开收录走 [nowen-plugin-registry 的 Pull Request](https://github.com/cropflre/nowen-plugin-registry/blob/main/CONTRIBUTING.md)。`nowen-plugin publish` 需要支持 `POST /v2/publish` 的服务，官方 GitHub Pages 提供静态索引。公开社区收录目前接受 V2 `sandbox-js` 和零权限的 V2.1 `declarative`（要求 Nowen 1.6.0 或更高版本）。V3 应用可使用上面的本地或内网分发流程。

1. 首次提交时，在 Registry 的本地副本运行 `npm run keys:generate -- --name alice-2026` 生成 Ed25519 密钥对。在 `publishers/alice.json` 填写 `publisher`、显示名称 `name`，并向 `keys` 添加唯一的 `keyId`、`state: "active"` 和有效期 `validFrom`、`validUntil`。`publicKey` 填入 `.secrets/alice-2026-public.pem` 的完整内容。将 `alice` 换成插件 ID 的 Publisher 前缀。私钥保存在本地或 CI 密钥库。 [Publisher 示例](https://github.com/cropflre/nowen-plugin-registry/blob/main/publishers/nowenlab.json)
2. 在插件目录运行 `node "$NOWEN_PLUGIN_CLI_DIR/bin/nowen-plugin.mjs" sign --key /path/to/nowen-plugin-registry/.secrets/alice-2026-private.pem --key-id alice-2026`。CLI 对包的原始 32 字节 SHA-256 摘要签名，并在包旁生成 `.sig.json`。把同一个 `.nowen-plugin` 文件上传到你自己的 GitHub Release。更新包时使用新版本及对应的 Release 资产 URL。
3. 将 Registry 的 `submissions/example-extension.json` 复制到 `extensions/<plugin-id>.json`，填写源码仓库、许可证及版本条目。把 Release 资产链接填入 `artifactUrl`，从 `.sig.json` 复制 `sha256`、`signature` 和 `keyId`（填入 `publisherKeyId`），并填写与包内 Manifest 一致的 API 版本、运行时、兼容范围和权限。 [提交模板](https://github.com/cropflre/nowen-plugin-registry/blob/main/submissions/example-extension.json)
4. 在 Registry 副本运行 `npm test`、`npm run check` 和 `npm run verify:artifacts` 后，提交包含插件条目及所需公钥登记的 PR。CI 会检查元数据、Publisher 签名并下载资产核对 SHA-256。维护者在合并前递增 `registry/release.json` 的 `sequence`，部署流程签署并更新公开索引。 [Registry 校验流程](https://github.com/cropflre/nowen-plugin-registry/blob/main/.github/workflows/validate.yml) · [公开索引](https://cropflre.github.io/nowen-plugin-registry/v2/index.json)

Developer 等级只用于本地目录，不能从远程 Registry 声明。
