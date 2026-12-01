import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { CLOUD_REPO } from './lib/release-cloud-contract.mjs';

const stableTag = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const sha256 = /^sha256:[a-f0-9]{64}$/;
const quarkUrl = /^https:\/\/pan\.quark\.cn\/s\/[a-zA-Z0-9]+$/;
const linkBlock = /<!-- nowen-quark:([a-f0-9]{64}) -->\r?\n\[夸克网盘下载\]\((https:\/\/pan\.quark\.cn\/s\/[a-zA-Z0-9]+)\)/;

function isPublicRelease(release) {
  return release.draft === false && release.prerelease === false &&
    !!release.published_at && stableTag.test(release.tag_name);
}

export function releasePackages(release) {
  if (!isPublicRelease(release)) throw Error('仅同步已经公开的正式版本');
  const version = release.tag_name.slice(1);
  const names = ['-setup.exe', '-portable.exe', '-arm64.dmg', '-x64.dmg', '-x86_64.AppImage', '-amd64.deb', '.apk']
    .map(suffix => `Nowen-Note-${version}${suffix}`);
  const correctedFpk = `nowen-note-${version}-fpk-r1.fpk`;
  names.push(release.assets.some(asset => asset.name === correctedFpk) ? correctedFpk : `nowen-note-${version}.fpk`);
  const upk = new RegExp(`^(?:amd64|arm64)_io\\.nowen\\.note_${version.replaceAll('.', '\\.')}\\.\\d+\\.upk$`);
  const assets = release.assets
    .filter(({ name }) => names.includes(name) || upk.test(name) || /^nowen-clipper-\d+\.\d+\.\d+(?:-edge|-firefox)?\.zip$/.test(name))
    .map(({ name, size, digest }) => ({ name, size, digest }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  if (assets.length > 49 || new Set(assets.map(file => file.name)).size !== assets.length ||
      assets.some(file => !Number.isSafeInteger(file.size) || file.size < 1 || !sha256.test(file.digest))) {
    throw Error('安装包清单含重复文件、无效大小或缺少 GitHub SHA-256');
  }
  return assets;
}

function command(program, args, options = {}) {
  try {
    return execFileSync(program, args, {
      encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 120_000, maxBuffer: 16 * 1024 * 1024, ...options,
    });
  } catch (error) {
    if (program === process.execPath && error.stdout) return error.stdout;
    throw Error(`${program === 'gh' ? 'GitHub' : '夸克 CLI'} 请求失败（${error.code || error.status || '未知错误'}）`);
  }
}

function jsonLines(output) {
  return output.trim().split(/\r?\n/).filter(line => line.startsWith('{')).map(line => JSON.parse(line));
}

function quark(cli, args, cwd, timeout) {
  const rows = jsonLines(command(process.execPath, [cli, ...args], { cwd, timeout: timeout ?? 120_000 }));
  const result = rows.findLast(row => row.type === 'result');
  const uploaded = args[0] === 'upload'
    ? rows.filter(row => row.type === 'list' && row.action === 'upload' && row.code === 0).map(row => row.data)
    : [];
  if (result?.code !== 0 || !result.data) {
    if (result?.action === 'not_authenticated' || result?.code === -1408) {
      throw Error('夸克授权不可用，请在运行机器上重新执行官方 CLI 的 login');
    }
    if (result?.action === 'runtime' && result?.code === -104) {
      throw Error('夸克 CLI 需要在受支持的 Agent 环境中运行');
    }
    const error = Error(`夸克 ${args[0]} 失败（${Number.isInteger(result?.code) ? result.code : '无有效回执'}）`);
    error.uploaded = uploaded;
    throw error;
  }
  return args[0] === 'upload' ? { ...result.data, uploaded } : result.data;
}

async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return `sha256:${hash.digest('hex')}`;
}

async function verifyFile(path, file) {
  if ((await stat(path)).size !== file.size || await hashFile(path) !== file.digest) {
    throw Error(`文件校验失败：${file.name}`);
  }
}

function assertFid(fid) {
  if (typeof fid !== 'string' || !fid || fid.startsWith('-') || /\s/.test(fid)) throw Error('夸克返回了无效文件 ID');
  return fid;
}

function fidIdentity(fid) {
  return fid?.match(/\|([^|]+)$/)?.[1] ?? fid;
}

async function cachedPackages(tag, assets, cache, run) {
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const missing = [];
  for (const file of assets) {
    const path = join(cache, file.name);
    try {
      await verifyFile(path, file);
    } catch (error) {
      if (error.code && error.code !== 'ENOENT') throw error;
      await rm(path, { force: true });
      missing.push(file);
    }
  }
  if (!missing.length) return;
  run('gh', ['release', 'download', tag, '--repo', CLOUD_REPO, '--dir', cache,
    ...missing.flatMap(file => ['--pattern', file.name])], { timeout: 60 * 60_000 });
  for (const file of missing) await verifyFile(join(cache, file.name), file);
}

async function browseFolder(cli, folder, temp, drive) {
  const listing = drive(cli, ['browse', '--parent-fid', folder, '--all', '--task-dir', temp], temp);
  if (listing.hasMore !== false || !isAbsolute(listing.file_path)) throw Error('未能完整读取夸克版本目录');
  return jsonLines(await readFile(listing.file_path, 'utf8'));
}

async function uploadPackages({ files, folder, cli, temp, cache, drive }) {
  const existing = await browseFolder(cli, folder, temp, drive);
  const checkpoint = join(cache, 'upload-receipts.json');
  const receipts = await readFile(checkpoint, 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return [];
    throw error;
  });
  const completed = new Map(Array.isArray(receipts) ? receipts.filter(Boolean).map(entry => [entry.name, entry]) : []);
  const fids = [];
  const pending = [];
  for (const file of files) {
    const matches = existing.filter(item => item.filename === file.name);
    if (!matches.length) {
      pending.push(file);
      continue;
    }
    const [item] = matches;
    if (matches.length !== 1 || item.file_type !== '1' || item.size !== file.size) {
      throw Error(`夸克同名文件与清单不符：${file.name}`);
    }
    const fid = assertFid(item.fid);
    const receipt = completed.get(file.name);
    if (receipt && fidIdentity(receipt.fid) === fidIdentity(fid) && receipt.size === file.size && receipt.digest === file.digest) {
      fids.push(fid);
      continue;
    }
    const recovery = await mkdtemp(join(temp, 'verify-'));
    try {
      drive(cli, ['download', '--fid', fid, '--output-dir', recovery], temp, 30 * 60_000);
      await verifyFile(join(recovery, file.name), file);
    } finally {
      await rm(recovery, { recursive: true, force: true });
    }
    fids.push(fid);
  }
  if (pending.length) {
    let data;
    let failure;
    try {
      data = drive(cli, ['upload', ...pending.map(file => join(cache, file.name)), '--parent-fid', folder], temp, 60 * 60_000);
    } catch (error) {
      failure = error;
    }
    const results = data?.uploaded ?? failure?.uploaded ?? [];
    if (!failure && (data.successCount !== pending.length || data.fids?.length !== pending.length)) {
      failure = Error('夸克上传回执不完整');
    }
    const uploaded = await browseFolder(cli, folder, temp, drive);
    for (const file of pending) {
      // 上传和目录接口返回的 ID 格式不同，分享和重试统一使用目录返回的完整 ID。
      if (failure && !results.some(row => row?.fileName === file.name && row.fileSize === file.size)) continue;
      const matches = uploaded.filter(item => item.filename === file.name);
      if (matches.length !== 1 || matches[0].file_type !== '1' || matches[0].size !== file.size) continue;
      const fid = assertFid(matches[0].fid);
      completed.set(file.name, { ...file, fid });
      fids.push(fid);
    }
    const next = join(temp, 'upload-receipts.json');
    await writeFile(next, JSON.stringify([...completed.values()]), { encoding: 'utf8', mode: 0o600 });
    await rename(next, checkpoint);
    if (failure) throw failure;
  }
  if (new Set(fids.map(fidIdentity)).size !== files.length) throw Error('夸克文件 ID 与发布清单不一致');
  return fids;
}

function releasePath(tag) {
  return `repos/${CLOUD_REPO}/releases/tags/${tag}`;
}

export function releaseNotes(body, fingerprint, url) {
  if (!quarkUrl.test(url) || !/^[a-f0-9]{64}$/.test(fingerprint)) throw Error('无效的夸克分享回执');
  const block = `<!-- nowen-quark:${fingerprint} -->\n[夸克网盘下载](${url})`;
  if (linkBlock.test(body)) return body.replace(linkBlock, block);
  return body ? `${body}\n\n${block}` : block;
}

export async function syncRelease(release, { cli, state, plan, run = command, drive = quark }) {
  const tag = release.tag_name;
  const assets = releasePackages(release);
  if (!assets.length) return '没有可分发的安装包';
  const sums = assets.map(file => `${file.digest.slice(7)}  ${file.name}\n`).join('');
  const fingerprint = createHash('sha256').update(sums).digest('hex');
  if (release.body?.match(linkBlock)?.[1] === fingerprint) return '夸克下载已发布';
  if (plan) return `计划同步 ${assets.length} 个安装包：${assets.map(file => file.name).join('、')}`;

  await mkdir(state, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(state, 'release-'));
  const receipt = join(state, `${tag}-${fingerprint}.url`);
  const cache = join(state, `assets-${tag}-${fingerprint}`);
  const checksum = { name: 'SHA256SUMS', size: Buffer.byteLength(sums), digest: `sha256:${fingerprint}` };
  const files = [...assets, checksum];
  try {
    let url = await readFile(receipt, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    if (!quarkUrl.test(url)) {
      await cachedPackages(tag, assets, cache, run);
      await writeFile(join(cache, checksum.name), sums, 'utf8');
      const parent = assertFid(drive(cli, ['create-folder', '--dir-path', 'Nowen Note Releases'], temp).fid);
      const folder = assertFid(drive(cli, ['create-folder', '--dir-path', `${tag}-${fingerprint.slice(0, 12)}`, '--parent-fid', parent], temp).fid);
      const fids = await uploadPackages({ files, folder, cli, temp, cache, drive });
      const shared = drive(cli, ['share', ...fids, '--title', `Nowen Note ${tag}`, '--url-type', '1', '--expired-type', '1'], temp);
      url = shared.share_url;
      if (!quarkUrl.test(url) || shared.passcode) throw Error('夸克未返回公开分享链接');
      await writeFile(join(temp, 'share.url'), url, { encoding: 'utf8', mode: 0o600 });
      await rename(join(temp, 'share.url'), receipt);
    }

    const shared = drive(cli, ['share-detail', '--url', url, '--size', '50'], temp);
    if (shared.files?.length !== files.length || files.some(file =>
      !shared.files.some(item => item.filename === file.name && item.size === file.size && item.file_type === '1'))) {
      throw Error('夸克分享页文件与发布清单不一致');
    }
    const current = JSON.parse(run('gh', ['api', releasePath(tag)]));
    if (current.id !== release.id || JSON.stringify(releasePackages(current)) !== JSON.stringify(assets)) {
      throw Error('GitHub Release 在镜像期间发生变化，请重新同步');
    }
    const body = releaseNotes(current.body ?? '', fingerprint, url);
    if (body !== current.body) {
      run('gh', ['api', `repos/${CLOUD_REPO}/releases/${current.id}`, '--method', 'PATCH', '--input', '-', '--silent'],
        { input: JSON.stringify({ body }) });
    }
    await rm(cache, { recursive: true, force: true });
    return `已发布 ${files.length} 个文件的夸克下载链接 ${url}`;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function main() {
  const { values: { tag, since, plan } } = parseArgs({ options: {
    tag: { type: 'string' }, since: { type: 'string' }, plan: { type: 'boolean', default: false },
  } });
  if (Number(!!tag) + Number(!!since) !== 1 || (tag && !stableTag.test(tag)) ||
      (since && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(since)) ||
      (since && !Number.isFinite(Date.parse(since)))) {
    throw Error('请指定 --tag vX.Y.Z 或 --since YYYY-MM-DDTHH:mm:ssZ，可加 --plan 预览');
  }
  const cli = process.env.QUARK_RELEASE_CLI || '';
  const state = process.env.QUARK_RELEASE_STATE || '';
  if (!plan && (!isAbsolute(cli) || !isAbsolute(state))) throw Error('请配置夸克官方 CLI 和运行状态目录的绝对路径');
  const tags = tag ? [tag] : JSON.parse(command('gh', [
    'api', `repos/${CLOUD_REPO}/releases?per_page=100`, '--paginate', '--slurp',
  ])).flat().filter(item => isPublicRelease(item) && Date.parse(item.published_at) >= Date.parse(since))
    .sort((left, right) => left.published_at.localeCompare(right.published_at)).map(item => item.tag_name);
  for (const target of tags) {
    try {
      const release = JSON.parse(command('gh', ['api', releasePath(target)]));
      const result = await syncRelease(release, { cli, state, plan });
      if (tag || plan || result.startsWith('已发布 ')) console.log(`${target} ${result}`);
    } catch (error) {
      console.error(`${target} ${error.message}`);
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
