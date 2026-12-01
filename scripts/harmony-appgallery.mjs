import { constants, createHash, sign } from 'node:crypto';
import { createReadStream, openAsBlob } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const apiRoot = 'https://connect-api.cloud.huawei.com/api/publish/';
const bundleName = 'com.nowen.note';
const processingCodes = [204144719, 204144727];

export function createServiceJwt(credentials, now = Math.floor(Date.now() / 1000)) {
  const { key_id, sub_account, private_key } = credentials;
  if (![key_id, sub_account, private_key].every(value => typeof value === 'string' && value)) {
    throw new Error('华为服务账号凭据缺少 key_id、sub_account 或 private_key。');
  }
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ kid: key_id, typ: 'JWT', alg: 'PS256' });
  const payload = encode({
    aud: 'https://oauth-login.cloud.huawei.com/oauth2/v3/token',
    iss: sub_account,
    iat: now,
    exp: now + 3600,
  });
  const data = `${header}.${payload}`;
  const signature = sign('sha256', Buffer.from(data), {
    key: private_key,
    padding: constants.RSA_PKCS1_PSS_PADDING,
    saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
  });
  return `${data}.${signature.toString('base64url')}`;
}

export function createAppGallery({ appId, credentials, request = fetch, wait = sleep }) {
  if (!/^\d{1,32}$/.test(appId ?? '')) throw new Error('请配置有效的 HARMONY_APP_ID。');
  const token = createServiceJwt(credentials);

  async function send(url, operation, options) {
    let response;
    try {
      response = await request(url, { ...options, redirect: 'error' });
    } catch {
      throw new Error(`${operation}的网络请求失败，请核对华为后台状态后重试。`);
    }
    if (!response.ok) throw new Error(`${operation}失败（HTTP ${response.status}）。`);
    return response;
  }

  async function api(method, endpoint, { query = {}, body, allowProcessing = false, appIdHeader = false } = {}) {
    const url = new URL(endpoint, apiRoot);
    url.search = new URLSearchParams(appIdHeader ? query : { appId, ...query });
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    if (appIdHeader) headers.appId = appId;
    const response = await send(url, endpoint, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const data = await response.json().catch(() => null);
    const code = data?.ret?.code;
    if (code === 0 || (allowProcessing && processingCodes.includes(code))) return data;
    // 响应可能含有审核凭据或上传签名，仅输出华为错误码。
    throw new Error(`${endpoint} 失败（华为错误码 ${Number.isInteger(code) ? code : '未知'}）。`);
  }

  async function checkPackage(packageId) {
    for (let attempt = 0; attempt < 40; attempt++) {
      const result = await api('GET', 'v3/package/compile/status', {
        query: { pkgIds: packageId }, allowProcessing: true,
      });
      if (result.ret.code === 0) {
        const status = result.pkgStateList?.find(item => item.pkgId === packageId)?.successStatus;
        if (status === 0) return;
        if (status !== 1) throw new Error('华为软件包解析失败或状态无效，请在软件包管理查看报告。');
      }
      if (attempt < 39) await wait(15_000);
    }
    throw new Error('等待华为解析超时。请在软件包管理查看结果。');
  }

  async function upload({ file, tag, mainland, notes = '' }) {
    const { name, code } = version(tag);
    if (!['0', '1'].includes(mainland)) throw new Error('HARMONY_CHINESE_MAINLAND 必须为 0 或 1。');
    validateNotes(notes);
    const fileName = basename(file);
    if (fileName !== `NowenNote-${tag}.app`) throw new Error('发布包文件名与版本不匹配。');

    const blob = await openAsBlob(file);
    const sha256 = await hashFile(file);
    const current = await api('GET', 'v3/app-info', { query: { releaseType: '1' } });
    if (!current.appInfo || Number(current.appInfo.onShelfVersionCode) >= code ||
        Number(current.appInfo.versionCode) > code || [3, 4, 5, 12].includes(current.appInfo.releaseState)) {
      throw new Error('华为已有更高版本、同版本已上架，或有版本正在审核或等待上架。');
    }
    const { urlInfo } = await api('GET', 'v2/upload-url/for-obs', {
      query: { fileName, contentLength: String(blob.size), sha256, chineseMainlandFlag: mainland },
    });
    const uploadUrl = URL.parse(urlInfo?.url ?? '');
    if (!uploadUrl || uploadUrl.protocol !== 'https:' || uploadUrl.username || uploadUrl.password ||
        urlInfo.method !== 'PUT' || !urlInfo.objectId || !urlInfo.headers) {
      throw new Error('华为返回的文件上传信息无效。');
    }
    const headers = new Headers(urlInfo.headers);
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/octet-stream');
    headers.set('Content-Length', String(blob.size));
    const uploaded = await send(uploadUrl, '上传鸿蒙软件包', {
      method: 'PUT', headers, body: blob, signal: AbortSignal.timeout(300_000),
    });
    await uploaded.body?.cancel();
    const { packageId } = await api('PUT', 'v3/app-package-info', {
      query: { releaseType: '1', releasePhase: '0' }, body: { fileName, objectId: urlInfo.objectId },
    });
    validatePackageId(packageId);
    console.log(`华为已接收 ${name}（包 ID ${packageId}），等待解析。`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      await appendFile(process.env.GITHUB_STEP_SUMMARY, `鸿蒙 ${name} · 包 ID \`${packageId}\` · SHA-256 \`${sha256}\`\n\n`);
    }
    // 华为要求传包至少两分钟后才可送审，两次操作也共用同一个工作流并发组。
    await wait(120_000);
    await checkPackage(packageId);
    const { packageInfo } = await api('GET', 'v2/app-package-info', {
      appIdHeader: true, query: { packageId },
    });
    if (packageInfo?.packageId !== packageId || packageInfo.versionName !== name ||
        Number(packageInfo.versionCode) !== code || packageInfo.fileName !== fileName) {
      throw new Error('华为解析后的软件包与本次发布产物不匹配。');
    }
    if (notes) await updateNotes(notes);
    return packageId;
  }

  function updateNotes(notes) {
    return api('PUT', 'v3/app-language-info', {
      query: { releaseType: '1', releasePhase: '0' }, body: { lang: 'zh-CN', newFeatures: notes },
    });
  }

  async function submit({ tag, packageId, notes = '' }) {
    const { name, code } = version(tag);
    validatePackageId(packageId);
    validateNotes(notes);
    await checkPackage(packageId);
    const { versionList } = await api('POST', 'v3/version/brief-info/list', {
      appIdHeader: true, body: { packageName: bundleName, state: '7' },
    });
    const drafts = versionList?.filter(item => item.state === 7 && item.releaseType === 1 && item.releasePhase === 0);
    const packages = drafts?.length === 1 ? drafts[0].packageList : undefined;
    if (packages?.length !== 1 || packages[0].packageId !== packageId ||
        packages[0].versionName !== name || Number(packages[0].versionCode) !== code) {
      throw new Error('华为全网发布草稿的包 ID 或版本不匹配，已停止送审。');
    }
    if (notes) await updateNotes(notes);
    await api('POST', 'v3/app-submit', {
      body: { releaseType: 1, releasePhase: 0 },
    });
  }

  return { upload, submit };
}

async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export function version(tag) {
  const parts = /^v([1-9]\d{0,3})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.exec(tag);
  const code = parts && (+parts[1] * 1_000_000 + +parts[2] * 1000 + +parts[3]);
  if (!code || code > 2_100_000_000) throw new Error('需要正式版本标签 vX.Y.Z。');
  return { name: tag.slice(1), code };
}

function validatePackageId(packageId) {
  if (typeof packageId !== 'string' || !/^\d{1,32}$/.test(packageId)) {
    throw new Error('缺少有效的华为软件包 ID。');
  }
}

function validateNotes(notes) {
  if ([...notes].length > 500) throw new Error('简体中文版本说明最多 500 字。');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [action, tag, target] = process.argv.slice(2);
    const { HARMONY_APP_ID, HARMONY_SERVICE_ACCOUNT_JSON, HARMONY_CHINESE_MAINLAND, HARMONY_RELEASE_NOTES } = process.env;
    let credentials;
    try {
      credentials = JSON.parse(HARMONY_SERVICE_ACCOUNT_JSON);
    } catch {
      throw new Error('请配置有效的 HARMONY_SERVICE_ACCOUNT_JSON。');
    }
    const { upload, submit } = createAppGallery({ appId: HARMONY_APP_ID, credentials });
    const notes = HARMONY_RELEASE_NOTES?.trim() ?? '';
    if (action === 'upload') {
      const packageId = await upload({ file: target, tag, mainland: HARMONY_CHINESE_MAINLAND, notes });
      console.log(`鸿蒙 ${tag} 软件包 ${packageId} 已解析，可以核对草稿后送审。`);
    } else if (action === 'submit') {
      await submit({ tag, packageId: target, notes });
      console.log(`鸿蒙 ${tag} 软件包 ${target} 已提交华为审核。`);
    } else {
      throw new Error('支持 upload <tag> <app-file> 或 submit <tag> <package-id>。');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
