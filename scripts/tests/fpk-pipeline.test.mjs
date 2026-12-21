import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('飞牛包复用内置 bridge，3501 端口仅发布到 IPv4', () => {
    const yaml = createRequire(import.meta.url)('js-yaml');
    const template = readFileSync(join(PROJECT_ROOT, 'scripts/fpk/template/app/docker/docker-compose.yaml'), 'utf8');
    const compose = yaml.load(template.replace('{{DOCKERHUB_REPO}}:{{IMAGE_TAG}}', 'cropflre/nowen-note:test'));
    const service = compose.services['nowen-note'];
    assert.equal(service.network_mode, 'bridge');
    assert.equal(compose.networks, undefined);
    assert.deepEqual(service.ports, ['0.0.0.0:3501:3001']);
});

test('发布工作流只构建 Docker 版飞牛 FPK，并带着签名证书打包', () => {
    const yaml = createRequire(import.meta.url)('js-yaml');
    const loadWorkflow = (name) =>
        yaml.load(readFileSync(join(PROJECT_ROOT, '.github', 'workflows', name), 'utf8'));

    const buildWf = loadWorkflow('release-build.yml');
    assert.match(buildWf.on.workflow_dispatch.inputs.targets.description, /\bfpk\b/);
    assert.ok(
        buildWf.jobs.plan.steps.some((step) => /npm run test:fpk\b/.test(step.run || '')),
        'release-build plan 必须执行 npm run test:fpk',
    );

    const packStep = buildWf.jobs.nas.steps.find((step) => /node scripts\/release-cloud-ci\.mjs nas/.test(step.run || ''));
    assert.ok(packStep, 'nas 打包步骤缺失');
    assert.equal(packStep.env.NOWEN_FNOS_SIGNING_KEY_B64, '${{ secrets.NOWEN_FNOS_SIGNING_KEY_B64 }}');
    assert.equal(packStep.env.NOWEN_FNOS_SIGNING_CRT_B64, '${{ secrets.NOWEN_FNOS_SIGNING_CRT_B64 }}');
    assert.ok(buildWf.jobs.manifest.needs.includes('nas'));

    // 官方只发布 Docker 版 FPK：原生包的构建任务和独立 CI 都已移除。
    assert.deepEqual(Object.keys(buildWf.jobs).filter((name) => /native/.test(name)), []);
    assert.equal(existsSync(join(PROJECT_ROOT, '.github', 'workflows', 'fpk-native-ci.yml')), false);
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
