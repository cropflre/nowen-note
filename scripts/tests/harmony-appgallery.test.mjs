import assert from 'node:assert/strict';
import { constants, generateKeyPairSync, verify } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAppGallery, createServiceJwt, version } from '../harmony-appgallery.mjs';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const credentials = {
  key_id: 'test-key',
  sub_account: '123456789',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
};
const tag = 'v1.6.3';
const packageId = '1573000000005952';
const appId = '123456';
const fileName = `NowenNote-${tag}.app`;
const packageInfo = { packageId, versionName: '1.6.3', versionCode: 1006003, fileName };
const ok = data => Response.json({ ret: { code: 0 }, ...data });
const packageState = successStatus => ok({ pkgStateList: [{ pkgId: packageId, successStatus }] });

test('JWT 可用华为要求的 PS256 规则独立验签', () => {
  const now = 1_600_000_000;
  const [header, payload, signature] = createServiceJwt(credentials, now).split('.');
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { kid: 'test-key', typ: 'JWT', alg: 'PS256' });
  assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64url')), {
    aud: 'https://oauth-login.cloud.huawei.com/oauth2/v3/token',
    iss: '123456789', iat: now, exp: now + 3600,
  });
  assert.ok(verify('sha256', Buffer.from(`${header}.${payload}`), {
    key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32,
  }, Buffer.from(signature, 'base64url')));
  assert.deepEqual(version(tag), { name: '1.6.3', code: 1006003 });
  assert.throws(() => version('v1.6.3-rc.1'), /正式版本标签/);
});

test('上传使用华为签发的存储请求，轮询解析并核对版本，期间不会送审', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nowen-harmony-test-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const file = join(dir, fileName);
  await writeFile(file, 'abc');
  const seen = [];
  const delays = [];
  const gallery = createAppGallery({
    appId, credentials, wait: async ms => delays.push(ms),
    request: async (url, options) => {
      const route = `${options.method} ${url.pathname}`;
      seen.push(route);
      switch (route) {
        case 'GET /api/publish/v3/app-info':
          return ok({ appInfo: { releaseState: 0, versionCode: 1006002 } });
        case 'GET /api/publish/v2/upload-url/for-obs':
          assert.equal(url.searchParams.get('appId'), appId);
          assert.equal(url.searchParams.get('chineseMainlandFlag'), '1');
          assert.equal(url.searchParams.get('sha256'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
          return ok({ urlInfo: {
            objectId: 'object-1', url: 'https://storage.example/object-1', method: 'PUT',
            headers: { Authorization: 'storage-signature', 'x-amz-date': '20261130T000000Z' },
          } });
        case 'PUT /object-1':
          assert.equal(options.headers.get('authorization'), 'storage-signature');
          assert.equal(options.headers.get('content-length'), '3');
          assert.equal(await options.body.text(), 'abc');
          return new Response(null, { status: 200 });
        case 'PUT /api/publish/v3/app-package-info':
          assert.deepEqual(JSON.parse(options.body), { fileName, objectId: 'object-1' });
          return ok({ packageId });
        case 'GET /api/publish/v3/package/compile/status':
          assert.equal(url.searchParams.get('pkgIds'), packageId);
          return packageState(delays.length === 1 ? 1 : 0);
        case 'GET /api/publish/v2/app-package-info':
          assert.equal(options.headers.appId, appId);
          assert.equal(url.searchParams.get('packageId'), packageId);
          return ok({ packageInfo });
        case 'PUT /api/publish/v3/app-language-info':
          assert.deepEqual(JSON.parse(options.body), { lang: 'zh-CN', newFeatures: '修复跨端登录' });
          return ok();
        default:
          assert.fail(`意外的接口 ${route}`);
      }
    },
  });
  assert.equal(await gallery.upload({ file, tag, mainland: '1', notes: '修复跨端登录' }), packageId);
  assert.deepEqual(delays, [120_000, 15_000]);
  assert.equal(seen.length, 8);
});

test('只有当前全网发布草稿绑定指定包、版本并且解析通过，才允许送审', async () => {
  let draftPackage = { ...packageInfo, packageId: '9999' };
  let compileStatus = 2;
  let submitted = 0;
  const gallery = createAppGallery({
    appId, credentials,
    request: async (url, options) => {
      if (url.pathname.endsWith('/compile/status')) return packageState(compileStatus);
      if (url.pathname.endsWith('/version/brief-info/list')) {
        assert.equal(options.headers.appId, appId);
        assert.deepEqual(JSON.parse(options.body), { packageName: 'com.nowen.note', state: '7' });
        return ok({ versionList: [{ state: 7, releaseType: 1, releasePhase: 0, packageList: [draftPackage] }] });
      }
      assert.equal(url.pathname, '/api/publish/v3/app-submit');
      assert.equal(url.searchParams.get('appId'), appId);
      assert.deepEqual(JSON.parse(options.body), { releaseType: 1, releasePhase: 0 });
      submitted++;
      return ok();
    },
  });
  await assert.rejects(gallery.submit({ tag, packageId }), /解析失败/);
  compileStatus = 0;
  await assert.rejects(gallery.submit({ tag, packageId }), /草稿的包 ID 或版本不匹配/);
  assert.equal(submitted, 0);
  draftPackage = packageInfo;
  await gallery.submit({ tag, packageId });
  assert.equal(submitted, 1);
});
