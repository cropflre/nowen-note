import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { releaseNotes, releasePackages, syncRelease } from '../release-quark.mjs';

const name = 'Nowen-Note-1.6.3.apk';
const bytes = 'test signed binary';
const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const asset = { name, digest, size: Buffer.byteLength(bytes) };
const release = {
  id: 123, tag_name: 'v1.6.3', draft: false, prerelease: false,
  published_at: '2026-11-30T07:20:00Z', assets: [asset], body: '原版本说明\n',
};
const url = 'https://pan.quark.cn/s/TestOnly123';

test('筛选已发布的用户安装包，优先更正后的 FPK', () => {
  const names = [
    name, 'Nowen-Note-1.6.3-setup.exe', 'Nowen-Note-1.6.3-portable.exe', 'nowen-note-1.6.3.fpk',
    'nowen-note-1.6.3-fpk-r1.fpk', 'arm64_io.nowen.note_1.6.3.0001.upk', 'nowen-clipper-0.5.0-edge.zip',
    'Nowen-Note-1.6.3.aab', 'Nowen-Note-1.6.3-setup.exe.blockmap', 'nowen-hot-android-1.6.3.zip',
    'latest.yml', 'Nowen-Note-1.6.2.apk', '../Nowen-Note-1.6.3.apk',
  ];
  const files = releasePackages({ ...release, assets: names.map(name => ({ ...asset, name })) });
  assert.deepEqual(new Set(files.map(file => file.name)), new Set(names.slice(0, 7).filter(name => name !== 'nowen-note-1.6.3.fpk')));
  assert.throws(() => releasePackages({ ...release, draft: true }), /仅同步/);
  assert.throws(() => releasePackages({ ...release, prerelease: true }), /仅同步/);
  assert.throws(() => releasePackages({ ...release, assets: [{ ...asset, digest: null }] }), /SHA-256/);
});

test('刷新自己的下载链接并保留原有正文', () => {
  const previous = releaseNotes(release.body, 'a'.repeat(64), url);
  const replacement = 'https://pan.quark.cn/s/TestOnly456';
  const updated = releaseNotes(`${previous}\n\n人工追加的说明\n`, 'b'.repeat(64), replacement);
  assert.equal(updated, `${releaseNotes(release.body, 'b'.repeat(64), replacement)}\n\n人工追加的说明\n`);
  assert.throws(() => releaseNotes('', 'a'.repeat(64), 'https://example.com/'), /无效/);
});

test('先验包，再上传和分享，公开清单完整才回写 GitHub，重试复用分享', async t => {
  const state = await mkdtemp(join(tmpdir(), 'release-quark-test-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const events = [];
  const sharedFiles = [];
  let body;
  let invalidDownload = true;
  let partialUpload = true;
  let partialShare = true;
  let browseCount = 0;
  const run = (_program, args, options) => {
    if (args[0] === 'release') {
      events.push('download');
      const target = args[args.indexOf('--dir') + 1];
      writeFileSync(join(target, name), invalidDownload ? 'test signed binarx' : bytes);
    } else if (args.includes('PATCH')) {
      events.push('patch');
      body = JSON.parse(options.input).body;
    } else {
      events.push('refetch');
      return JSON.stringify(release);
    }
  };
  const drive = (_cli, args, cwd) => {
    const [action, arg] = args;
    events.push(action);
    if (action === 'create-folder') return { fid: 'folder' };
    if (action === 'browse') {
      const file_path = join(cwd, 'listing.jsonl');
      browseCount++;
      writeFileSync(file_path, sharedFiles.map(file => JSON.stringify({ ...file, fid: `${browseCount}|${file.fid}` })).join('\n'));
      return { hasMore: false, file_path };
    }
    if (action === 'upload') {
      if (partialUpload) {
        assert.ok(arg.endsWith(name));
        sharedFiles.push({ fid: 'canonical-apk', filename: name, file_type: '1', size: asset.size });
        const error = Error('夸克 upload 失败（-204）');
        error.uploaded = [{ fileName: name, fileSize: asset.size, fileId: 'short-apk' }];
        throw error;
      }
      assert.equal(args.length, 4);
      assert.ok(arg.endsWith('SHA256SUMS'));
      sharedFiles.push({ fid: 'canonical-sums', filename: 'SHA256SUMS', file_type: '1', size: 67 + name.length });
      return { successCount: 1, fids: ['sums'] };
    }
    if (action === 'share') {
      assert.deepEqual(args.slice(1, 3), ['3|canonical-apk', '4|canonical-sums']);
      return { share_url: url };
    }
    if (action === 'share-detail') return { files: partialShare ? sharedFiles.slice(0, 1) : sharedFiles };
    assert.fail(`意外调用 ${action}`);
  };
  const options = { state, run, drive };
  await assert.rejects(syncRelease(release, options), /文件校验失败/);
  assert.deepEqual(events.splice(0), ['download']);

  invalidDownload = false;
  await assert.rejects(syncRelease(release, options), /夸克 upload 失败/);
  assert.deepEqual(events.splice(0), ['download', 'create-folder', 'create-folder', 'browse', 'upload', 'browse']);

  partialUpload = false;
  await assert.rejects(syncRelease(release, options), /分享页文件/);
  assert.deepEqual(events.splice(0), ['create-folder', 'create-folder', 'browse', 'upload', 'browse', 'share', 'share-detail']);

  partialShare = false;
  await syncRelease(release, options);
  assert.deepEqual(events.splice(0), ['share-detail', 'refetch', 'patch']);
  assert.match(body, /夸克网盘下载/);
  assert.equal(await syncRelease({ ...release, body }, options), '夸克下载已发布');
  assert.deepEqual(events, []);
});
