# Nowen Note Web Clipper — 隐私权政策 / Privacy Policy

**最后更新 / Last updated: 2026-12-23**

Nowen Note Web Clipper（“本扩展”）用于将用户选择的网页内容和 AI 对话归档到用户配置的 Nowen Note 实例。以下政策适用于 0.7.0 及其兼容版本。

## 中文

### 1. 收集和使用的数据

- 网页剪藏：仅在用户发起剪藏操作时读取所选网页内容、标题、URL、图片、链接或截图，用于保存笔记及标注来源。
- AI 对话归档：默认不读取对话正文。用户在支持的网站明确点击「存到 Nowen」后，本扩展读取该会话页面可见的对话内容及保存所需的会话标识。若支持稳定消息标识，后续自动保存仅限用户已明确授权的会话。用户可以暂停、重试或撤销授权。扩展不会读取第三方网站的密码、Cookie、令牌或隐藏接口。
- 登录与配置：用户提供的服务器地址、账号信息、访问和刷新凭据、保存目标及偏好设置用于连接用户选择的 Nowen Note 实例。不保存用户登录密码。访问和刷新凭据保存在浏览器扩展存储中，仅用于该实例的身份验证。
- 本地暂存：为避免网络故障导致用户已授权的 AI 对话归档丢失，部分待发送正文、归档标识和目标账号信息会保存在浏览器扩展存储中。自动重试具有数量和时间限制，失败后保留暂存，用户可手动重试或清除。切换账号或服务器后不会将原账号的暂存发送到新账号。

### 2. 数据传输与第三方服务

网页剪藏和用户已授权的 AI 对话归档仅发送到用户选择的 Nowen Note 实例（包括本地桌面实例或用户指定的自托管服务器）。账号凭据仅用于认证相应实例。

当用户选择图片本地化时，扩展会向图片来源站点请求用户所需的图片；部分请求会临时附带原始网页来源的 Referer，以提升下载兼容性。临时规则仅针对扩展发起的目标图片下载，完成后移除。

本扩展不向开发者发送用户笔记或对话正文，不包含广告、第三方分析或追踪服务，不出售用户数据，也不跟踪用户的一般浏览历史。用户选择保存的网页或对话可能包含个人信息；请仅保存您有权处理的内容。

用户启用服务端 AI 优化时，相关数据处理遵循用户所连接的 Nowen 服务器及其配置的 AI 服务策略。

### 3. 浏览器权限

| 权限 | 用途 |
|---|---|
| activeTab / scripting | 在用户发起剪藏时提取网页内容 |
| contextMenus | 提供右键剪藏入口 |
| storage | 保存配置、凭据、授权状态和待发送队列 |
| alarms | 唤醒已获授权的有界归档重试队列 |
| notifications | 提示剪藏结果或错误 |
| debugger（Chromium） | 仅在用户使用整页截图时临时连接标签页，结束后释放 |
| declarativeNetRequestWithHostAccess | 临时设置扩展图片下载请求的 Referer；不修改无关页面流量 |
| host_permissions | 支持从用户选择的网页剪藏内容、下载图片和连接用户配置的服务器 |

广泛的技术权限并不意味着无限的内容采集授权。除用户明确授权的会话自动保存和已授权任务重试外，扩展不会后台采集网页正文。

### 4. 数据安全与用户控制

本扩展不包含远程加载的可执行代码。建议使用 HTTPS 连接 Nowen Note 服务器。本地浏览器存储不保证静态加密。

用户可在扩展设置中修改服务器、退出登录；在 AI 对话归档界面暂停自动保存、重试或清除暂存。卸载扩展会清理其浏览器本地存储；已发送到 Nowen Note 的笔记或归档需要在相应实例中管理或删除。

### 5. 联系与政策变更

如有疑问，请通过 [GitHub Issues](https://github.com/cropflre/nowen-note/issues) 联系我们。本政策发生变化时将更新本页面和日期。

---

## English

### 1. What the extension processes

- **Web clipping:** When you initiate a clip, the extension processes the selected webpage content, title, URL, links, images or screenshot to create a note and identify its source.
- **AI conversation archiving:** Conversation text is not read by default. When you explicitly click "Save to Nowen" on a supported website, the extension reads the visible conversation and identifiers needed for archiving. Where stable message identifiers are available, subsequent automatic saving is limited to that explicitly authorized conversation. You can pause, retry or revoke authorization. The extension does not read third-party website passwords, cookies, tokens or hidden APIs.
- **Account and preferences:** Your configured server address, account information, access and refresh credentials, destination and preferences are used to connect to the Nowen Note instance you choose. Your login password is not stored. Access and refresh credentials are stored in the browser extension storage for authentication with the selected instance.
- **Local retry queue:** To avoid losing already authorized archives during network failures, pending conversation content, archive identifiers and destination account information may be temporarily stored in the browser extension. Automatic retries are bounded by quantity and time. Unsent content is retained for manual retry or clearing; it is not replayed to a different server or account.

### 2. Transfers and third parties

Clips and explicitly authorized conversation archives are transferred only to the Nowen Note instance that you configure, including a supported local desktop instance or a self-hosted server. Account credentials are used to authenticate to that instance.

When you request image localization, the extension requests the selected images from their original hosts. Some requests temporarily use the source webpage's origin as the Referer to improve download compatibility. The temporary rule is limited to extension-initiated image requests and is removed after the download.

The extension does not send note or conversation content to the developer, include advertising or third-party analytics or tracking services, sell user data, or track general browsing history. Content you choose to save may contain personal information; only save content you have the right to process. Optional server-side AI processing follows the settings and policies of your chosen Nowen Note server and its configured AI providers.

### 3. Browser permissions

| Permission | Purpose |
|---|---|
| activeTab / scripting | Extract page content for user-initiated clipping |
| contextMenus | Provide clipping actions in the context menu |
| storage | Store configuration, credentials, consent state and pending tasks |
| alarms | Wake the bounded retry queue for already authorized archives |
| notifications | Report clipping results or errors |
| debugger (Chromium) | Temporarily attach for user-initiated full-page screenshots, then detach |
| declarativeNetRequestWithHostAccess | Temporarily set Referer on extension-initiated image download requests; no unrelated page traffic is modified |
| host_permissions | Clip content from selected sites, retrieve requested images and connect to the user-configured server |

Technical host permissions do not grant consent to unlimited collection. Apart from the explicitly authorized conversation archiving and retries of already authorized tasks, the extension does not collect webpage text in the background.

### 4. Security and user controls

The extension does not include remotely loaded executable code. We recommend HTTPS for connections to your Nowen Note server. Browser local storage is not guaranteed to be encrypted at rest.

You can change server settings, sign out and pause automatic archiving, retry or clear pending content. Uninstalling the extension removes its browser-local storage; previously saved notes and archives must be managed or deleted in your Nowen Note instance.

### 5. Policy changes and contact

Questions can be submitted through [GitHub Issues](https://github.com/cropflre/nowen-note/issues). We will update this page and its date when this policy changes.
