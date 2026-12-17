import {
    chmodSync,
    cpSync,
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

export const ARCH_SPECS = Object.freeze({
    x86: Object.freeze({
        key: 'x86',
        manifestPlatform: 'x86',
        dockerPlatform: 'linux/amd64',
        fileArch: 'x86_64',
        expectedElfArch: 'x64',
    }),
    arm: Object.freeze({
        key: 'arm',
        manifestPlatform: 'arm',
        dockerPlatform: 'linux/arm64',
        fileArch: 'arm64',
        expectedElfArch: 'arm64',
    }),
});

export function parseTargetArches(raw = 'x86') {
    const normalized = String(raw || 'x86').trim().toLowerCase();
    if (normalized === 'all') return [ARCH_SPECS.x86, ARCH_SPECS.arm];
    const tokens = normalized.split(',').map((t) => t.trim()).filter(Boolean);
    if (tokens.length === 0) return [ARCH_SPECS.x86];

    const seen = new Set();
    const out = [];
    for (const token of tokens) {
        let spec = null;
        if (token === 'x86' || token === 'x64' || token === 'amd64' || token === 'x86_64') {
            spec = ARCH_SPECS.x86;
        } else if (token === 'arm' || token === 'arm64' || token === 'aarch64') {
            spec = ARCH_SPECS.arm;
        } else {
            throw new Error(`不支持的目标架构 "${token}"，请使用 x86、arm 或 all`);
        }
        if (!seen.has(spec.key)) {
            seen.add(spec.key);
            out.push(spec);
        }
    }
    return out;
}

export function validateAppName(appName) {
    const value = String(appName || '').trim();
    if (!/^[a-z0-9][a-z0-9-]{1,47}$/.test(value)) {
        throw new Error(`无效的应用标识 APPNAME="${value}"（仅允许小写字母、数字和连字符，长度 2-48）`);
    }
    return value;
}

export function validateVersion(version) {
    const value = String(version || '').trim().replace(/^v/i, '');
    if (!/^\d+\.\d+\.\d+$/.test(value)) {
        throw new Error(`飞牛 manifest 要求 X.Y.Z 纯版本号，当前收到 "${version}"`);
    }
    return value;
}

export function validateServicePort(port) {
    const num = Number(port);
    if (!Number.isInteger(num) || num < 1024 || num > 65535) {
        throw new Error(`服务端口必须是 1024-65535 的整数（非特权端口），当前收到 "${port}"`);
    }
    return String(num);
}

export function renderTemplateString(content, replacements) {
    let result = content;
    for (const [key, val] of Object.entries(replacements)) {
        result = result.replace(new RegExp(`\\{\\{${key}\\}\\}`, 'g'), String(val));
    }
    const leftover = result.match(/\{\{[A-Z0-9_]+\}\}/g);
    if (leftover) {
        throw new Error(`模板中存在未替换的占位符: ${[...new Set(leftover)].join(', ')}`);
    }
    return result;
}

export function resolveReleaseNotes(projectRoot, version) {
    const changelogPath = join(projectRoot, 'docs', 'releases', 'in-app-changelog.json');
    try {
        if (existsSync(changelogPath)) {
            const data = JSON.parse(readFileSync(changelogPath, 'utf8'));
            const releases = Array.isArray(data) ? data : (Array.isArray(data.releases) ? data.releases : []);
            const hit = releases.find((item) => String(item?.version || '').replace(/^v/i, '') === version);
            if (hit) {
                const summary = hit.summary || hit.title || (Array.isArray(hit.highlights) ? hit.highlights.slice(0, 2).join('；') : '');
                if (summary && typeof summary === 'string') {
                    return summary.replace(/[`\r\n]+/g, ' ').trim();
                }
            }
        }
    } catch {
        // 回退默认摘要
    }
    return '完善笔记体验与运行稳定性，详细更新内容请查看对应版本的官方发布说明。';
}

export function findFnpackBinary(projectRoot, env = process.env, platform = process.platform, arch = process.arch) {
    if (env.FNPACK_BIN && existsSync(env.FNPACK_BIN)) {
        return env.FNPACK_BIN;
    }
    try {
        const entries = readdirSync(projectRoot).filter((f) => f.toLowerCase().startsWith('fnpack'));
        const platTag = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'darwin' : 'linux';
        const archTag = arch === 'x64' ? 'amd64' : arch;

        const exact = entries.find((f) => {
            const lf = f.toLowerCase();
            return lf.includes(platTag) && lf.includes(archTag);
        });
        if (exact) return join(projectRoot, exact);

        const platMatch = entries.find((f) => f.toLowerCase().includes(platTag));
        if (platMatch) return join(projectRoot, platMatch);

        const anyFnpack = entries.find((f) => /^fnpack[-.]/i.test(f));
        if (anyFnpack) return join(projectRoot, anyFnpack);
    } catch {
        // ignore
    }

    for (const name of ['fnpack.exe', 'fnpack']) {
        const candidate = join(projectRoot, name);
        if (existsSync(candidate)) return candidate;
    }
    return null;
}

function findBetterSqliteBindings(nodeModulesDir, archTag) {
    const bindingRoot = join(nodeModulesDir, 'better-sqlite3', 'lib', 'binding');
    if (!existsSync(bindingRoot)) return [];
    const suffix = `-linux-${archTag}`;
    return readdirSync(bindingRoot)
        .filter((name) => name.startsWith('node-v') && name.endsWith(suffix))
        .filter((name) => {
            const addon = join(bindingRoot, name, 'better_sqlite3.node');
            return existsSync(addon) && statSync(addon).size > 0;
        });
}

export function assertStagedNativeFpkDir(workDir, expected) {
    // 包内不需要软链接。cmd/main 在安装后单独创建可写运行目录的链接。
    for (const entry of readdirSync(workDir, { recursive: true, withFileTypes: true })) {
        if (entry.isSymbolicLink()) {
            throw new Error(`原生 FPK 工作目录不得包含软链接: ${join(entry.parentPath, entry.name)}`);
        }
    }
    const isUniversal = expected.platform === 'all';
    const requiredFiles = [
        'manifest',
        'ICON.PNG',
        'ICON_256.PNG',
        'config/privilege',
        'config/resource',
        'cmd/main',
        'cmd/install_init',
        'cmd/install_callback',
        'cmd/migrate-state.cjs',
        'cmd/uninstall_init',
        'cmd/uninstall_callback',
        'cmd/upgrade_init',
        'cmd/upgrade_callback',
        'cmd/config_init',
        'cmd/config_callback',
        'app/ui/config',
        'app/ui/images/icon_64.png',
        'app/ui/images/icon_256.png',
        ...(isUniversal
            ? [
                  'app/bin/x86_64/node',
                  'app/bin/x86_64/ffmpeg',
                  'app/bin/arm64/node',
                  'app/bin/arm64/ffmpeg',
              ]
            : ['app/bin/node', 'app/bin/ffmpeg']),
        'app/server/package.json',
        'app/server/backend/package.json',
        'app/server/backend/dist/index.hardened.js',
        'app/server/backend/dist/startup-check.js',
        'app/server/backend/dist/plugins/runner-child.mjs',
        'app/server/backend/dist/plugins/sandbox-child.mjs',
        'app/server/frontend/dist/index.html',
        'app/server/packages/nowen-mcp/dist/embedded-http.js',
    ];

    for (const rel of requiredFiles) {
        const full = join(workDir, rel);
        if (!existsSync(full) || statSync(full).size <= 0) {
            throw new Error(`原生 FPK 工作目录缺少必要文件或文件为空: ${rel}`);
        }
    }

    if (isUniversal) {
        const nodeModulesDir = join(workDir, 'app', 'server', 'backend', 'node_modules');
        for (const archTag of ['x64', 'arm64']) {
            if (findBetterSqliteBindings(nodeModulesDir, archTag).length === 0) {
                throw new Error(`通用原生 FPK 缺少 better-sqlite3 (${archTag}) 原生绑定`);
            }
            for (const dirRel of [
                join('@img', `sharp-linux-${archTag}`),
                join('@img', `sharp-libvips-linux-${archTag}`),
                `sqlite-vec-linux-${archTag}`,
            ]) {
                if (!existsSync(join(nodeModulesDir, dirRel))) {
                    throw new Error(`通用原生 FPK 缺少原生依赖目录: ${dirRel}`);
                }
            }
        }
        if (existsSync(join(nodeModulesDir, 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node'))) {
            throw new Error('通用原生 FPK 不应残留单架构 better-sqlite3/build/Release/better_sqlite3.node');
        }
    }

    if (existsSync(join(workDir, 'app', 'docker'))) {
        throw new Error('原生 FPK 不应包含 app/docker 目录');
    }

    const manifest = readFileSync(join(workDir, 'manifest'), 'utf8');
    if (manifest.includes('{{')) {
        throw new Error('manifest 存在未渲染的模板占位符');
    }
    const checkManifestField = (key, value) => {
        const re = new RegExp(`^${key}[ \\t]*=[ \\t]*${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[ \\t]*$`, 'm');
        if (!re.test(manifest)) {
            throw new Error(`manifest 字段校验失败：期望 ${key} = ${value}`);
        }
    };
    checkManifestField('appname', expected.appName);
    checkManifestField('version', expected.version);
    checkManifestField('platform', expected.platform);
    checkManifestField('service_port', expected.servicePort);

    const privilege = JSON.parse(readFileSync(join(workDir, 'config/privilege'), 'utf8'));
    if (privilege?.defaults?.['run-as'] !== 'package') {
        throw new Error('config/privilege 必须使用 run-as=package 最小权限');
    }
    if (privilege.username !== expected.appName || privilege.groupname !== expected.appName) {
        throw new Error('config/privilege 的 username/groupname 与 appname 不一致');
    }

    const resource = JSON.parse(readFileSync(join(workDir, 'config/resource'), 'utf8'));
    if (resource['docker-project']) {
        throw new Error('原生 FPK 的 config/resource 不应声明 docker-project');
    }
    if (!resource['data-share']?.shares?.length) {
        throw new Error('原生 FPK 的 config/resource 应声明 data-share 持久化目录');
    }

    const uiConfig = JSON.parse(readFileSync(join(workDir, 'app/ui/config'), 'utf8'));
    const entry = uiConfig?.['.url']?.[`${expected.appName}.Application`];
    if (!entry || String(entry.port) !== String(expected.servicePort)) {
        throw new Error(`app/ui/config 端口与 service_port (${expected.servicePort}) 不一致`);
    }

    const cmdMain = readFileSync(join(workDir, 'cmd/main'), 'utf8');
    if (cmdMain.includes('\r\n')) {
        throw new Error('cmd/main 包含 CRLF 换行符，Linux 飞牛系统无法正常执行');
    }
    if (cmdMain.includes('{{')) {
        throw new Error('cmd/main 存在未渲染的模板占位符');
    }
}

export function mergeStagedNativeFpkDirs({ x86Dir, armDir, outDir, appName, version, servicePort }) {
    assertStagedNativeFpkDir(x86Dir, { appName, version, platform: 'x86', servicePort });
    assertStagedNativeFpkDir(armDir, { appName, version, platform: 'arm', servicePort });

    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    cpSync(x86Dir, outDir, { recursive: true });

    const manifestPath = join(outDir, 'manifest');
    const manifest = readFileSync(manifestPath, 'utf8');
    const updatedManifest = manifest.replace(/^platform[ \t]*=[ \t]*\S+[ \t]*$/m, 'platform              = all');
    if (!/^platform[ \t]*=[ \t]*all[ \t]*$/m.test(updatedManifest)) {
        throw new Error('合并通用原生 FPK 时未能将 manifest platform 更新为 all');
    }
    writeFileSync(manifestPath, updatedManifest, 'utf8');

    const binRoot = join(outDir, 'app', 'bin');
    const x86BinDir = join(binRoot, 'x86_64');
    const armBinDir = join(binRoot, 'arm64');
    mkdirSync(x86BinDir, { recursive: true });
    mkdirSync(armBinDir, { recursive: true });

    for (const tool of ['node', 'ffmpeg']) {
        cpSync(join(x86Dir, 'app', 'bin', tool), join(x86BinDir, tool));
        cpSync(join(armDir, 'app', 'bin', tool), join(armBinDir, tool));
        chmodSync(join(x86BinDir, tool), 0o755);
        chmodSync(join(armBinDir, tool), 0o755);
        rmSync(join(binRoot, tool), { force: true });
    }

    const outNodeModules = join(outDir, 'app', 'server', 'backend', 'node_modules');
    const armNodeModules = join(armDir, 'app', 'server', 'backend', 'node_modules');
    rmSync(join(outNodeModules, 'better-sqlite3', 'build'), { recursive: true, force: true });

    const armBindings = findBetterSqliteBindings(armNodeModules, 'arm64');
    if (armBindings.length === 0) {
        throw new Error('ARM64 stage 缺少 better-sqlite3/lib/binding/node-v*-linux-arm64 原生绑定');
    }
    for (const bindingName of armBindings) {
        cpSync(
            join(armNodeModules, 'better-sqlite3', 'lib', 'binding', bindingName),
            join(outNodeModules, 'better-sqlite3', 'lib', 'binding', bindingName),
            { recursive: true },
        );
    }

    for (const dirRel of [
        join('@img', 'sharp-linux-arm64'),
        join('@img', 'sharp-libvips-linux-arm64'),
        'sqlite-vec-linux-arm64',
    ]) {
        const src = join(armNodeModules, dirRel);
        if (!existsSync(src)) {
            throw new Error(`ARM64 stage 缺少原生依赖目录: ${dirRel}`);
        }
        cpSync(src, join(outNodeModules, dirRel), { recursive: true });
    }

    assertStagedNativeFpkDir(outDir, { appName, version, platform: 'all', servicePort });
    return outDir;
}
