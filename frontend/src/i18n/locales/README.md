# 翻译 Nowen Note · Translating Nowen Note

[简体中文](./zh-CN.json) · [繁體中文](./zh-TW.json) · [English](./en.json) · [日本語](./ja.json) · [한국어](./ko.json)

登录页和「设置 → 外观设置 → 语言」共用同一份语言列表。手动选择保存在当前浏览器或客户端。语言包随前端构建发布。桌面/移动客户端随安装包提供完整资源，Web 已加载的语言可离线切换，空闲时会陆续预热其余语言（节省流量模式不预热）。首次访问且尚未下载目标语言的离线 Web 不保证能切换。自建服务更新前端或镜像后生效。

## 字典结构（v1.6.7）

每种语言目录中的业务模块 JSON 是唯一编辑源，例如 `zh-CN/editor.json`、`en/ai.json`、`ja/settings-details.json`。按业务分为 core、editor、tasks、ai、settings、sync、imports、sharing、platform、extensions、library、finance、novel、settings-details、mcp（15 个）。这不是 i18next namespace 迁移；已有 `t("editor.xxx")` 调用、变量、语言代码及键值保持不变。

- `<locale>.json` 是供旧工具、测试及贡献者搜索使用的生成聚合文件，不应直接编辑。
- `pack.ts`、`feature-shared.json`、`zh-CN/protocol.json` 也是生成文件。
- 启动加载首选语言和英文 base pack；低频财务、网文工坊、AI/Embedding 设置、MCP 按入口加载，已打开模块会随语言切换一起准备。旧 UI 所需的少量跨模块标题保留在 base pack。
- 新增根命名空间时在 `scripts/i18n-modules.mjs` 归类；新增跨模块共享引用需显式加入 sharedPaths 或移到已加载的公共字典。

```sh
cd frontend
npm run i18n:generate # 更新生成聚合与共享键
npm run i18n:check    # 五语键/插值、模块归属、生成一致性、静态及动态回归
```

## 补充翻译

1. 在 `en.json` 或 `zh-CN.json` 中搜索界面文案，找到对应的键和层级。在对应语言的业务模块 JSON 内修改或新增相同的键，再运行 `npm run i18n:generate`。可直接在 GitHub 上编辑并提交 Pull Request。
2. 只翻译值。保留 `{{count}}`、`{{name}}` 等变量、换行符和链接。允许调整语序。保留 `_one`、`_other` 等键的后缀。
3. 五个内置语言包使用相同的键。新增界面文案时，请同步补全五种语言。运行时找不到翻译会回退到英文。请勿用空字符串或英文副本填充缺项。
4. 有本地环境时，在 `frontend/` 运行以下命令。第一条只打印日语任务面板尚缺的英文原文，去掉 `tasks` 可查看所有模块。没有缺项时输出 `{}`。最后一条检查键、插值变量和语言切换。

```sh
npm run --silent i18n:missing -- ja tasks
npm run i18n:check
```

例如，`common.minutesAgo` 的 `{{count}}` 由应用填入。翻译时可以写成 `{{count}}分前` 或 `{{count}}분 전`。

## 新增语言

在本目录增加语言子目录和 UTF-8 业务模块 JSON，注册生成脚本中的语言代码。先翻译 `boot`、`language`、`auth`、`common`、`sidebar`、`editor`、`settings`、`settingsNav`、`noteList`。在 [locale.ts](../locale.ts) 注册语言代码、母语名称和地区匹配规则，在 [localeResources.ts](../localeResources.ts) 注册按需资源。同步检查 [启动页](../../../index.html)、[桌面语言识别](../../../../electron/locale.js) 和 [桌面桥接](../../../../electron/preload.js)，为新语言补充识别测试。

## Contributing translations

Find a string in [en.json](./en.json), edit the matching canonical business-module file under your locale directory, then run `npm run i18n:generate`. The top-level aggregate files are generated compatibility outputs. Translate the value and keep placeholders such as `{{count}}`, line breaks, links and plural suffixes intact. You can submit a pull request for a single string. Keep the same keys in all five bundled languages when adding UI copy. Missing translations fall back to English at runtime. Avoid empty values and copies of the English text as placeholders.

From `frontend/`, run `npm run --silent i18n:missing -- ko tasks` to list missing Korean strings for tasks. Omit `tasks` to include every section. An empty object means no keys are missing. Run `npm run i18n:check` to validate your changes. Preview them on the sign-in page or under **Settings → Appearance → Language**. Native clients ship every language pack locally; Web can switch offline after the required language and feature assets have been loaded or warmed in the current session. A fresh offline Web visit cannot guarantee uncached assets.
