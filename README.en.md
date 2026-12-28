<div align="center">
  <img src="./docs/assets/nowen-note-icon.png" alt="Nowen Note" width="104" />
  <h1>Nowen Note</h1>
  <p><strong>Self-hosted, offline-first all-in-one personal &amp; team workspace</strong></p>
  <p>
    <strong>Dual-Mode Editing · Native Office (Word / Excel / PPT) · Finance &amp; Asset Tracking · All-Document AI Copilot · Tasks &amp; Journals</strong><br />
    Run on your own Docker or NAS — replace half a dozen paid apps while keeping 100% ownership of your data
  </p>
  <p>
    <a href="./README.md">简体中文</a> ·
    <a href="https://nowen.cn/">Official Website</a> ·
    <a href="https://note.nowen.cn/">Live Demo</a> ·
    <a href="https://nowen.cn/#/note/download">Download Center</a> ·
    <a href="https://github.com/cropflre/nowen-note/releases/latest">Downloads</a> ·
    <a href="./docs/tutorials/README.md">Tutorials</a> ·
    <a href="./docs/tutorials/mcp.en.md">MCP Setup</a> ·
    <a href="./.agents/skills/">AI Skills</a> ·
    <a href="https://github.com/cropflre/nowen-note/blob/v1.6.7/CHANGELOG.md">Changelog</a>
  </p>
</div>

<div align="center">

[![GitHub Stars](https://img.shields.io/github/stars/cropflre/nowen-note?style=flat&logo=github)](https://github.com/cropflre/nowen-note/stargazers)
[![GitHub Release](https://img.shields.io/github/v/release/cropflre/nowen-note?display_name=tag&sort=semver)](https://github.com/cropflre/nowen-note/releases/latest)
[![Docker Pulls](https://img.shields.io/docker/pulls/cropflre/nowen-note?logo=docker&logoColor=white)](https://hub.docker.com/r/cropflre/nowen-note)
[![v1.6.7 license · AGPLv3](https://img.shields.io/badge/v1.6.7-AGPLv3-blue.svg)](https://github.com/cropflre/nowen-note/blob/v1.6.7/LICENSE)
[![Commercial license](https://img.shields.io/badge/License-Commercial-orange.svg)](https://github.com/cropflre/nowen-note/blob/v1.6.7/COMMERCIAL.md)
[![Node.js 24.22.1+ (24.x LTS)](https://img.shields.io/badge/Node.js-24.22.1%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Docker](https://img.shields.io/badge/Docker-Compose%20v2-2496ED?logo=docker&logoColor=white)](./docker-compose.yml)

</div>

> **Latest stable release: v1.6.7** · [Downloads](https://github.com/cropflre/nowen-note/releases/tag/v1.6.7) · [Corresponding source](https://github.com/cropflre/nowen-note/tree/v1.6.7). This README describes the release; build from the tagged source rather than assuming main is the same snapshot.

> **In short**: Nowen Note (v1.6.7) is far more than a note editor — it is a user-owned workspace combining **Rich Text, Markdown, Word / Excel / PPT, and Mind Maps** in one tree, with a built-in **Finance & Physical Asset Center**, an **all-document AI Writing Copilot**, **privacy-aware RAG**, and an **MCP Server**. Self-host via Docker or on **UGREEN NAS (UGOS / UGOS Pro)** and **Feiniu NAS (fnOS)**, and work offline across Web, Desktop (Windows / macOS / Linux), Android, and HarmonyOS.

<p align="center">
  <img src="./docs/screenshots/v1.6.3/01-桌面端/00-笔记编辑.png" alt="Nowen Note desktop editor and knowledge tree" width="92%" />
</p>

<div align="center">
  <p>
    <strong>Try in 30 seconds</strong>: Open the <a href="https://note.nowen.cn/">Live Demo</a> (<code>demo</code> / <code>demo123456</code>) or run <code>git clone --branch v1.6.7 https://github.com/cropflre/nowen-note.git &amp;&amp; cd nowen-note &amp;&amp; docker compose up -d</code>
  </p>
</div>

---

## Why Nowen Note

| The friction | How Nowen Note (v1.6.7) solves it |
| --- | --- |
| **Markdown, Rich Text & Office docs split across 4–5 apps** | **One tree + dual editors + native Office**: Switch freely between Tiptap 3 Rich Text (with 3-tier virtualized long-doc editing) and CodeMirror 6 Markdown, and manage **Word (DOCX), Excel (XLSX), PowerPoint (PPTX), TXT, and Mind Maps** directly in the same hierarchy — including one-click Markdown-to-PPT generation. |
| **Expense trackers only show spending, never real asset value** | **Built-in Finance & Asset Center**: Track expenses, income, transfers, multi-account balances, budgets, and CSV exports alongside **My Assets (physical items)** — calculating holding days, depreciation, payback progress, and **daily cost**. Big purchases can auto-create items, and selling an item automatically logs resale income, with one-tap privacy masking. |
| **AI chatbots feel bolted on and disconnected from your work** | **All-document AI Copilot + private RAG + MCP Server**: Context-aware AI writing across document types with reviewable edits, local-first RAG (Ollama compatible), AI chat archiving, and an **MCP Server extended to multi-doc types, Mind Maps, and Excel** for Claude Code / Cursor / VS Code. |
| **Subscription fatigue, broken offline mode & rigid UI** | **100% self-hosted + offline-first + fluid frosted Bento UI**: Deploy on Docker, Feiniu fnOS, or UGREEN UGOS with reliable offline sync receipts; enjoy the refreshed Bento UI, **show/hide & drag-reorder all 15 sidebar modules** (synced per account), and switch to Mobile Lite Mode on phones. |

## Screenshots

These screenshots were taken from the Nowen Note v1.6.3 branch. [Browse all 70 screenshots in English and Chinese](./docs/screenshots/v1.6.3/).

### Desktop

| Daily records | Finance and assets |
| :---: | :---: |
| ![Daily records](./docs/screenshots/v1.6.3/01-桌面端/06-日记.png) | ![Finance and assets](./docs/screenshots/v1.6.3/01-桌面端/11-财务.png) |

| Mind maps | AI knowledge Q&A |
| :---: | :---: |
| ![Mind maps](./docs/screenshots/v1.6.3/01-桌面端/08-思维导图.png) | ![AI knowledge Q&A](./docs/screenshots/v1.6.3/01-桌面端/09-AI知识问答.png) |

### Mobile

| Note list | Reading view | Navigation drawer |
| :---: | :---: | :---: |
| ![Note list](./docs/screenshots/v1.6.3/02-移动端/00-笔记列表.png) | ![Reading view](./docs/screenshots/v1.6.3/02-移动端/00b-笔记阅读.png) | ![Navigation drawer](./docs/screenshots/v1.6.3/02-移动端/14-侧栏导航.png) |

### Mobile Lite Mode

The Lite Mode screenshots use the Chinese interface.

| Note list | Reading view | Contents | More tools |
| :---: | :---: | :---: | :---: |
| ![Note list](./docs/screenshots/v1.6.3/05-移动端-精简模式/01-笔记列表.png) | ![Reading view](./docs/screenshots/v1.6.3/05-移动端-精简模式/02-笔记阅读.png) | ![Contents](./docs/screenshots/v1.6.3/05-移动端-精简模式/03-目录.png) | ![More tools](./docs/screenshots/v1.6.3/05-移动端-精简模式/04-更多.png) |

## Website and demo

- Official website: <https://nowen.cn/>
- Nowen Note product overview: <https://nowen.cn/#/note>
- Multi-platform download center: <https://nowen.cn/#/note/download>
- Documentation and help center: <https://nowen.cn/#/note/tutorials>
- Demo: <https://note.nowen.cn/>
- Username: `demo` / Password: `demo123456`

> The demo is reset periodically. Do not store private or important data in it.

## Quick deployment

### Docker Compose (recommended)

Docker Engine and Docker Compose v2 are required.

```bash
git clone --branch v1.6.7 https://github.com/cropflre/nowen-note.git
cd nowen-note
docker compose up -d
```

Open `http://<server-ip>:3001`.

Default administrator account:

```text
Username: admin
Password: admin123
```

> Change the default password immediately. Public deployments should also use HTTPS, backups, a correct public origin, and restricted CORS settings.

### Cloudflare Workers free one-click deploy (no server required, experimental)

No server or NAS? Deploy directly to **Cloudflare Workers Free + SQLite Durable Objects** (no credit card or custom domain required):

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cropflre/nowen-note/tree/v1.6.7/deploy/cloudflare)

1. Click the button above and sign in to a free Cloudflare account (authorize GitHub when prompted).
2. Set `ADMIN_PASSWORD` (at least 8 characters) as the initial password for `admin`.
3. Deploy and open the generated `*.workers.dev` URL, then sign in with `admin` and your password.

- **Step-by-step guide & AI Agent one-click install prompt**: [docs/tutorials/cloudflare-deploy.md](./docs/tutorials/cloudflare-deploy.md)
- **Deployment details & limits**: [deploy/cloudflare/README.md](./deploy/cloudflare/README.md) (supports sign-in, notebooks, notes, tags, knowledge tree, search, and SQLite attachments capped at 900 MB; for realtime collaboration, plugins, reminders, full cross-device sync, backup/restore, and AI, use the full Docker deployment above)

### UGREEN NAS / Feiniu NAS remote connection and sign-in

Nowen Note can be deployed on **UGREEN NAS (UGOS / UGOS Pro)** and **Feiniu NAS (fnOS)**. v1.6.7 ships one AMD64 / ARM64 Docker `.fpk` for fnOS; UGREEN users can use Docker Compose. No native fnOS FPK or UGREEN UPK is included in this release.

After the service starts:

- **LAN access:** Open `http://<nas-lan-ip>:3001` in a browser.
- **Remote access:** Enter the NAS public domain, IPv4 address, or IPv6 service address in the web, desktop, or Android client, then sign in.
- **Public deployment:** Configure an HTTPS reverse proxy. Do not expose an unencrypted HTTP service directly to the internet.

See available packages in [GitHub Releases](https://github.com/cropflre/nowen-note/releases).

Check status and logs:

```bash
docker compose ps
docker compose logs -f --tail=200 nowen-note
```

### HTTPS deployment (optional)

Reuse an existing Nginx, Lucky, or NAS reverse proxy if available. For a new deployment, the companion Caddy template automatically obtains and renews certificates. It requires Docker Compose **2.24.4+**, a correctly resolved public domain, and reachable ports 80/443.

Set `NOWEN_DOMAIN=note.example.com` in `.env`, then run:

```bash
docker compose -f docker-compose.yml -f docker-compose.https.yml config --quiet
docker compose -f docker-compose.yml -f docker-compose.https.yml up -d
```

Open `https://note.example.com`. The template removes the application's host port 3001 mapping, sets the public share origin, and persists Caddy certificates. Keep specifying both files for subsequent management commands.

For an existing instance, retain its Compose project name and data mounts, back up before switching, and reconnect clients using the domain once HTTPS is ready. See [HTTPS deployment and acceptance](./docs/https-deployment.md) for prerequisites, existing-proxy examples, and verification steps.

### Upgrade from an earlier release

Create a full backup first and confirm that both the database and attachment directory are persisted.

To pin the image to v1.6.7, set `NOWEN_IMAGE_TAG=v1.6.7` in your Compose `.env` file, then run the following commands. Published tags are listed on [Docker Hub](https://hub.docker.com/r/cropflre/nowen-note/tags).

```bash
docker compose pull
docker compose up -d
```

> [!IMPORTANT]
> **Before upgrading, create a full backup and verify persistent database and attachment storage.** Docker / NAS users should keep an independent backup; image rollback does not restore the database. See the [changelog](https://github.com/cropflre/nowen-note/blob/v1.6.7/CHANGELOG.md) and [public releases](https://github.com/cropflre/nowen-note/releases).

### Managed Docker updates (optional)

Managed updates only support the official [`docker-compose.yml`](./docker-compose.yml) and are disabled by default. The main application container does not mount the Docker socket; a separate restricted updater container performs the update.

```bash
cp .env.example .env
printf '\nNOWEN_UPDATER_TOKEN=%s\n' "$(openssl rand -hex 32)" >> .env
NOWEN_IMAGE_TAG=v1.6.7 docker compose --profile updater up -d
```

Administrators can then run preflight checks, create a full backup, update, verify health, and roll back the image from Settings → About → Version.

> Rolling back an image does not roll back the database. Keep independent production backups.

See [Docker online update and recovery](./docs/docker-online-update.md).

### Run only the main container

```bash
docker run -d \
  --name nowen-note \
  --restart unless-stopped \
  -p 3001:3001 \
  -e TZ=Asia/Shanghai \
  -v /opt/nowen-note/data:/app/data \
  cropflre/nowen-note:v1.6.7
```

## Core capabilities (v1.6.7)

| Module | Current capabilities |
| --- | --- |
| **Unified knowledge tree & native Office** | Mix folders, Rich Text, Markdown, **Word (DOCX), Excel (XLSX / spreadsheets), PowerPoint (PPTX), TXT, and Mind Maps** in one unlimited hierarchy with root-level docs, drag-sorting, DOCX/PPTX/XLSX import & export, Markdown-to-PPT generation, and Excel Sync V2 + read-only sharing. |
| **Dual-mode fast editing** | Tiptap 3 Rich Text & CodeMirror 6 Markdown with per-note conversion, **3-tier virtualized long-document rendering & single-section editing**, live/split preview, outlines, tables, code blocks, KaTeX, Mermaid, footnotes, Callouts, inline comments, image editing, reading-position restore, and version history. |
| **Finance & Asset Center** | Fast ledger for expenses, income, transfers, and balance adjustments across multiple accounts with monthly budgets and CSV export; **My Assets** tracks purchase/extra cost, depreciation, holding days, payback progress, and daily cost, linking purchases to items and resale income back to accounts with one-tap privacy masking. |
| **All-document AI & MCP ecosystem** | **Upgraded all-document AI Writing Copilot** (continue, polish, translate, summarize, reviewable diffs) supporting OpenAI-compatible APIs, Qwen, Gemini, DeepSeek, Doubao, and Ollama; local-first RAG Q&A, AI Quick Capture, AI conversation archive, and an **MCP Server covering multi-doc types, Mind Maps, Excel, tasks, files, and automations** (Claude Code / Cursor / VS Code). |
| **Fluid Bento UI & customization** | Refreshed **frosted Bento UI** across light and dark themes; **all 15 sidebar entries support show/hide and drag-and-drop reordering** synced across devices; Standard / Three-Column / Focus desktop layouts plus one-tap Mobile Lite Mode. |
| **Tasks & daily records** | Hierarchical tasks with List, Kanban, Calendar, Gantt/timeline, time blocks, dependencies, recurrence, reminders, templates, My Day, Inbox, habits, AI task generation, and Excel/Markdown exports; unified Daily Records for Moments, calendar, encrypted journals, and AI weekly/monthly digests. |
| **Knowledge organization & search** | Colored tags, favorites, pinning, permission-aware full-text search, scoped directory search, in-document find & replace, bidirectional links, block references, backlinks, and knowledge graph. |
| **Collaboration, permissions & sharing** | Yjs + WebSocket real-time collaboration, workspace invitations & user-group ACLs, @mentions, folder passwords, Restricted mode, share passwords/expiry, guest comments, and public knowledge spaces. |
| **File center & object storage** | Explorer-style folders, masonry view, tags, smart folders, multi-select batch actions, recycle bin with reference protection, external image localization, and AI file organization; supports local disk plus S3, Cloudflare R2, and MinIO. |
| **Offline-first sync & reliability** | Yjs persistence confirmation, per-note sync receipts, incremental desktop/mobile sync, draft recovery, corrupted attachment quarantine/repair, and account-synced timezone preferences. |
| **Migration, backups & security** | Import from Markdown, Word, URLs, WeChat, SingleFile HTML, Notion, SiYuan, Obsidian, Logseq, and Xiaomi Notes; automated local backups, verified ZIP restore, email & encrypted WebDAV backups, device-aware 2FA, login history, and safe Docker online update/rollback. |
| **Cross-platform & developer APIs** | Web, Electron (Windows / macOS / Linux), Android, iOS project, HarmonyOS project, Docker, UGREEN UGOS, and Feiniu fnOS with in-app hot updates; OpenAPI 3.0, TypeScript SDK, CLI, Webhooks, Extension Center, Personal App Studio, and browser clipper. |

## Connect AI clients to Nowen Note (MCP Server)

The Nowen Note MCP Server connects to Claude Code, Cursor, VS Code, and other compatible clients. It exposes notes, scoped knowledge-tree resources, personal tasks/projects, personal file management, and personal automations **within Personal API Token permissions**. A token can access selected team notebooks within the member’s current team role and folder permissions. Sensitive mutations require explicit authorization, preview/confirmation, and concurrency revision checks; dangerous capabilities are disabled by default.

- [MCP Server installation and team-space authorization](./docs/tutorials/mcp.en.md)
- [中文安装教程](./docs/tutorials/mcp.md)
- [Standalone nowen-mcp package README](./packages/nowen-mcp/README.md)

The supported source-build launcher uses Node.js 24.22.1+ (24.x LTS) and `packages/nowen-mcp/bin/nowen-mcp.mjs`. Do not point clients directly to the internal `dist/scoped-entry.js`. The normal transport is stdio; v1.5.2 also introduces **explicitly enabled, authenticated, loopback-only Streamable HTTP**. Create a separate least-privilege token for each client; never embed administrator passwords in MCP configurations.

## Recent releases

### v1.6.7 highlights (released December 28, 2026)

- **Performance.** Improves lazy loading, large-library navigation and search, initial sync, and long-document editing. Pre-release measurement of the Chinese Web first screen recorded about 30% fewer script download bytes; actual speed depends on device, data, and network.
- **Sync and data protection.** Distinguishes local saves from server-confirmed sync, retries offline edits and attachments, improves revoked-workspace conflict recovery and export, and fixes stale overwrites and lost keystrokes.
- **Editors and daily workspace.** Adds a dedicated Favorites page and recurring schedules, sidebar drag ordering and context actions, rich-text heading folding, mind-map node images and lightweight rich content, and improved table controls.
- **Mobile and desktop.** Improves Android offline editing, attachment transfers and filtered search; desktop supports independent local use and per-account sync isolation. Completes more of the five-language UI and desktop menus.
- **AI, MCP and security.** Adds Gemini OAuth, scoped extended read access for ChatGPT and Gemini, and fixes sync administration, sharing identity, scoped tokens and protected-folder authorization. Earlier releases should be upgraded promptly.

[v1.6.7 release notes and downloads](https://github.com/cropflre/nowen-note/releases/tag/v1.6.7) · [Official download center](https://nowen.cn/#/note/download) · [Docker Hub v1.6.7](https://hub.docker.com/r/cropflre/nowen-note/tags?name=v1.6.7)

GitHub includes Windows setup/portable EXEs, macOS Apple Silicon and Intel packages, Linux x64 AppImage/DEB, Android APK/AAB, and the fnOS Docker FPK. Docker Hub offers AMD64 and ARM64. HarmonyOS, Microsoft Store and browser clippers follow their own distribution schedules. This release includes no iOS installer, UGREEN UPK or separate clipper ZIP.

> [!IMPORTANT]
> **Back up the database, attachments and deployment configuration before upgrading, and verify recovery.** A migrated database cannot be opened by v1.6.6 or earlier; restoring the pre-upgrade backup is required to roll back. Android requires the complete APK, not only in-app hot updates. The macOS packages are not Apple Developer ID-signed or notarized, and the direct Windows EXEs are unsigned. fnOS port 3501 listens on IPv4 only.

### Earlier highlights

- **v1.6.6** (2026-12-19) improved autosave, rich-text typography, small-screen tasks, and MCP OAuth. [Release notes](https://github.com/cropflre/nowen-note/releases/tag/v1.6.6)

- **v1.6.5** (2026-12-14) added Markdown inline preview, mind-map flowcharts, and desktop quick notes and tasks. [Release notes](https://github.com/cropflre/nowen-note/releases/tag/v1.6.5)

- **v1.6.2** (2026-11-26) added Word, PowerPoint, and Excel editing and improved NAS sync, attachments, and team collaboration. [Release notes](https://github.com/cropflre/nowen-note/releases/tag/v1.6.2)

- **v1.6.1** (2026-11-23) introduced in-app hot updates for Windows, macOS, Linux, and Android and improved editing, sharing, and sign-in. [Release notes](https://github.com/cropflre/nowen-note/releases/tag/v1.6.1)

- **v1.6.0** (2026-11-21) updated the extension center and settings, improved note imports, AI chat archiving, and Moment attachments, and expanded MCP team-space authorization and personal task operations. [Release notes](https://github.com/cropflre/nowen-note/releases/tag/v1.6.0)
- **v1.5.5** (2026-11-09) improved two-way sync across web, desktop, and Android, knowledge-tree conflict recovery, and desktop startup. [Release notes](./docs/releases/v1.5.5.md)
- **v1.5.4** (2026-11-02) introduced reviewable AI edits and Markdown chapter folding and improved attachment recovery and offline use on desktop. [Release notes](./docs/releases/v1.5.4.md)
- **v1.5.3** (2026-10-23) improved editing, image handling, encryption controls, calendars and reminders, and cross-platform stability. [Release notes](https://github.com/cropflre/nowen-note/releases/tag/v1.5.3)
- Earlier: See the [v1.5.1 release notes](https://github.com/cropflre/nowen-note/releases/tag/v1.5.1) for task reminders, AI actions, Android sync, and encrypted-note safeguards, or the [full changelog](https://github.com/cropflre/nowen-note/blob/v1.6.7/CHANGELOG.md) for historical updates.

## Data, backups, and configuration

### Persistent directory

The persistent directory inside the container is **`/app/data`**, not `/data`. The default Compose file uses the `nowen-note-data` Docker volume.

```text
/app/data/
├── nowen-note.db
├── attachments/
├── backups/
├── fonts/
└── .jwt_secret
```

- SQLite is the default production database at `/app/data/nowen-note.db`.
- Attachments are stored under `/app/data/attachments` and organized by `YYYY/MM`.
- Automatic backups are stored under `/app/data/backups` by default.
- Map `BACKUP_DIR` to an independent physical disk and follow a 3-2-1 backup strategy for production.
- Third-party image-host uploads are retired. New images use the attachment system; historical remote images can be migrated.
- PostgreSQL adaptation and migration are still under validation. Production deployment and recovery remain based on SQLite.

### Common environment variables

See [`.env.example`](./.env.example) for the complete template.

| Variable | Default | Purpose |
| --- | --- | --- |
| `NOWEN_PORT` | `3001` | Exposed Compose port |
| `NOWEN_DOMAIN` | empty | Public hostname used by the optional Caddy HTTPS template |
| `TZ` | `Asia/Shanghai` | Container timezone |
| `PUBLIC_WEB_ORIGIN` | empty | Public or reverse-proxy origin used to generate share links |
| `FILE_PUBLIC_ORIGIN` | inherits `PUBLIC_WEB_ORIGIN` | Optional public origin used when copying File Manager / image-host direct links; uploads, previews, and owner downloads keep using the current server connection |
| `JWT_SECRET` | generated and persisted | Session signing and fallback encryption; must match across instances |
| `BACKUP_DIR` | `/app/data/backups` | Automatic backup directory |
| `BACKUP_WEBDAV_ENCRYPTION_KEY` | falls back to `JWT_SECRET` | Encrypts stored WebDAV credentials; use a dedicated production key |
| `CORS_ORIGINS` | native client origins | Additional comma-separated web origins |
| `MAX_ATTACHMENT_SIZE_MB` | `100` | Maximum attachment size |
| `ATTACHMENT_STORAGE` | `local` | Set to `s3` for S3/R2/MinIO |
| `CALENDAR_EXPORT_ENCRYPTION_KEY` | empty | Encrypts calendar S3 export credentials |
| `NOWEN_PLUGIN_OPEN_MODE` | `1` | Plugins installed by an administrator get their declared permissions and start at once; set to `0` to restore per-plugin approval and the previous limits |
| `NOWEN_UPDATER_TOKEN` | empty | Enables the managed Docker updater |

- [Object storage](./docs/object-storage.md)
- [WebDAV backup](./docs/webdav-backup.md)
- [Email backup](./docs/backup-email-smtp.md)

## Client and platform status

| Platform | Distribution / build | Status |
| --- | --- | --- |
| **Web / Docker** | Docker Hub or source build | Recommended deployment; supports `amd64`, `arm64`, or multi-architecture images |
| **Windows / macOS / Linux** | [GitHub Releases](https://github.com/cropflre/nowen-note/releases) or `npm run electron:build` | Electron client can connect to a remote service or use the local backend |
| **Android** | Release APK or Capacitor build under `frontend/` | Actively maintained; system share import, Markdown file import, immersive editing, mobile knowledge tree, gesture image preview, native task reminders, and remote NAS service sign-in |
| **iOS** | Capacitor project and GitHub Actions/TestFlight flow | Requires Apple signing and a developer account; see [iOS release guide](./docs/iOS-Release.md) |
| **HarmonyOS** | Open [`nowen-harmony/`](./nowen-harmony/) in DevEco Studio | ArkTS + ArkWeb MVP; some native capabilities are still being completed |
| **fnOS** | `.fpk` in Releases | From v1.6.2, one package supports AMD64 and ARM64. After deployment, connect and sign in using a LAN or public service address. |
| **UGREEN UGOS** | `.upk` in Releases or build scripts | Supports UGREEN NAS installation, depending on device architecture and app installation support; after deployment, connect and sign in using a LAN or public service address. |
| **Other NAS** | Docker Compose | Synology, QNAP, ZSpace, and similar devices can use the Docker deployment |

> Available packages vary by release. Check [GitHub Releases](https://github.com/cropflre/nowen-note/releases).

Desktop builds require macOS 12 (Monterey) or later; macOS 11 users will not be offered this version through automatic updates. See the [Node 24 migration notes](./docs/node24-upgrade.md).

## Local development

Requires Node.js 24.22.1+ (24.x LTS), npm, and Git. Electron and native builds also require platform toolchains.

```bash
git clone --branch v1.6.7 https://github.com/cropflre/nowen-note.git
cd nowen-note
npm install
npm run install:all
```

Start two terminals:

```bash
npm run dev:backend
```

```bash
npm run dev:frontend
```

Open `http://localhost:5173`.

Common commands:

```bash
npm run build:all
npm run electron:dev
npm run electron:build
(cd backend && npm test)
(cd frontend && npm run test:run)
```

Android:

```bash
cd frontend
npm run cap:build
npx cap open android
```

> Web, Electron, and mobile builds use Node.js 24.22.1 (24.x LTS). Run `nvm install && nvm use` to select the project version.

iOS:

```bash
npm run cap:sync:ios
npm run cap:open:ios
```

## Technology stack

| Layer | Main technologies |
| --- | --- |
| **Frontend** | React 19, TypeScript, Vite 5, Tailwind CSS, Tiptap 3, CodeMirror 6, Yjs, IndexedDB |
| **Backend** | Node.js 24 LTS, Hono 4, WebSocket, better-sqlite3, FTS5, sqlite-vec, sharp |
| **Desktop** | Electron 43, electron-builder, electron-updater |
| **Mobile** | Capacitor 8 for Android/iOS, ArkTS + ArkWeb for HarmonyOS |
| **Storage and backup** | SQLite, local attachments, S3/Cloudflare R2/MinIO, email and WebDAV backups; PostgreSQL is under validation |
| **Developer APIs** | OpenAPI 3.0, TypeScript SDK, CLI, MCP Server, Webhook |

## Repository layout

```text
nowen-note/
├── frontend/       # React web app and Capacitor clients
├── backend/        # Hono APIs, database, sync, and background tasks
├── electron/       # Electron main process and packaging
├── packages/       # SDK, CLI, MCP, and developer packages
├── nowen-harmony/  # HarmonyOS ArkTS / ArkWeb client
├── docs/           # Deployment, tutorials, and design documents
└── scripts/        # Build, migration, packaging, and release scripts
```

## AI Skills for users and contributors

This repository provides [Agent Skills](./.agents/skills/) for different uses. **A Skill is guidance for an AI assistant, not an authenticated connection to your server; it contains no private notes or API credentials.**

- **[nowen-note](./.agents/skills/nowen-note/SKILL.md)**: for people who want AI to search, read, create and organize their own notes using authorized MCP tools or an already configured CLI.

Matching copies are available under [`.claude/skills/`](./.claude/skills/) for clients that use that layout. Copy the relevant Skill to the directory supported by your AI client, or ask the agent to read the appropriate `SKILL.md`. **Automatic Skill discovery is client-dependent.**

To **actually access a personal knowledge base**, follow the [MCP setup guide](./docs/tutorials/mcp.en.md) and grant a restricted Personal API Token. Installing a Skill alone does not grant access to your notes.


## Documentation

- [Nowen official website](https://nowen.cn/)
- [Nowen download center](https://nowen.cn/#/note/download)
- [Nowen official help center](https://nowen.cn/#/note/tutorials)
- [MCP Server installation and usage](./docs/tutorials/mcp.en.md)
- [Editor Agent P0 usage and limitations (development branch)](./docs/user/editor-agent.md)
- [MCP Server 中文安装教程](./docs/tutorials/mcp.md)
- [Tutorial center](./docs/tutorials/README.md)
- [Feature overview](https://nowen.cn/#/note/features)
- [Installation and troubleshooting](https://nowen.cn/#/note/faq)
- [API documentation](https://nowen.cn/#/note/api)
- [Deployment guide](./docs/deployment.md)
- [Docker update and recovery](./docs/docker-online-update.md)
- [WebDAV backup](./docs/webdav-backup.md)
- [Object storage](./docs/object-storage.md)
- [Email backup](./docs/backup-email-smtp.md)
- [ARM64 deployment](./docs/deploy-arm64.md)
- [iOS release guide](./docs/iOS-Release.md)
- [Release Center build and publishing responsibilities](./docs/architecture/release-center.md)
- [Historical GitHub desktop asset collection flow (not the current publisher)](./docs/releases/github-release-assets.md)
- [Privacy policy](./docs/PRIVACY.md)
- [Browser clipper](https://chromewebstore.google.com/detail/nowen-note-web-clipper/nglkodhfdbnfielchjpkjhenfaecafpg)
- OpenAPI is available at `/api/openapi.json` after startup.

## Current boundaries

- **Database:** SQLite is the fully supported production default. PostgreSQL adapters, schemas, and partial dual-database tests exist, but production switching is not yet enabled.
- **Format conversion:** Rich-text/Markdown conversion preserves major structures where possible. Highly customized HTML, complex extension nodes, or third-party syntax may still require manual review.
- **WebDAV:** Used for completed backup files, not real-time sync, live database storage, or attachment hosting. Remote retention must be managed separately.
- **Managed Docker updates:** Only support the official managed Compose deployment.
- **Third-party image hosting:** Upload integration is retired; only historical configuration cleanup and image migration remain.
- **macOS:** Unsigned or unnotarized packages may require removing quarantine attributes; see the desktop tutorial.
- **Mobile:** Android has the most complete maintenance coverage. iOS and HarmonyOS distribution, signing, and some native bridges remain platform-dependent.
- **Releases:** Features and packages move quickly; refer to Releases, in-app version info, and [CHANGELOG.md](https://github.com/cropflre/nowen-note/blob/v1.6.7/CHANGELOG.md).

## Releases

The README documents stable capabilities, recent highlights, and deployment. Complete commit-level history remains in the changelog.

- [Latest release](https://github.com/cropflre/nowen-note/releases/latest)
- [Full changelog](https://github.com/cropflre/nowen-note/blob/v1.6.7/CHANGELOG.md)
- [Issues and roadmap](https://github.com/cropflre/nowen-note/issues)

## Contributing

Issues, feature suggestions, and pull requests are welcome. Before submitting code, run at least:

```bash
npm run build:all
(cd backend && npm test)
(cd frontend && npm run test:run)
```

Feedback channels:

- [GitHub Issues](https://github.com/cropflre/nowen-note/issues)
- QQ group: `1093473044`

## Friends & Community

- [LINUX DO](https://linux.do/) — Sincere, friendly, united, and professional tech community

## Support the project

If Nowen Note helps you, sponsorship supports continued maintenance and development.

<table align="center">
  <tr>
    <th>WeChat</th>
    <th>Alipay</th>
  </tr>
  <tr>
    <td align="center"><img src="./frontend/src/assets/sponsor/weixin.jpg" alt="WeChat sponsorship QR code" width="260" /></td>
    <td align="center"><img src="./frontend/src/assets/sponsor/zhifubao.png" alt="Alipay sponsorship QR code" width="260" /></td>
  </tr>
</table>

Read the [author's note](./AUTHOR_STORY.md).

## License

Nowen Note's own code in the **v1.6.7 release** is available under [GNU AGPLv3 only](https://github.com/cropflre/nowen-note/blob/v1.6.7/LICENSE) or a [separate commercial license](https://github.com/cropflre/nowen-note/blob/v1.6.7/COMMERCIAL.md). Self-hosting, business use and paid services are permitted subject to the applicable license; third-party components retain their own terms. Prior GPLv3 grants remain valid. The source snapshot on main remains governed by its own [LICENSE](./LICENSE).

[Full scope and corresponding source](https://github.com/cropflre/nowen-note/blob/v1.6.7/LICENSING.md) · [Commercial inquiries](mailto:nowenlab@qq.com)

<!-- CHANGELOG:BEGIN -->
<!-- Detailed release history lives in CHANGELOG.md. Keep the README focused on stable capabilities and recent highlights. -->
<!-- CHANGELOG:END -->
