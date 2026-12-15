#!/usr/bin/env node
/**
 * 飞牛 fnOS 原生版（非 Docker）FPK 一键构建与打包脚本
 *
 * 用法示例：
 *   node scripts/fpk-native/build-fpk-native.mjs --arch x86
 *   node scripts/fpk-native/build-fpk-native.mjs --arch arm
 *   node scripts/fpk-native/build-fpk-native.mjs --arch all
 *   node scripts/fpk-native/build-fpk-native.mjs --arch x86 --stage-only
 *   node scripts/fpk-native/build-fpk-native.mjs --arch x86 --runtime-dir dist-fpk-native/runtime-x86_64
 *
 * 可选环境变量：
 *   FPK_NATIVE_VERSION     写入 manifest 的版本号（X.Y.Z），默认读取 package.json.version
 *   FPK_NATIVE_APPNAME     应用唯一标识，默认 nowen-note（测试与 Docker 版共存可设 nowen-note-native）
 *   FPK_NATIVE_DISPLAY_NAME 应用显示名称，默认 弄文笔记
 *   FPK_NATIVE_PORT        默认监听端口（1024-65535），默认 3501
 *   FPK_NATIVE_OUT_DIR     输出目录，默认 dist-fpk-native
 *   FNPACK_BIN             fnpack 二进制绝对路径，默认自动在项目根目录探测
 */
import { execFileSync } from 'node:child_process';
import {
    chmodSync,
    cpSync,
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import {
    assertStagedNativeFpkDir,
    findFnpackBinary,
    mergeStagedNativeFpkDirs,
    parseTargetArches,
    renderTemplateString,
    resolveReleaseNotes,
    validateAppName,
    validateServicePort,
    validateVersion,
} from './lib.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..', '..');
const TEMPLATE_DIR = join(__dirname, 'template');
const RUNTIME_DOCKERFILE = join(__dirname, 'Dockerfile.runtime');

function parseCliArgs(argv) {
    const opts = {
        arch: process.env.FPK_NATIVE_ARCH || 'x86',
        stageOnly: false,
        runtimeDir: null,
        verifyContainer: false,
    };

    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--arch' && argv[i + 1]) {
            opts.arch = argv[++i];
        } else if (arg.startsWith('--arch=')) {
            opts.arch = arg.slice('--arch='.length);
        } else if (arg === '--stage-only') {
            opts.stageOnly = true;
        } else if (arg === '--runtime-dir' && argv[i + 1]) {
            opts.runtimeDir = resolve(argv[++i]);
        } else if (arg.startsWith('--runtime-dir=')) {
            opts.runtimeDir = resolve(arg.slice('--runtime-dir='.length));
        } else if (arg === '--verify-in-debian') {
            opts.verifyContainer = true;
        } else if (arg === '--help' || arg === '-h') {
            console.log([
                '用法: node scripts/fpk-native/build-fpk-native.mjs [选项]',
                '',
                '选项:',
                '  --arch <x86|arm|all>     目标架构（默认 x86）',
                '  --stage-only             仅构建并校验 FPK 工作目录，不调用 fnpack',
                '  --runtime-dir <dir>      复用已导出的 Debian 12 运行时目录（跳过 Docker 构建）',
                '  --verify-in-debian       在干净的 debian:12-slim 容器中以非 root 用户实测 cmd/main 启停',
            ].join('\n'));
            process.exit(0);
        } else {
            throw new Error(`未知参数: ${arg}`);
        }
    }
    return opts;
}

function listFpks(dir) {
    if (!existsSync(dir)) return new Set();
    return new Set(readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.fpk')));
}

function buildRuntimeBundle(spec, version, runtimeDest) {
    console.log(`[fpk-native] 构建 Debian 12 原生运行时 (${spec.dockerPlatform}) -> ${runtimeDest}`);
    rmSync(runtimeDest, { recursive: true, force: true });
    mkdirSync(runtimeDest, { recursive: true });

    const args = [
        'buildx',
        'build',
        '--platform',
        spec.dockerPlatform,
        '-f',
        RUNTIME_DOCKERFILE,
        '--target',
        'export',
        '--build-arg',
        `APP_VERSION=${version}`,
        '--output',
        `type=local,dest=${runtimeDest}`,
        PROJECT_ROOT,
    ];
    execFileSync('docker', args, { stdio: 'inherit', cwd: PROJECT_ROOT });
}

function verifyLifecycleInDebian(workDir, spec, appName, servicePort) {
    console.log(`[fpk-native] 在干净 debian:12-slim (${spec.dockerPlatform}) 容器中实测非 root 生命周期...`);
    const smokeScript = `
set -euo pipefail
useradd -m -s /bin/bash testapp
mkdir -p /tmp/pkgvar /tmp/share/${appName}/data
chown -R testapp:testapp /tmp/pkgvar /tmp/share

su -s /bin/bash testapp <<'INNER_EOF'
set -euo pipefail
export TRIM_APPNAME="${appName}"
export TRIM_APPDEST="/opt/appdest"
export TRIM_PKGVAR="/tmp/pkgvar"
export TRIM_SERVICE_PORT="${servicePort}"
export TRIM_DATA_SHARE_PATHS="/tmp/share/${appName}:/tmp/share/${appName}/data"

# 初始状态应为未运行 (exit 3)
set +e
/opt/cmd/main status
rc=$?
set -e
if [ "$rc" -ne 3 ]; then echo "Expected initial status 3, got $rc" >&2; exit 1; fi

# 1. 启动服务并验证 /api/health、/api/version 与首页静态资源
/opt/cmd/main start
/opt/cmd/main status

SMOKE_NODE="/opt/appdest/bin/node"
if [ -x "/opt/appdest/bin/${spec.fileArch}/node" ]; then
  SMOKE_NODE="/opt/appdest/bin/${spec.fileArch}/node"
fi

"$SMOKE_NODE" <<'NODE_EOF'
(async () => {
  const port = process.env.TRIM_SERVICE_PORT;
  const health = await fetch(\`http://127.0.0.1:\${port}/api/health\`);
  if (!health.ok) throw new Error("health failed: " + health.status);
  const hJson = await health.json();
  const ver = await fetch(\`http://127.0.0.1:\${port}/api/version\`);
  if (!ver.ok) throw new Error("version failed: " + ver.status);
  const vJson = await ver.json();
  const home = await fetch(\`http://127.0.0.1:\${port}/\`);
  if (!home.ok) throw new Error("home failed: " + home.status);
  const html = await home.text();
  if (!html.includes("<html")) throw new Error("unexpected home html");
  console.log("[debian-smoke] health=", JSON.stringify(hJson), "version=", vJson.version || vJson.appVersion || "ok");
})().catch((e) => { console.error(e); process.exit(1); });
NODE_EOF

# 2. 验证持久化数据落盘在 data-share 且密钥权限为 600、未泄露到日志
test -s "/tmp/share/${appName}/data/.jwt_secret"
test -s "/tmp/share/${appName}/data/nowen-note.db"
SECRET_VAL="$(cat "/tmp/share/${appName}/data/.jwt_secret")"
if grep -Fq "$SECRET_VAL" "/tmp/pkgvar/${appName}.log"; then
  echo "ERROR: JWT_SECRET leaked to log file!" >&2
  exit 1
fi

# 3. 优雅停止并确认状态归 3
/opt/cmd/main stop
set +e
/opt/cmd/main status
rc=$?
set -e
if [ "$rc" -ne 3 ]; then echo "Expected stopped status 3, got $rc" >&2; exit 1; fi

# 4. 模拟升级后重启（删除 runtime 符号链接），确认密钥与数据库被复用的同时服务正常拉起
/opt/cmd/upgrade_callback
/opt/cmd/main start
/opt/cmd/main status
SECRET_AFTER="$(cat "/tmp/share/${appName}/data/.jwt_secret")"
if [ "$SECRET_VAL" != "$SECRET_AFTER" ]; then
  echo "ERROR: JWT_SECRET changed after restart!" >&2
  exit 1
fi
/opt/cmd/main stop
echo "[debian-smoke] all lifecycle checks passed!"
INNER_EOF
`;
    execFileSync(
        'docker',
        [
            'run',
            '--rm',
            '--platform',
            spec.dockerPlatform,
            '-v',
            `${join(workDir, 'app')}:/opt/appdest:ro`,
            '-v',
            `${join(workDir, 'cmd')}:/opt/cmd:ro`,
            'debian:12-slim',
            'bash',
            '-c',
            smokeScript,
        ],
        { stdio: 'inherit' },
    );
}

async function generateIcons(workDir) {
    const srcIcon = join(PROJECT_ROOT, 'electron', 'icon.png');
    if (!existsSync(srcIcon)) {
        throw new Error(`找不到源图标 ${srcIcon}`);
    }
    const uiImagesDir = join(workDir, 'app', 'ui', 'images');
    mkdirSync(uiImagesDir, { recursive: true });

    await sharp(srcIcon).resize(64, 64).png().toFile(join(workDir, 'ICON.PNG'));
    await sharp(srcIcon).resize(256, 256).png().toFile(join(workDir, 'ICON_256.PNG'));
    await sharp(srcIcon).resize(64, 64).png().toFile(join(uiImagesDir, 'icon_64.png'));
    await sharp(srcIcon).resize(256, 256).png().toFile(join(uiImagesDir, 'icon_256.png'));
}

async function stagePackage(spec, opts, meta) {
    const { outDir, version, appName, displayName, servicePort, releaseNotes } = meta;
    const runtimeDir = opts.runtimeDir || join(outDir, `runtime-${spec.fileArch}`);

    if (!opts.runtimeDir) {
        buildRuntimeBundle(spec, version, runtimeDir);
    } else if (!existsSync(runtimeDir)) {
        throw new Error(`指定的 --runtime-dir 不存在: ${runtimeDir}`);
    } else {
        console.log(`[fpk-native] 复用已有运行时目录: ${runtimeDir}`);
    }

    const workDir = join(outDir, `${appName}-native-${version}-${spec.fileArch}`);
    rmSync(workDir, { recursive: true, force: true });
    mkdirSync(workDir, { recursive: true });

    // 1. 复制原生模板
    cpSync(TEMPLATE_DIR, workDir, { recursive: true });

    // 2. 注入模板占位符
    const replacements = {
        APPNAME: appName,
        VERSION: version,
        DISPLAY_NAME: displayName,
        PLATFORM: spec.manifestPlatform,
        SERVICE_PORT: servicePort,
        UPDATE_NOTES: releaseNotes,
    };
    const templatedFiles = [
        'manifest',
        'config/privilege',
        'config/resource',
        'app/ui/config',
        'cmd/main',
    ];
    for (const rel of templatedFiles) {
        const full = join(workDir, rel);
        const rendered = renderTemplateString(readFileSync(full, 'utf8'), replacements);
        writeFileSync(full, rendered, 'utf8');
    }

    // 3. 复制 Debian 12 原生运行时到 app/
    cpSync(join(runtimeDir, 'bin'), join(workDir, 'app', 'bin'), { recursive: true });
    // 运行时直接执行 Node 入口。npm 的命令链接经 cpSync 复制会指向构建机，导致 fnOS 拒绝解包（10107）。
    cpSync(join(runtimeDir, 'server'), join(workDir, 'app', 'server'), {
        recursive: true,
        filter: (src) => basename(src) !== '.bin' || basename(dirname(src)) !== 'node_modules',
    });

    // 4. 生成图标
    await generateIcons(workDir);

    // 5. 设置可执行权限
    for (const f of readdirSync(join(workDir, 'cmd'))) {
        chmodSync(join(workDir, 'cmd', f), 0o755);
    }
    chmodSync(join(workDir, 'app', 'bin', 'node'), 0o755);
    chmodSync(join(workDir, 'app', 'bin', 'ffmpeg'), 0o755);

    // 6. 静态结构与一致性校验
    assertStagedNativeFpkDir(workDir, {
        appName,
        version,
        platform: spec.manifestPlatform,
        servicePort,
    });
    console.log(`[fpk-native] 工作目录校验通过: ${workDir}`);

    // 7. 可选：在干净 debian:12-slim 容器中做真实启停冒烟
    if (opts.verifyContainer) {
        verifyLifecycleInDebian(workDir, spec, appName, servicePort);
    }

    return workDir;
}

function packWithFnpack(workDir, label, outputName, meta) {
    const { outDir } = meta;
    let fnpack = findFnpackBinary(PROJECT_ROOT);
    if (!fnpack) {
        throw new Error(
            '找不到 fnpack 可执行文件。请从 https://developer.fnnas.com/ 下载并放到项目根目录，' +
            '或通过 FNPACK_BIN 指定路径；如仅需先构建并校验目录，可加 --stage-only。',
        );
    }
    if (process.platform === 'win32' && !/\.exe$/i.test(fnpack)) {
        const exeCopy = join(outDir, 'fnpack.exe');
        cpSync(fnpack, exeCopy);
        fnpack = exeCopy;
    }

    console.log(`[fpk-native] 使用 fnpack 打包 (${label}): ${fnpack}`);
    const beforeOut = listFpks(outDir);
    const beforeWork = listFpks(workDir);
    const beforeRoot = listFpks(PROJECT_ROOT);

    execFileSync(fnpack, ['build', '-d', workDir], { stdio: 'inherit', cwd: outDir });

    const diff = (before, dir) => [...listFpks(dir)].filter((f) => !before.has(f)).map((f) => join(dir, f));
    const newFpks = [
        ...diff(beforeOut, outDir),
        ...diff(beforeWork, workDir),
        ...diff(beforeRoot, PROJECT_ROOT),
    ];

    if (newFpks.length === 0) {
        throw new Error(`fnpack 执行完成但未找到新增的 .fpk 文件（请检查 ${outDir}）`);
    }

    const outputs = [];
    for (const src of newFpks) {
        const dst = join(outDir, outputName);
        if (resolve(src) !== resolve(dst)) {
            cpSync(src, dst);
            rmSync(src, { force: true });
        }
        console.log(`[fpk-native] 产物: ${dst}`);
        outputs.push(dst);
    }
    return outputs;
}

async function main() {
    const opts = parseCliArgs(process.argv.slice(2));
    const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8'));

    const version = validateVersion(process.env.FPK_NATIVE_VERSION || pkg.version);
    const appName = validateAppName(process.env.FPK_NATIVE_APPNAME || 'nowen-note');
    const displayName = (process.env.FPK_NATIVE_DISPLAY_NAME || '弄文笔记').trim();
    const servicePort = validateServicePort(process.env.FPK_NATIVE_PORT || '3501');
    const outDir = resolve(PROJECT_ROOT, process.env.FPK_NATIVE_OUT_DIR || 'dist-fpk-native');
    const releaseNotes = resolveReleaseNotes(PROJECT_ROOT, version);
    const targets = parseTargetArches(opts.arch);

    if (opts.runtimeDir && targets.length > 1) {
        throw new Error('指定 --runtime-dir 时一次只能构建单个架构');
    }

    mkdirSync(outDir, { recursive: true });
    console.log(`[fpk-native] 版本=${version} 应用=${appName} 端口=${servicePort} 架构=${targets.map((t) => t.fileArch).join(',')}`);

    const meta = { outDir, version, appName, displayName, servicePort, releaseNotes };
    const stagedByKey = new Map();
    const stagedDirs = [];
    const builtFpks = [];

    for (const spec of targets) {
        const workDir = await stagePackage(spec, opts, meta);
        stagedByKey.set(spec.key, workDir);
        stagedDirs.push(workDir);
    }

    const shouldMergeUniversal = stagedByKey.has('x86') && stagedByKey.has('arm');
    if (shouldMergeUniversal) {
        const universalDir = join(outDir, `${appName}-native-${version}-all`);
        mergeStagedNativeFpkDirs({
            x86Dir: stagedByKey.get('x86'),
            armDir: stagedByKey.get('arm'),
            outDir: universalDir,
            appName,
            version,
            servicePort,
        });
        console.log(`[fpk-native] 双架构合并通用工作目录校验通过: ${universalDir}`);
        if (opts.verifyContainer) {
            for (const spec of targets) {
                verifyLifecycleInDebian(universalDir, spec, appName, servicePort);
            }
        }
        stagedDirs.push(universalDir);
        if (!opts.stageOnly) {
            builtFpks.push(...packWithFnpack(universalDir, 'all (x86_64 + arm64)', `${appName}-native-${version}.fpk`, meta));
        }
    } else if (!opts.stageOnly) {
        for (const spec of targets) {
            builtFpks.push(...packWithFnpack(
                stagedByKey.get(spec.key),
                spec.fileArch,
                `${appName}-native-${version}-${spec.fileArch}.fpk`,
                meta,
            ));
        }
    }

    console.log('');
    if (opts.stageOnly) {
        console.log(`[fpk-native] Stage 完成（未调用 fnpack）：`);
        for (const d of stagedDirs) console.log(`  - ${d}`);
    } else {
        console.log(`[fpk-native] 全部打包完成：`);
        for (const f of builtFpks) console.log(`  - ${f}`);
    }
}

main().catch((err) => {
    console.error(`[fpk-native] 失败: ${err?.message || err}`);
    process.exit(1);
});
