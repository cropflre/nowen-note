import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
    chmodSync,
    cpSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readlinkSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    assertStagedNativeFpkDir,
    mergeStagedNativeFpkDirs,
    parseTargetArches,
    renderTemplateString,
    resolveReleaseNotes,
    validateAppName,
    validateServicePort,
    validateVersion,
} from '../fpk-native/lib.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..', '..');
const TEMPLATE_DIR = join(PROJECT_ROOT, 'scripts', 'fpk-native', 'template');

function getFreePort() {
    return new Promise((resolvePort, reject) => {
        const srv = net.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(() => resolvePort(port));
        });
        srv.on('error', reject);
    });
}

function createFakeStagedPackage(rootDir, overrides = {}) {
    const appName = overrides.appName || 'nowen-note';
    const version = overrides.version || '1.6.4';
    const platform = overrides.platform || 'x86';
    const servicePort = String(overrides.servicePort || '3501');

    cpSync(TEMPLATE_DIR, rootDir, { recursive: true });
    const replacements = {
        APPNAME: appName,
        VERSION: version,
        DISPLAY_NAME: '弄文笔记',
        PLATFORM: platform,
        SERVICE_PORT: servicePort,
        UPDATE_NOTES: '测试更新摘要',
    };
    for (const rel of ['manifest', 'config/privilege', 'config/resource', 'app/ui/config', 'cmd/main']) {
        const full = join(rootDir, rel);
        writeFileSync(full, renderTemplateString(readFileSync(full, 'utf8'), replacements), 'utf8');
    }

    const stubFiles = [
        'ICON.PNG',
        'ICON_256.PNG',
        'app/ui/images/icon_64.png',
        'app/ui/images/icon_256.png',
        'app/bin/node',
        'app/bin/ffmpeg',
        'app/server/package.json',
        'app/server/backend/package.json',
        'app/server/backend/dist/index.hardened.js',
        'app/server/backend/dist/startup-check.js',
        'app/server/backend/dist/plugins/runner-child.mjs',
        'app/server/backend/dist/plugins/sandbox-child.mjs',
        'app/server/frontend/dist/index.html',
        'app/server/packages/nowen-mcp/dist/embedded-http.js',
    ];
    for (const rel of stubFiles) {
        const full = join(rootDir, rel);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, 'stub', 'utf8');
    }
    return { appName, version, platform, servicePort };
}

test('架构与输入参数校验', () => {
    assert.deepEqual(
        parseTargetArches('x86').map((s) => s.dockerPlatform),
        ['linux/amd64'],
    );
    assert.deepEqual(
        parseTargetArches('arm64').map((s) => s.manifestPlatform),
        ['arm'],
    );
    assert.deepEqual(
        parseTargetArches('all').map((s) => s.fileArch),
        ['x86_64', 'arm64'],
    );
    assert.throws(() => parseTargetArches('mips64'), /不支持的目标架构/);

    assert.equal(validateAppName('nowen-note'), 'nowen-note');
    assert.equal(validateAppName('nowen-note-native'), 'nowen-note-native');
    assert.throws(() => validateAppName('Nowen_Note'), /无效的应用标识/);

    assert.equal(validateVersion('v1.6.4'), '1.6.4');
    assert.throws(() => validateVersion('1.6.4-beta.1'), /X\.Y\.Z/);

    assert.equal(validateServicePort('3501'), '3501');
    assert.throws(() => validateServicePort('80'), /1024-65535/);
    assert.throws(() => validateServicePort('99999'), /1024-65535/);

    assert.throws(() => renderTemplateString('hello {{MISSING}}', {}), /未替换的占位符/);
    assert.ok(resolveReleaseNotes(PROJECT_ROOT, '1.6.4').length > 0);
});

test('原生 FPK 工作目录结构校验：合法通过，违规配置拒绝', () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'nowen-fpk-native-check-'));
    try {
        const meta = createFakeStagedPackage(tmp);
        assert.doesNotThrow(() => assertStagedNativeFpkDir(tmp, meta));

        // 禁止出现 docker-project
        writeFileSync(
            join(tmp, 'config/resource'),
            JSON.stringify({ 'docker-project': { projects: [] }, 'data-share': { shares: [{ name: 'nowen-note' }] } }),
        );
        assert.throws(() => assertStagedNativeFpkDir(tmp, meta), /docker-project/);

        // 恢复 resource，破坏最小权限
        const clean = mkdtempSync(join(os.tmpdir(), 'nowen-fpk-native-priv-'));
        try {
            const m2 = createFakeStagedPackage(clean);
            writeFileSync(
                join(clean, 'config/privilege'),
                JSON.stringify({ defaults: { 'run-as': 'root' }, username: 'nowen-note', groupname: 'nowen-note' }),
            );
            assert.throws(() => assertStagedNativeFpkDir(clean, m2), /run-as=package/);
        } finally {
            rmSync(clean, { recursive: true, force: true });
        }

        // 端口不一致应拒绝
        const mismatch = mkdtempSync(join(os.tmpdir(), 'nowen-fpk-native-port-'));
        try {
            const m3 = createFakeStagedPackage(mismatch, { servicePort: '3501' });
            assert.throws(
                () => assertStagedNativeFpkDir(mismatch, { ...m3, servicePort: '3502' }),
                /service_port/,
            );
        } finally {
            rmSync(mismatch, { recursive: true, force: true });
        }
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test('原生 FPK 暂存跳过各层 npm .bin，拒绝其他软链接（fnOS 10107）', { skip: process.platform === 'win32' }, (t) => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'nowen-fpk-native-links-'));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const meta = createFakeStagedPackage(tmp);
    const runtime = join(tmp, 'app');
    const dirs = ['backend', 'backend/node_modules/pkg', 'packages/nowen-mcp'];
    for (const dir of dirs) {
        const bin = join(runtime, 'server', dir, 'node_modules', '.bin');
        mkdirSync(bin, { recursive: true });
        symlinkSync('/home/runner/work/lib0/bin/0ecdsa-generate-keypair.js', join(bin, '0ecdsa-generate-keypair'));
        symlinkSync('../which/bin/node-which', join(bin, 'node-which'));
    }
    const out = join(tmp, 'out');
    execFileSync(process.execPath, [
        join(PROJECT_ROOT, 'scripts/fpk-native/build-fpk-native.mjs'),
        '--arch', 'x86', '--runtime-dir', runtime, '--stage-only',
    ], { env: { ...process.env, FPK_NATIVE_OUT_DIR: out, FPK_NATIVE_VERSION: meta.version,
        FPK_NATIVE_APPNAME: meta.appName, FPK_NATIVE_PORT: meta.servicePort } });
    const stage = join(out, `${meta.appName}-native-${meta.version}-x86_64`);
    for (const dir of dirs) {
        assert.equal(existsSync(join(stage, 'app/server', dir, 'node_modules/.bin')), false);
        assert.ok(existsSync(join(runtime, 'server', dir, 'node_modules/.bin')));
    }
    symlinkSync('/home/runner/work/other', join(stage, 'app/server/other'));
    assert.throws(() => assertStagedNativeFpkDir(stage, meta), /软链接.*other/);
});

test('cmd/main 原生生命周期脚本：启停、数据持久化、密钥保密、升级与降级保护', async (t) => {
    if (process.platform === 'win32') {
        t.skip('cmd/main 是 Linux/POSIX Bash 脚本');
        return;
    }

    const tmp = mkdtempSync(join(os.tmpdir(), 'nowen-fpk-native-life-'));
    const appDest = join(tmp, 'appdest');
    const pkgVar = join(tmp, 'pkgvar');
    const shareRoot = join(tmp, 'share', 'nowen-note');
    const shareData = join(shareRoot, 'data');
    const cmdDir = join(tmp, 'cmd');

    try {
        mkdirSync(join(appDest, 'bin'), { recursive: true });
        mkdirSync(join(appDest, 'server', 'backend', 'dist'), { recursive: true });
        mkdirSync(join(appDest, 'server', 'frontend', 'dist'), { recursive: true });
        mkdirSync(join(appDest, 'server', 'packages', 'nowen-mcp', 'dist'), { recursive: true });
        mkdirSync(pkgVar, { recursive: true });
        mkdirSync(shareData, { recursive: true });
        cpSync(join(TEMPLATE_DIR, 'cmd'), cmdDir, { recursive: true });

        const port = await getFreePort();
        const renderedMain = renderTemplateString(readFileSync(join(cmdDir, 'main'), 'utf8'), {
            APPNAME: 'nowen-note',
            SERVICE_PORT: String(port),
        });
        writeFileSync(join(cmdDir, 'main'), renderedMain, 'utf8');
        chmodSync(join(cmdDir, 'main'), 0o755);
        chmodSync(join(cmdDir, 'upgrade_callback'), 0o755);
        chmodSync(join(cmdDir, 'uninstall_callback'), 0o755);

        // 指向当前宿主 node 作为 mock 运行时，ffmpeg 为可执行占位
        writeFileSync(join(appDest, 'bin', 'node'), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, 'utf8');
        chmodSync(join(appDest, 'bin', 'node'), 0o755);
        writeFileSync(join(appDest, 'bin', 'ffmpeg'), '#!/bin/sh\necho "ffmpeg stub"\n', 'utf8');
        chmodSync(join(appDest, 'bin', 'ffmpeg'), 0o755);

        writeFileSync(join(appDest, 'server', 'package.json'), JSON.stringify({ name: 'nowen-note', version: '1.6.4' }));
        writeFileSync(join(appDest, 'server', 'backend', 'package.json'), JSON.stringify({ name: 'nowen-note-backend', version: '1.6.4' }));

        // Mock startup-check.js：若存在 force_upgrade 标记则返回 78 或以 --serve 监听 /api/version
        writeFileSync(
            join(appDest, 'server', 'backend', 'dist', 'startup-check.js'),
            `
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const marker = path.join(process.env.NOWEN_DATA_DIR || path.join(process.cwd(), 'data'), '.force_upgrade');
if (process.argv.includes('--serve')) {
  const srv = http.createServer((req, res) => {
    if (req.url === '/api/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ mode: 'upgrade-prompt', appVersion: process.env.NOWEN_APP_VERSION }));
      return;
    }
    res.writeHead(503);
    res.end('upgrade required');
  });
  srv.listen(Number(process.env.PORT), '127.0.0.1');
  process.on('SIGTERM', () => srv.close(() => process.exit(0)));
} else if (fs.existsSync(marker)) {
  process.exit(78);
}
`,
            'utf8',
        );

        // Mock index.hardened.js：暴露 /api/health 并记录运行期环境快照（不含密钥明文）
        writeFileSync(
            join(appDest, 'server', 'backend', 'dist', 'index.hardened.js'),
            `
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const snapshot = {
  cwd: process.cwd(),
  nodeEnv: process.env.NODE_ENV,
  port: process.env.PORT,
  appVersion: process.env.NOWEN_APP_VERSION,
  dataDir: process.env.NOWEN_DATA_DIR,
  dbPath: process.env.DB_PATH,
  frontendDist: process.env.FRONTEND_DIST,
  ffmpegPath: process.env.FFMPEG_PATH,
  updaterStateDir: process.env.NOWEN_UPDATER_STATE_DIR,
  hasElectronUserData: Boolean(process.env.ELECTRON_USER_DATA),
  hasJwtSecret: Boolean(process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 16),
};
fs.writeFileSync(path.join(process.cwd(), 'data', 'runtime-snapshot.json'), JSON.stringify(snapshot));
const srv = http.createServer((req, res) => {
  if (req.url === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  res.writeHead(404);
  res.end('not found');
});
srv.listen(Number(process.env.PORT), '127.0.0.1');
process.on('SIGTERM', () => {
  fs.writeFileSync(path.join(process.cwd(), 'data', 'clean-shutdown.flag'), 'ok');
  srv.close(() => process.exit(0));
});
`,
            'utf8',
        );

        const baseEnv = {
            ...process.env,
            TRIM_APPNAME: 'nowen-note',
            TRIM_APPDEST: appDest,
            TRIM_PKGVAR: pkgVar,
            TRIM_SERVICE_PORT: String(port),
            TRIM_DATA_SHARE_PATHS: `${shareRoot}:${shareData}`,
        };
        delete baseEnv.JWT_SECRET;
        delete baseEnv.NOWEN_DATA_DIR;
        delete baseEnv.ELECTRON_USER_DATA;

        const runCmd = (scriptName, args = []) =>
            spawnSync(join(cmdDir, scriptName), args, { env: baseEnv, encoding: 'utf8' });

        // 1. 初始状态应为 3（未运行）
        assert.equal(runCmd('main', ['status']).status, 3);

        // 2. 启动并校验 status = 0
        const startRes = runCmd('main', ['start']);
        const startLog = existsSync(join(pkgVar, 'nowen-note.log'))
            ? readFileSync(join(pkgVar, 'nowen-note.log'), 'utf8')
            : '';
        assert.equal(startRes.status, 0, startRes.stderr || startRes.stdout || startLog);
        assert.equal(runCmd('main', ['status']).status, 0);

        // 3. 校验运行期符号链接与环境变量
        const runtimeDataLink = join(pkgVar, 'runtime', 'data');
        assert.equal(lstatSync(runtimeDataLink).isSymbolicLink(), true);
        assert.equal(readlinkSync(runtimeDataLink), shareData);

        const snapshot = JSON.parse(readFileSync(join(shareData, 'runtime-snapshot.json'), 'utf8'));
        assert.equal(snapshot.nodeEnv, 'production');
        assert.equal(snapshot.port, String(port));
        assert.equal(snapshot.appVersion, '1.6.4');
        assert.equal(snapshot.dataDir, shareData);
        assert.equal(snapshot.dbPath, join(shareData, 'nowen-note.db'));
        assert.equal(snapshot.frontendDist, join(appDest, 'server', 'frontend', 'dist'));
        assert.equal(snapshot.ffmpegPath, join(appDest, 'bin', 'ffmpeg'));
        assert.equal(snapshot.updaterStateDir, join(pkgVar, 'updater'));
        assert.equal(snapshot.hasElectronUserData, false);
        assert.equal(snapshot.hasJwtSecret, true);

        // 4. 校验 JWT 密钥权限为 600 且未泄露到日志
        const secretPath = join(shareData, '.jwt_secret');
        const secretValue = readFileSync(secretPath, 'utf8').trim();
        assert.ok(secretValue.length >= 16);
        assert.equal(statSync(secretPath).mode & 0o777, 0o600);
        const logContent = readFileSync(join(pkgVar, 'nowen-note.log'), 'utf8');
        assert.equal(logContent.includes(secretValue), false, 'JWT_SECRET 不得出现在日志中');

        // 5. 优雅停止并验证 SIGTERM 触发
        assert.equal(runCmd('main', ['stop']).status, 0);
        assert.equal(runCmd('main', ['status']).status, 3);
        assert.equal(readFileSync(join(shareData, 'clean-shutdown.flag'), 'utf8'), 'ok');

        // 6. 升级回调 + 重启：密钥和数据保持不变
        assert.equal(runCmd('upgrade_callback').status, 0);
        assert.equal(existsSync(join(pkgVar, 'runtime')), false);
        assert.equal(runCmd('main', ['start']).status, 0);
        assert.equal(readFileSync(secretPath, 'utf8').trim(), secretValue);
        assert.equal(runCmd('main', ['stop']).status, 0);

        // 7. 模拟数据库版本高于程序版本（startup-check 返回 78），应切到升级提示模式
        writeFileSync(join(shareData, '.force_upgrade'), '1', 'utf8');
        assert.equal(runCmd('main', ['start']).status, 0);
        const versionRes = await fetch(`http://127.0.0.1:${port}/api/version`);
        assert.equal(versionRes.status, 200);
        const versionJson = await versionRes.json();
        assert.equal(versionJson.mode, 'upgrade-prompt');
        assert.equal(runCmd('main', ['stop']).status, 0);

        // 8. 卸载回调不得删除持久化数据目录
        assert.equal(runCmd('uninstall_callback').status, 0);
        assert.equal(existsSync(secretPath), true);
        assert.equal(existsSync(join(pkgVar, 'runtime')), false);
    } finally {
        // 确保测试异常时不会残留后台 mock 进程
        try {
            const pidFile = join(pkgVar, 'nowen-note.pid');
            if (existsSync(pidFile)) {
                const pid = Number(readFileSync(pidFile, 'utf8').trim());
                if (pid > 0) process.kill(pid, 'SIGKILL');
            }
        } catch {
            // ignore
        }
        rmSync(tmp, { recursive: true, force: true });
    }
});

test('cmd/main 脚本通过 bash -n 语法检查', (t) => {
    if (process.platform === 'win32') {
        t.skip('跳过 bash 语法检查');
        return;
    }
    const scripts = [
        'main',
        'install_init',
        'install_callback',
        'uninstall_init',
        'uninstall_callback',
        'upgrade_init',
        'upgrade_callback',
        'config_init',
        'config_callback',
    ];
    for (const s of scripts) {
        execFileSync('bash', ['-n', join(TEMPLATE_DIR, 'cmd', s)], { stdio: 'pipe' });
    }
});

test('GitHub Actions 发布与 CI 工作流正确接入 fpk-native 双架构构建', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    const yaml = require('js-yaml');
    const loadWorkflow = (name) =>
        yaml.load(readFileSync(join(PROJECT_ROOT, '.github', 'workflows', name), 'utf8'));

    const buildWf = loadWorkflow('release-build.yml');
    assert.match(buildWf.on.workflow_dispatch.inputs.targets.description, /fpk-native/);
    assert.ok(
        buildWf.jobs.plan.steps.some((step) => /npm run test:fpk-native/.test(step.run || '')),
        'release-build plan 必须执行 npm run test:fpk-native',
    );

    const runtimeJob = buildWf.jobs['fpk-native-runtime'];
    assert.equal(runtimeJob.needs, 'plan');
    assert.match(runtimeJob.if, /'fpk-native'/);
    assert.deepEqual(
        runtimeJob.strategy.matrix.include.map((m) => [m.arch, m.runner]),
        [
            ['x86', 'ubuntu-latest'],
            ['arm', 'ubuntu-24.04-arm'],
        ],
    );
    const runtimeRuns = runtimeJob.steps.map((s) => s.run || '').join('\n');
    assert.match(runtimeRuns, /build-fpk-native\.mjs --arch "\$FPK_ARCH" --stage-only --verify-in-debian/);

    const packJob = buildWf.jobs['fpk-native'];
    assert.deepEqual(packJob.needs, ['plan', 'fpk-native-runtime']);
    assert.equal(packJob['runs-on'], 'ubuntu-latest');
    const packRuns = packJob.steps.map((s) => s.run || '').join('\n');
    assert.match(packRuns, /node scripts\/release-cloud-ci\.mjs fpk-native/);
    const packStep = packJob.steps.find((s) => /node scripts\/release-cloud-ci\.mjs fpk-native/.test(s.run || ''));
    assert.ok(packStep, 'fpk-native 打包步骤缺失');
    assert.equal(packStep.env.NOWEN_FNOS_SIGNING_KEY_B64, '${{ secrets.NOWEN_FNOS_SIGNING_KEY_B64 }}');
    assert.equal(packStep.env.NOWEN_FNOS_SIGNING_CRT_B64, '${{ secrets.NOWEN_FNOS_SIGNING_CRT_B64 }}');
    const uploadStep = packJob.steps.find((s) => s.uses?.startsWith('actions/upload-artifact'));
    assert.equal(uploadStep.with.name, 'release-fpk-native');
    assert.ok(buildWf.jobs.manifest.needs.includes('fpk-native'));

    const ciWf = loadWorkflow('fpk-native-ci.yml');
    assert.deepEqual(ciWf.on.push.branches, ['main', 'release/**']);
    assert.ok(ciWf.on.push.paths.includes('scripts/fpk-native/**'));
    assert.ok(ciWf.on.pull_request.paths.includes('.github/workflows/release-build.yml'));
});

test('setupFnpackSigning 支持按 Secrets 自动导入与清理飞牛签名证书', async () => {
    const { setupFnpackSigning } = await import('../release-cloud-ci.mjs');

    // 未配置签名 Secrets 时跳过，不影响无签名调试构建
    const noopCleanup = await setupFnpackSigning('/tmp/fnpack', {}, () => {
        throw new Error('不应调用 fnpack');
    });
    await noopCleanup();

    // 仅配置其中一个时应明确报错
    await assert.rejects(
        () => setupFnpackSigning('/tmp/fnpack', { NOWEN_FNOS_SIGNING_KEY_B64: 'a2V5' }, () => ''),
        /NOWEN_FNOS_SIGNING_KEY_B64.*NOWEN_FNOS_SIGNING_CRT_B64/,
    );

    // 两者均配置时应写入临时文件、调用 cert import 与 status，并在 cleanup 后移除临时目录
    const calls = [];
    let importedKeyDir = '';
    const cleanup = await setupFnpackSigning(
        '/tmp/fnpack',
        {
            NOWEN_FNOS_SIGNING_KEY_B64: Buffer.from('dummy-key').toString('base64'),
            NOWEN_FNOS_SIGNING_CRT_B64: Buffer.from('dummy-crt').toString('base64'),
        },
        (bin, args) => {
            calls.push({ bin, args });
            if (args[0] === 'cert' && args[1] === 'import') {
                const keyIdx = args.indexOf('-key');
                const crtIdx = args.indexOf('-crt');
                assert.ok(keyIdx > 0 && crtIdx > 0);
                assert.equal(readFileSync(args[keyIdx + 1], 'utf8'), 'dummy-key');
                assert.equal(readFileSync(args[crtIdx + 1], 'utf8'), 'dummy-crt');
                importedKeyDir = join(args[keyIdx + 1], '..');
            }
            return 'cert ok';
        },
    );
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].args.slice(0, 2), ['cert', 'import']);
    assert.deepEqual(calls[1].args, ['cert', 'status']);
    assert.equal(existsSync(importedKeyDir), true);
    await cleanup();
    assert.equal(existsSync(importedKeyDir), false);
});

test('mergeStagedNativeFpkDirs 合并双架构 stage 为 platform=all 通用包并自动适配宿主架构', () => {
    const tmp = mkdtempSync(join(os.tmpdir(), 'nowen-fpk-native-merge-'));
    try {
        const makeStage = (dir, platform, nodeArch) => {
            createFakeStagedPackage(dir, { appName: 'nowen-note', version: '1.6.5', platform, servicePort: '3501' });
            const nm = join(dir, 'app', 'server', 'backend', 'node_modules');
            mkdirSync(join(nm, 'better-sqlite3', 'lib', 'binding', `node-v137-linux-${nodeArch}`), { recursive: true });
            writeFileSync(join(nm, 'better-sqlite3', 'lib', 'binding', `node-v137-linux-${nodeArch}`, 'better_sqlite3.node'), `addon-${nodeArch}`);
            mkdirSync(join(nm, '@img', `sharp-linux-${nodeArch}`, 'lib'), { recursive: true });
            writeFileSync(join(nm, '@img', `sharp-linux-${nodeArch}`, 'lib', 'sharp.node'), `sharp-${nodeArch}`);
            mkdirSync(join(nm, '@img', `sharp-libvips-linux-${nodeArch}`, 'lib'), { recursive: true });
            writeFileSync(join(nm, '@img', `sharp-libvips-linux-${nodeArch}`, 'lib', 'libvips.so'), `vips-${nodeArch}`);
            mkdirSync(join(nm, `sqlite-vec-linux-${nodeArch}`), { recursive: true });
            writeFileSync(join(nm, `sqlite-vec-linux-${nodeArch}`, 'vec0.so'), `vec-${nodeArch}`);
            writeFileSync(join(dir, 'app', 'bin', 'node'), `node-${nodeArch}`);
            writeFileSync(join(dir, 'app', 'bin', 'ffmpeg'), `ffmpeg-${nodeArch}`);
        };

        const x86Dir = join(tmp, 'x86');
        const armDir = join(tmp, 'arm');
        const outDir = join(tmp, 'all');
        makeStage(x86Dir, 'x86', 'x64');
        makeStage(armDir, 'arm', 'arm64');

        mergeStagedNativeFpkDirs({
            x86Dir,
            armDir,
            outDir,
            appName: 'nowen-note',
            version: '1.6.5',
            servicePort: '3501',
        });

        assert.equal(existsSync(join(outDir, 'app', 'bin', 'node')), false);
        assert.equal(readFileSync(join(outDir, 'app', 'bin', 'x86_64', 'node'), 'utf8'), 'node-x64');
        assert.equal(readFileSync(join(outDir, 'app', 'bin', 'arm64', 'node'), 'utf8'), 'node-arm64');
        assert.match(readFileSync(join(outDir, 'manifest'), 'utf8'), /^platform\s*=\s*all$/m);

        // 验证 cmd/main 的 resolve_host_arch 能正确映射 x86_64 / aarch64 到对应 bin 目录
        if (process.platform !== 'win32') {
            const expectedArch = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'x86_64' : '';
            if (expectedArch) {
                const probe = spawnSync('bash', ['-c', `eval "$(sed -n '/^resolve_host_arch()/,/^SERVER_DIR=/p' "${join(outDir, 'cmd', 'main')}")"; printf '%s|%s' "$NODE_BIN" "$FFMPEG_BIN"`], {
                    env: { ...process.env, APP_DEST: join(outDir, 'app') },
                    encoding: 'utf8',
                });
                assert.equal(probe.status, 0, probe.stderr);
                assert.equal(probe.stdout, `${join(outDir, 'app', 'bin', expectedArch, 'node')}|${join(outDir, 'app', 'bin', expectedArch, 'ffmpeg')}`);
            }
        }
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test('verifyNativeFpk 可校验大于默认 1MB maxBuffer 的大体积通用 app.tgz 原生包', async (t) => {
    if (process.platform === 'win32') {
        t.skip('依赖 POSIX tar 命令');
        return;
    }
    const { verifyNativeFpk } = await import('../release-cloud-ci.mjs');
    const tmp = mkdtempSync(join(os.tmpdir(), 'nowen-fpk-native-large-'));
    try {
        const outDir = join(tmp, 'out');
        mkdirSync(outDir, { recursive: true });
        const version = '1.6.5';
        const fileName = `nowen-note-native-${version}.fpk`;
        const blob = randomBytes(1536 * 1024); // 1.5MB 不可压缩随机载荷，确保 app.tgz > 1MB

        const stage = join(tmp, 'universal');
        const appRoot = join(stage, 'app-src');
        mkdirSync(join(appRoot, 'bin', 'x86_64'), { recursive: true });
        mkdirSync(join(appRoot, 'bin', 'arm64'), { recursive: true });
        mkdirSync(join(appRoot, 'server', 'backend', 'dist'), { recursive: true });
        mkdirSync(join(appRoot, 'server', 'frontend', 'dist'), { recursive: true });
        writeFileSync(join(appRoot, 'bin', 'x86_64', 'node'), blob);
        writeFileSync(join(appRoot, 'bin', 'x86_64', 'ffmpeg'), 'stub');
        writeFileSync(join(appRoot, 'bin', 'arm64', 'node'), 'stub');
        writeFileSync(join(appRoot, 'bin', 'arm64', 'ffmpeg'), 'stub');
        writeFileSync(join(appRoot, 'server', 'backend', 'dist', 'index.hardened.js'), 'ok');
        writeFileSync(join(appRoot, 'server', 'backend', 'dist', 'startup-check.js'), 'ok');
        writeFileSync(join(appRoot, 'server', 'frontend', 'dist', 'index.html'), '<html></html>');
        for (const archTag of ['x64', 'arm64']) {
            const nm = join(appRoot, 'server', 'backend', 'node_modules');
            mkdirSync(join(nm, 'better-sqlite3', 'lib', 'binding', `node-v137-linux-${archTag}`), { recursive: true });
            writeFileSync(join(nm, 'better-sqlite3', 'lib', 'binding', `node-v137-linux-${archTag}`, 'better_sqlite3.node'), 'stub');
            mkdirSync(join(nm, '@img', `sharp-linux-${archTag}`, 'lib'), { recursive: true });
            writeFileSync(join(nm, '@img', `sharp-linux-${archTag}`, 'lib', 'sharp.node'), 'stub');
            mkdirSync(join(nm, '@img', `sharp-libvips-linux-${archTag}`, 'lib'), { recursive: true });
            writeFileSync(join(nm, '@img', `sharp-libvips-linux-${archTag}`, 'lib', 'libvips.so'), 'stub');
            mkdirSync(join(nm, `sqlite-vec-linux-${archTag}`), { recursive: true });
            writeFileSync(join(nm, `sqlite-vec-linux-${archTag}`, 'vec0.so'), 'stub');
        }

        const pkgRoot = join(stage, 'pkg');
        mkdirSync(join(pkgRoot, 'config'), { recursive: true });
        writeFileSync(
            join(pkgRoot, 'manifest'),
            `appname=nowen-note\nversion=${version}\nplatform=all\nservice_port=3501\n`,
        );
        writeFileSync(join(pkgRoot, 'config', 'privilege'), JSON.stringify({ defaults: { 'run-as': 'package' } }));
        writeFileSync(join(pkgRoot, 'config', 'resource'), JSON.stringify({ 'data-share': {} }));
        execFileSync('tar', ['-czf', join(pkgRoot, 'app.tgz'), '-C', appRoot, '.']);
        assert.ok(statSync(join(pkgRoot, 'app.tgz')).size > 1024 * 1024, 'app.tgz 必须大于 1MB 以覆盖 ENOBUFS 回归');
        execFileSync('tar', ['-cf', join(outDir, fileName), '-C', pkgRoot, '.']);

        verifyNativeFpk(outDir, [{ name: fileName }], version);

        const bin = join(appRoot, 'server/backend/node_modules/.bin');
        mkdirSync(bin, { recursive: true });
        symlinkSync('/home/runner/work/lib0/bin/0ecdsa-generate-keypair.js', join(bin, '0ecdsa-generate-keypair'));
        execFileSync('tar', ['-czf', join(pkgRoot, 'app.tgz'), '-C', appRoot, '.']);
        execFileSync('tar', ['-cf', join(outDir, fileName), '-C', pkgRoot, '.']);
        assert.throws(() => verifyNativeFpk(outDir, [{ name: fileName }], version), /链接.*0ecdsa-generate-keypair/);
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
