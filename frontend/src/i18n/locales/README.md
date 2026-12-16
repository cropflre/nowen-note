# 翻译 Nowen Note · Translating Nowen Note

[简体中文](./zh-CN.json) · [繁體中文](./zh-TW.json) · [English](./en.json) · [日本語](./ja.json) · [한국어](./ko.json)

登录页和「设置 → 外观设置 → 语言」共用同一份语言列表。手动选择保存在当前浏览器或客户端。语言包随前端构建发布，切换时无需联网。自建服务更新前端或镜像后生效。

## 补充翻译

1. 在 `en.json` 或 `zh-CN.json` 中搜索界面文案，找到对应的键和层级。在目标语言的 JSON 文件里修改或新增相同的键。可直接在 GitHub 上编辑并提交 Pull Request。
2. 只翻译值。保留 `{{count}}`、`{{name}}` 等变量、换行符和链接。允许调整语序。保留 `_one`、`_other` 等键的后缀。
3. 五个内置语言包使用相同的键。新增界面文案时，请同步补全五种语言。运行时找不到翻译会回退到英文。请勿用空字符串或英文副本填充缺项。
4. 有本地环境时，在 `frontend/` 运行以下命令。第一条只打印日语任务面板尚缺的英文原文，去掉 `tasks` 可查看所有模块。没有缺项时输出 `{}`。最后一条检查键、插值变量和语言切换。

```sh
npm run --silent i18n:missing -- ja tasks
npm run i18n:check
```

例如，`common.minutesAgo` 的 `{{count}}` 由应用填入。翻译时可以写成 `{{count}}分前` 或 `{{count}}분 전`。

## 新增语言

在本目录创建 UTF-8 JSON 文件。先翻译 `boot`、`language`、`auth`、`common`、`sidebar`、`editor`、`settings`、`settingsNav`、`noteList`。在 [locale.ts](../locale.ts) 注册语言代码、母语名称和地区匹配规则，在 [index.ts](../index.ts) 注册资源。同步检查 [启动页](../../../index.html)、[桌面语言识别](../../../../electron/locale.js) 和 [桌面桥接](../../../../electron/preload.js)，为新语言补充识别测试。

## Contributing translations

Find a string in [en.json](./en.json) and use the same nested key in your language file. Translate the value and keep placeholders such as `{{count}}`, line breaks, links and plural suffixes intact. You can submit a pull request for a single string. Keep the same keys in all five bundled languages when adding UI copy. Missing translations fall back to English at runtime. Avoid empty values and copies of the English text as placeholders.

From `frontend/`, run `npm run --silent i18n:missing -- ko tasks` to list missing Korean strings for tasks. Omit `tasks` to include every section. An empty object means no keys are missing. Run `npm run i18n:check` to validate your changes. Preview them on the sign-in page or under **Settings → Appearance → Language**. The language packs ship with the frontend and work offline.
