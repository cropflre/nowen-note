# 飞牛 fnOS 原生版（非 Docker）FPK 应用包构建

将弄文笔记（Nowen Note）打包为**不依赖 Docker** 的飞牛 fnOS 原生 `.fpk` 应用包，内置 Node.js 24（Debian 12 glibc）、精简静态 FFmpeg、后端与预压缩前端资源。默认产出 `platform = all` 的 **x86_64 + ARM64 双架构合一通用 `.fpk`**（启动时根据 `uname -m` 自动适配宿主机 CPU 架构，单包即可上传飞牛应用中心），同时也支持按需构建单架构调试包。

> 本目录与现有 Docker 版 [scripts/fpk/](../fpk/README.md) 完全独立，互不影响。

## 为什么提供原生版？

- **免拉取 Docker 镜像**：离线可安装，彻底绕开国内 Docker Hub 网络超时 / `EOF` 问题。
- **更低资源占用**：省去容器层与额外镜像存储，对小内存 x86 NAS 和 ARM 盒子更友好。
- **最小权限运行**：以 `run-as = package` 非 root 账号运行，只读写应用专属持久化数据目录。

## 前置条件

1. **Docker + Buildx**（用于基于 `debian:12` / `alpine:3.23` 交叉构建目标架构原生依赖与静态 FFmpeg）。
2. **Node.js 24.22.1+**（本地运行打包脚本与图标生成）。
3. **fnpack 工具**（正式产出 `.fpk` 时需要；若仅执行 `--stage-only` 验证构建产物可先不准备）：
   - 下载地址：<https://developer.fnnas.com/>
   - 放到项目根目录（如 `fnpack-1.2.1-darwin-arm64` / `fnpack-1.2.1-linux-amd64`）或通过环境变量 `FNPACK_BIN` 指定。

## 一、快速构建

```bash
# 仅构建并校验 x86_64 工作目录（含在干净 debian:12-slim 容器内实测非 root 启停）
npm run fpk:native -- --arch x86 --stage-only --verify-in-debian

# 构建并打包 x86_64 原生 .fpk（需已准备 fnpack）
npm run fpk:native -- --arch x86

# 构建并打包 arm64 原生 .fpk
npm run fpk:native -- --arch arm

# 一次构建双架构原生 .fpk
npm run fpk:native -- --arch all
```

### 复用已有运行时目录（修改模板快速重打）

```bash
npm run fpk:native -- --arch x86 --runtime-dir dist-fpk-native/runtime-x86_64
```

### 可选环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `FPK_NATIVE_VERSION` | `package.json.version` | 写入 `manifest` 的纯 `X.Y.Z` 版本号 |
| `FPK_NATIVE_APPNAME` | `nowen-note` | 应用唯一标识（若需与 Docker 版并行测试可设为 `nowen-note-native`） |
| `FPK_NATIVE_DISPLAY_NAME` | `弄文笔记` | 飞牛桌面与应用中心显示名称 |
| `FPK_NATIVE_PORT` | `3501` | 默认监听端口（1024–65535） |
| `FPK_NATIVE_OUT_DIR` | `dist-fpk-native` | 构建输出目录 |
| `FNPACK_BIN` | 自动探测 | `fnpack` 可执行文件绝对路径 |

## 二、目录结构与运行机制

```text
scripts/fpk-native/
├── Dockerfile.runtime       # Debian 12 glibc 运行时 + 静态精简 FFmpeg 多架构构建器
├── build-fpk-native.mjs     # 一键构建、校验与 fnpack 打包脚本
├── lib.mjs                  # 参数校验、模板渲染与目录契约检查
├── README.md                # 本文档
└── template/
    ├── manifest             # platform=x86|arm, service_port, checkport=true
    ├── config/
    │   ├── privilege        # run-as=package（非 root 最小权限）
    │   └── resource         # 仅声明 data-share（不含 docker-project）
    ├── cmd/
    │   ├── main             # 原生进程守护（start/stop/restart/status + 密钥持久化 + schema 预检）
    │   └── *_init/*_callback
    └── app/
        └── ui/config        # 飞牛桌面 Web 入口
```

### 只读程序目录与持久化数据隔离

- 程序本体位于 `${TRIM_APPDEST}`（只读，升级时由飞牛覆盖替换）。
- 首次启动优先选择飞牛为本包声明的 `data-share`（`.../data`），没有声明共享路径时使用 `${TRIM_PKGVAR}/data`，并在首次启动后记录于 `${TRIM_PKGVAR}/data-dir.conf`，确保后续升级数据目录不会漂移。
- 启动脚本在 `${TRIM_PKGVAR}/runtime` 下通过符号链接把 `data` 指向持久化目录，并把 `package.json`、`backend`、`frontend`、`packages` 指向 `${TRIM_APPDEST}/server/*`，让后端在完全保持 `server` 模式（不设置 `ELECTRON_USER_DATA`）下零侵入落盘。
- 首次启动会自动生成高熵 `.jwt_secret`（权限 `0600`）并持久保存在数据目录，不写入日志。
- 若检测到数据库 schema 版本高于当前安装包（降级保护，退出码 `78`），自动切换到 `startup-check.js --serve` 提示页，避免强行打开损坏数据。

### 保留数据重装和升级（启动错误 10330）

安装和升级回调共用 [migrate-state.cjs](template/cmd/migrate-state.cjs)，保持 [飞牛要求的包用户模式](https://developer.fnnas.com/docs/faq/)。先停止旧服务，备份配置、密钥、数据库和附件，确保迁移期间没有其他进程读写这些文件。

- 自动迁移范围包括本包的 `etc`、`var` 下的目录配置、日志、PID、更新状态、私有数据，以及本包共享目录下的 `data`。运行目录只调整目录本身。不会根据 `data-dir.conf`、`NOWEN_DATA_DIR` 或用户授权路径递归修改外部目录。
- 旧文件可读、父目录可写时，包用户通过同目录临时副本和原子替换接管文件。请至少预留最大旧文件大小的可用空间。目录及已有可执行文件权限为 `0700`，普通文件和登录密钥为 `0600`。系统持有的共享目录需要给包用户读写和进入权限。
- 旧目录不可用、旧配置不可读或密钥损坏时，启动会停止，并通过 `TRIM_TEMP_LOGFILE` 提示原因。不要删除配置、密钥或数据库来绕过错误。

#### 管理员一次性修复

仅在包用户无法读取旧文件（如 root 独占的 `0600` 密钥）或不能写入旧目录时使用。该工具只支持正式包名 `nowen-note`，需要飞牛已创建同名包用户及应用目录。它从系统账户查询 UID/GID，只认 `/var/apps/nowen-note` 的标准目录和对应存储卷路径，拒绝数据树中的软链接、多重硬链接和特殊文件。它不会启动服务。

1. 在应用中心停用弄文笔记，确认没有旧容器或进程占用该数据库，并完成备份。
2. 将本仓库的 [migrate-state.cjs](template/cmd/migrate-state.cjs) 从可信来源复制到 NAS 仅管理员可写的目录。使用可信、仅管理员可写的 Node.js 24 运行时。不要以 root 执行包用户可改写的脚本或二进制。
3. 在该目录中以管理员身份执行以下命令。根据实际位置替换 Node.js 路径。

```bash
sudo /usr/bin/node ./migrate-state.cjs --repair
```

4. 成功后在应用中心重试安装或升级，用包用户启动。打开 `http://NAS地址:3501/`，检查原账号、笔记正文和附件，编辑一篇测试笔记并重启复核。遇到挂载缺失、链接异常或包用户不存在时先检查系统目录和账户，切勿对整个共享目录执行递归改权。

## 三、测试验证

```bash
# 运行脚本与生命周期单元测试
npm run test:fpk-native

# 在 debian:12-slim 中验证包用户启停、旧数据重装、升级、管理员修复和链接拒绝
npm run fpk:native -- --arch x86 --stage-only --verify-in-debian
```

## 四、通过 GitHub Actions 云端构建与发布

原生 `.fpk` 已作为独立目标 `fpk-native` 接入 [Unified Release Build](../../.github/workflows/release-build.yml)（无需额外 Secrets / Vars，直接复用仓库现有的 `FNPACK_URL` 与 `FNPACK_SHA256`）：

```bash
# 仅构建双架构原生 FPK（x86_64 在 ubuntu-latest，arm64 在 ubuntu-24.04-arm 原生并行构建并在 Debian 12 容器冒烟验证）
bash scripts/release.sh --branch main --version 1.6.4 --target fpk-native --wait

# all 不再包含 fpk-native（官方发布只提供 Docker 版 FPK），需要时显式一起指定
bash scripts/release.sh --branch release/v1.6.4 --version 1.6.4 --target all,fpk-native --wait
```

- 产物名为 `release-fpk-native`，包含单包合一、自动适配 x86_64 / ARM64 的 `nowen-note-native-<version>.fpk`（`platform = all`）。
- 发布时通过 `Publish Verified Release` 自动校验 SHA-256 并上传至 GitHub Release，且 `sync-gitee-release.yml` 会按 `*.fpk` 规则同步至 Gitee Release。

## 五、从 Docker 版切换 / 并存注意事项

- 默认 `FPK_NATIVE_APPNAME=nowen-note` 与现有 Docker 版同包名。**若飞牛 NAS 上已安装 Docker 版，切勿直接覆盖安装**，建议先备份 `/var/apps/nowen-note/shares/nowen-note/data`，或先使用 `FPK_NATIVE_APPNAME=nowen-note-native FPK_NATIVE_PORT=3502` 构建并行测试包验证通过后再迁移数据。
- 实机安装方式：上传生成的 `*.fpk` 到飞牛 NAS →「应用中心」→ 右上角「设置」→「手动安装应用」。
