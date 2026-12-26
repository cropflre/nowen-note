# Nowen Note 双授权 / Dual licensing

## 适用范围

本仓库首次引入本说明并将根 [LICENSE](./LICENSE) 改为 GNU AGPLv3 的提交，是本次许可变更的起点。以所取得的代码快照及其许可文件为准。同一版本号下可能有不同快照。此前已按 GPLv3 取得的副本仍可按原许可使用和再分发。[查看变更前的许可](https://github.com/cropflre/nowen-note/blob/5b72aa85b9bb6fcb978f7a5da5d7bf27884ca6d8/LICENSE)。

未另行标明的 Nowen Note 自有代码默认按 **GNU AGPL 第 3 版（AGPL-3.0-only）** 提供。需要其他条款时，可向权利人申请[独立商业许可](./COMMERCIAL-LICENSE.md)。无需同时取得两种许可。

| 使用场景 | 社区许可下的安排 |
| --- | --- |
| 个人、家庭、企业自托管 | 允许。无需因企业身份或使用人数购买商业许可。 |
| 收费部署、技术支持、托管 | 允许收费。提供修改版网络服务或分发软件时，仍须遵守对应条款。 |
| 通过网络提供修改版 | 按第 13 条，向所有通过网络远程交互的用户显著提供从网络服务器免费取得该版本对应源码的途径，包括适用的构建和安装脚本。 |
| 分发源码、客户端、镜像或安装包 | 按第 4 至 6 条等适用条款保留通知、提供许可文本、标明修改及日期，并按适用方式提供对应源码。 |

用户笔记、附件、数据库、部署凭据和私钥不是程序源码。请勿随源码包上传。程序按许可证第 15 至 17 条在适用法律允许的范围内不提供担保。

### 例外和贡献

- `packages/nowen-cli`、`packages/nowen-extension-registry`、`packages/nowen-plugin-cli`、`packages/nowen-sdk` 保留各自的 MIT 许可。其他单独标明许可的文件和插件按其声明处理。
- 依赖、第三方代码、字体、图标及其他素材遵循各自许可。商业许可不会免除第三方义务，也不自动授予商标或官方背书。
- 贡献者保留版权。提交时请说明第三方来源及许可。若拟将贡献纳入专有商业授权范围，维护者需另行确认有相应授权。提交 PR 本身不等于同意专有再许可。

### 部署修改版

应用在登录、公开分享及设置的“关于”页提供源码链接。官方 Git 构建默认指向相应提交，Docker 构建可传完整的 `--build-arg VCS_REF=<40 位提交哈希>`。缺少提交信息时默认链接到上游仓库。

自行修改、使用私有仓库、包含未提交改动或前后端分别部署时，请在构建前将 `NOWEN_SOURCE_URL` 设为远程用户可免费访问的完整对应源码地址（Docker 使用 `--build-arg NOWEN_SOURCE_URL=https://…`）。该地址会公开显示，不要包含凭据。发布前请用访客窗口验证源码下载、版本和构建文件。仅有上游首页链接不足以提供修改版源码。

## English

This change starts with the commit introducing this document and replacing the root [LICENSE](./LICENSE) with GNU AGPLv3. Check the license in the exact snapshot you received. Earlier [GPLv3 grants](https://github.com/cropflre/nowen-note/blob/5b72aa85b9bb6fcb978f7a5da5d7bf27884ca6d8/LICENSE) remain valid.

Unless separately licensed, Nowen Note's own code is available under **GNU AGPL version 3 only**. A [separate commercial agreement](./COMMERCIAL-LICENSE.md) can offer alternative terms for specified code. Either applicable license suffices.

Self-hosting, business use and paid hosting are allowed. Under Section 13, operators of modified versions supporting remote interaction must prominently offer all remote users free network access to the corresponding source of that version. When distributing software, follow applicable notice, license, modification and source requirements, including Sections 4–6. See Sections 15–17 for warranty and liability terms.

The four MIT packages listed above, separately licensed plugins and third-party materials retain their terms. Contributors keep their copyright. Please identify third-party sources and terms. A pull request alone does not grant proprietary sublicensing rights.

Official Git builds link to the checked-out revision. Pass the full commit as Docker build argument `VCS_REF`. Without revision information the link falls back to the upstream repository. For modified or split deployments, set the build environment variable or Docker build argument `NOWEN_SOURCE_URL` to a public HTTPS URL serving the matching source, including required build and installation scripts. Verify access as a guest. Do not publish notes, attachments, databases, credentials or keys.
