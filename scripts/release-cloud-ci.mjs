// Runner-only build helpers. Local entrypoints dispatch workflows; they never call this file.
import { createHash } from 'node:crypto';
import { createReadStream, mkdtempSync, rmSync } from 'node:fs';
import { readdir, readFile, writeFile, mkdir, mkdtemp, rm, lstat, copyFile, chmod, appendFile } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { CLOUD_REPO, normalizeBuild, normalizePublish, expectedArtifacts, assertBuildRun } from './lib/release-cloud-contract.mjs';

const e = process.env;
const run = (command, args, options = {}) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...options }).trim();
const json = async path => JSON.parse(await readFile(path, 'utf8'));
export async function fileDigest(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size <= 0) throw Error('产物必须是非空常规文件');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { size: info.size, sha256: hash.digest('hex') };
}
function requireRunner() {
  if (e.GITHUB_ACTIONS !== 'true' || e.GITHUB_REPOSITORY !== CLOUD_REPO) throw Error('仅允许在本仓库 Actions 中执行');
}
function request() {
  return normalizeBuild({ version: e.RC_VERSION, commit_sha: e.RC_SHA, request_id: e.RC_REQUEST_ID, targets: e.RC_TARGETS, notes: e.RC_NOTES });
}
async function prepare() {
  const input = e.NOWEN_OFFICIAL_REGISTRY_TRUST_ROOTS_JSON;
  if (!input) throw Error('需要仓库变量 NOWEN_OFFICIAL_REGISTRY_TRUST_ROOTS_JSON');
  // Use the existing CLI so validation and generated format stay authoritative.
  const path = join(e.RUNNER_TEMP, 'release-trust-roots.json');
  await writeFile(path, input, { mode: 0o600 });
  run('node', ['scripts/generate-official-registry-trust-roots.mjs', '--input', path]);
}
async function plan() {
  const input = request();
  if (input.commit_sha !== e.GITHUB_SHA || run('git', ['rev-parse', 'HEAD']) !== input.commit_sha ||
      !/^refs\/heads\/(main|release\/[A-Za-z0-9][A-Za-z0-9._-]*)$/.test(e.GITHUB_REF || '')) throw Error('请选择 main/release 分支的准确 HEAD；不接受未提交源码或 Tag');
  if (e.GITHUB_RUN_ATTEMPT !== '1') throw Error('请用新请求 UUID 发起构建，避免混用不同 attempt 的产物');
  for (const path of ['package.json', 'package-lock.json', 'backend/package.json', 'backend/package-lock.json']) {
    const data = await json(path);
    if (data.version !== input.version || (path.endsWith('lock.json') && data.packages?.['']?.version !== input.version)) throw Error(`版本未提交或不一致：${path}`);
  }
  const gradle = await readFile('frontend/android/app/build.gradle', 'utf8');
  if (gradle.match(/versionName\s+["']([^"']+)/)?.[1] !== input.version) throw Error('Android 版本不一致');
  if (input.targets.includes('android') && e.RC_ANDROID_SIGNING_READY !== 'true') throw Error('Android 签名 Secrets 不完整');
  if (input.targets.includes('android') && !/^[a-f0-9]{64}$/.test((e.NOWEN_ANDROID_CERT_SHA256 || '').replace(/:/g, '').toLowerCase())) {
    throw Error('Android 正式构建需要仓库变量 NOWEN_ANDROID_CERT_SHA256（原签名证书 SHA-256）');
  }
  if (input.targets.includes('ios') && e.RC_IOS_SIGNING_READY !== 'true') throw Error('iOS 签名 Secrets 不完整');
  if (input.targets.includes('macos') && e.RC_MAC_SIGNING_ENABLED === 'true' && e.RC_MAC_SIGNING_READY !== 'true') throw Error('macOS 签名/公证 Secrets 不完整');
  if ((input.targets.includes('fpk') || input.targets.includes('fpk-native')) && (!/^https:\/\//.test(e.FNPACK_URL || '') || !/^[a-f0-9]{64}$/.test(e.FNPACK_SHA256 || ''))) throw Error('FPK 构建需要 FNPACK_URL 与 FNPACK_SHA256 仓库变量');
  if (input.targets.includes('hot')) {
    if (e.RC_HOT_UPDATE_SIGNING_READY !== 'true') throw Error('热更新构建需要 Secret NOWEN_HOT_UPDATE_PRIVATE_KEY（见 docs/architecture/hot-update.md）');
    if (!((await json('hot-update/public-keys.json')).keys?.length > 0)) throw Error('热更新构建需要先提交 hot-update/public-keys.json 里的公钥');
  }
  await prepare();
  await appendFile(e.GITHUB_OUTPUT, `targets=${JSON.stringify(input.targets)}\nplatforms=${JSON.stringify(input.targets.filter(t => ['windows', 'macos', 'linux'].includes(t)))}\n`);
}
async function stageFiles(source, output, pattern) {
  await mkdir(output, { recursive: true });
  const names = (await readdir(source)).filter(name => pattern.test(name));
  if (!names.length) throw Error(`没有找到产物：${source}`);
  for (const name of names) { await fileDigest(join(source, name)); await copyFile(join(source, name), join(output, name)); }
}
export function escapeJavaProperty(value) {
  return String(value).split("").map(char => /[A-Za-z0-9_./-]/.test(char)
    ? char
    : `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
}

async function androidSigning() {
  const password = e.NOWEN_ANDROID_KEYSTORE_PASSWORD, keyPassword = e.NOWEN_ANDROID_KEY_PASSWORD || password;
  if (!e.NOWEN_ANDROID_KEYSTORE_B64 || !password || !keyPassword || !e.NOWEN_ANDROID_KEY_ALIAS) throw Error('缺少 Android 发布签名 Secrets');
  await writeFile('frontend/android/app/cloud-release.keystore', Buffer.from(e.NOWEN_ANDROID_KEYSTORE_B64, 'base64'), { mode: 0o600 });
  await writeFile('frontend/android/keystore.properties', `storeFile=app/cloud-release.keystore\nstorePassword=${escapeJavaProperty(password)}\nkeyAlias=${escapeJavaProperty(e.NOWEN_ANDROID_KEY_ALIAS)}\nkeyPassword=${escapeJavaProperty(keyPassword)}\n`, { mode: 0o600 });
  const certificate = execFileSync('keytool', ['-exportcert', '-keystore', 'frontend/android/app/cloud-release.keystore', '-alias', e.NOWEN_ANDROID_KEY_ALIAS, '-storepass:env', 'NOWEN_ANDROID_KEYSTORE_PASSWORD'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const fingerprint = createHash('sha256').update(certificate).digest('hex');
  const expected = (e.NOWEN_ANDROID_CERT_SHA256 || '').replace(/:/g, '').toLowerCase();
  if (fingerprint !== expected) throw Error(`Android release keystore certificate SHA-256 ${fingerprint} does not match pinned NOWEN_ANDROID_CERT_SHA256 (${expected || 'missing'})`);
  console.log(`Android release keystore certificate SHA-256 verified: ${fingerprint}`);
}
async function androidStage() {
  // Match the SDK installed by release-build.yml, regardless of runner image updates.
  const dir = join(e.ANDROID_HOME, 'build-tools', '36.0.0');
  const apk = 'frontend/android/app/build/outputs/apk/release/app-release.apk';
  run(join(dir, 'apksigner'), ['verify', '--verbose', apk]);
  const certificateOutput = run(join(dir, 'apksigner'), ['verify', '--print-certs', apk]);
  const certificate = certificateOutput.match(/Signer #1 certificate SHA-256 digest:\s*([a-f0-9:]+)/i)?.[1]?.replace(/:/g, '').toLowerCase();
  const expectedCertificate = (e.NOWEN_ANDROID_CERT_SHA256 || '').replace(/:/g, '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expectedCertificate) || certificate !== expectedCertificate) {
    throw Error(`Android APK signing certificate fingerprint ${certificate || 'unrecognized output'} does not match NOWEN_ANDROID_CERT_SHA256 (${expectedCertificate || 'missing'})`);
  }
  console.log(`Android APK certificate SHA-256 verified with build-tools 36.0.0: ${certificate}`);
  const badging = run(join(dir, 'aapt'), ['dump', 'badging', apk]);
  const gradle = await readFile('frontend/android/app/build.gradle', 'utf8');
  const expectedCode = Number(gradle.match(/versionCode\s+(\d+)/)?.[1]);
  if (!Number.isSafeInteger(expectedCode) || !badging.includes("name='com.nowen.note'") ||
      !badging.includes(`versionName='${e.RC_VERSION}'`) || !badging.includes(`versionCode='${expectedCode}'`)) {
    throw Error('Android APK application ID / versionName / versionCode 不匹配');
  }
  const badgingLines = new Set(badging.split(/\r?\n/));
  for (const label of [
    "application-label:'NowenNote'",
    "application-label-en:'NowenNote'",
    "application-label-zh:'弄文笔记'",
    "application-label-zh-CN:'弄文笔记'",
    "application-label-zh-Hant:'弄文笔记'",
  ]) {
    if (!badgingLines.has(label)) {
      throw Error(`Android APK 中英文应用名称配置不完整：缺少 ${label}`);
    }
  }
  // 热更新信任锚点：APK 写入的壳指纹和公钥必须与本次提交一致，否则装上后永远收不到热更新。
  const nativeConfig = JSON.parse(run('unzip', ['-p', apk, 'assets/capacitor.config.json']));
  const { computeRuntimeVersions, gitTreeReader } = await import('./hot-update/lib/fingerprint.mjs');
  const activeKey = (await json('hot-update/public-keys.json')).keys?.[0];
  const anchors = nativeConfig.plugins?.NowenHotUpdateRuntime;
  if (anchors?.runtimeVersion !== computeRuntimeVersions(gitTreeReader(process.cwd())).android ||
      (anchors?.publicKey ?? '') !== (activeKey?.pem ?? '') || (nativeConfig.plugins?.LiveUpdate?.publicKey ?? '') !== (activeKey?.pem ?? '')) {
    throw Error('Android APK 的热更新壳指纹或公钥与源码不一致');
  }
  console.log(`Android hot-update anchors verified: runtime ${anchors.runtimeVersion}, key ${activeKey?.id ?? 'none'}`);
  await mkdir('release-android', { recursive: true });
  await copyFile(apk, `release-android/Nowen-Note-${e.RC_VERSION}.apk`);
  const aab = 'frontend/android/app/build/outputs/bundle/release/app-release.aab';
  if (!run('jarsigner', ['-verify', aab], { env: { ...e, LC_ALL: 'C' } }).includes('jar verified.')) throw Error('AAB 签名验证失败');
  await copyFile(aab, `release-android/Nowen-Note-${e.RC_VERSION}.aab`);
}
// Docker Hub stores and serves layers exactly as pushed. `docker save` on an overlay2
// runner exports uncompressed layers, which is how v1.5.4–v1.6.0 arm64 images reached
// Docker Hub at ~2.6x their gzip size. Reject such archives before they are staged.
export function assertGzipLayers(archive, read = member => run('tar', ['-xOf', archive, member])) {
  const pending = [...JSON.parse(read('index.json')).manifests];
  let layers = 0;
  while (pending.length) {
    const node = JSON.parse(read(`blobs/sha256/${pending.shift().digest.replace(/^sha256:/, '')}`));
    pending.push(...(node.manifests || []));
    for (const layer of node.layers || []) {
      if (!/^application\/vnd\.(oci\.image\.layer\.v1|docker\.image\.rootfs\.diff)\.tar/.test(layer.mediaType)) continue;
      if (!/gzip$/.test(layer.mediaType)) throw Error(`Docker 镜像层未压缩：${layer.mediaType}`);
      layers += 1;
    }
  }
  if (!layers) throw Error('Docker 镜像归档里没有找到镜像层');
}
async function dockerStage() {
  if (!['amd64', 'arm64'].includes(e.RC_ARCH)) throw Error('无效 Docker 架构');
  const ref = `${CLOUD_REPO}:v${e.RC_VERSION}-${e.RC_ARCH}`;
  const image = JSON.parse(run('docker', ['image', 'inspect', ref]))[0];
  if (image.Architecture !== e.RC_ARCH || image.Os !== 'linux' || image.Config.Labels['org.opencontainers.image.revision'] !== e.GITHUB_SHA || image.Config.Labels['org.opencontainers.image.version'] !== e.RC_VERSION) throw Error('Docker 镜像来源不一致');
  await mkdir('release-docker', { recursive: true });
  run('docker', ['run', '--rm', '--entrypoint', 'node', ref, '-e', "const Database=require('./backend/node_modules/better-sqlite3'); const db=new Database(':memory:'); db.prepare('select 1').get(); db.close(); require('./backend/node_modules/sharp')({create:{width:1,height:1,channels:4,background:'#fff'}}).png().toBuffer().catch(()=>process.exit(1));"]);
  // The archive is written by BuildKit (see release-build.yml), not `docker save`.
  assertGzipLayers('release-docker/image.tar');
  // Docker's image ID may be represented differently across runner image stores;
  // pin the exact transferred archive rather than trusting cross-runner Id equality.
  const archive = await fileDigest('release-docker/image.tar');
  await writeFile('release-docker/image.json', JSON.stringify({ ref, id: image.Id, archiveSha256: archive.sha256, arch: image.Architecture, sha: e.GITHUB_SHA, version: e.RC_VERSION }));
}
export async function loadImage(directory, version, sha, arch, execute = run) {
  const image = await json(join(directory, 'image.json'));
  if (image.arch !== arch || image.sha !== sha || image.version !== version || image.ref !== `${CLOUD_REPO}:v${version}-${arch}` || !/^sha256:[a-f0-9]{64}$/.test(image.id)) throw Error('Docker 镜像记录不匹配');
  const archive = await fileDigest(join(directory, 'image.tar'));
  if (!/^[a-f0-9]{64}$/.test(image.archiveSha256 || '') || archive.sha256 !== image.archiveSha256) {
    throw Error('Docker 镜像归档 SHA-256 不匹配');
  }
  execute('docker', ['load', '-i', join(directory, 'image.tar')]);
  const loaded = JSON.parse(execute('docker', ['image', 'inspect', '--platform', `linux/${arch}`, image.ref]))[0];
  const labels = loaded.Config?.Labels || {};
  // Validate provenance and runtime platform after importing the verified archive.
  // Image Id equality alone is not portable across OCI/containerd Docker stores.
  if (!/^sha256:[a-f0-9]{64}$/.test(loaded.Id || '') || loaded.Architecture !== arch || loaded.Os !== 'linux' ||
      labels['org.opencontainers.image.revision'] !== sha ||
      labels['org.opencontainers.image.version'] !== version) {
    throw Error('加载后的 Docker 镜像来源、架构或版本不匹配');
  }
  return { ...image, loadedImageId: loaded.Id };
}
async function downloadVerifiedFnpack() {
  const url = new URL(e.FNPACK_URL);
  if (url.protocol !== 'https:' || url.username || url.password) throw Error('无效 fnpack 下载地址');
  const result = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!result.ok) throw Error('fnpack 下载失败');
  const bytes = Buffer.from(await result.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== e.FNPACK_SHA256) throw Error('fnpack SHA256 不匹配');
  const binary = join(e.RUNNER_TEMP, 'fnpack');
  await writeFile(binary, bytes, { mode: 0o700 });
  return binary;
}
export async function setupFnpackSigning(binary, env = e, execute = run) {
  const keyB64 = String(env.NOWEN_FNOS_SIGNING_KEY_B64 || '').replace(/\s+/g, '');
  const crtB64 = String(env.NOWEN_FNOS_SIGNING_CRT_B64 || '').replace(/\s+/g, '');
  if (!keyB64 && !crtB64) return async () => {};
  if (!keyB64 || !crtB64) {
    throw Error('飞牛 FPK 签名需要同时配置 NOWEN_FNOS_SIGNING_KEY_B64 与 NOWEN_FNOS_SIGNING_CRT_B64');
  }
  const keyBytes = Buffer.from(keyB64, 'base64');
  const crtBytes = Buffer.from(crtB64, 'base64');
  if (!keyBytes.length || !crtBytes.length) {
    throw Error('飞牛 FPK 签名密钥或证书内容为空');
  }
  const certDir = await mkdtemp(join(env.RUNNER_TEMP || tmpdir(), 'nowen-fnos-signing-'));
  const keyPath = join(certDir, 'developer.key');
  const crtPath = join(certDir, 'developer.crt');
  try {
    await writeFile(keyPath, keyBytes, { mode: 0o600 });
    await writeFile(crtPath, crtBytes, { mode: 0o644 });
    execute(binary, ['cert', 'import', '-key', keyPath, '-crt', crtPath]);
    const status = execute(binary, ['cert', 'status']);
    if (status) console.log(`[fnos-signing] ${status}`);
  } catch (error) {
    await rm(certDir, { recursive: true, force: true });
    throw error;
  }
  return async () => {
    await rm(certDir, { recursive: true, force: true });
    if (env.GITHUB_ACTIONS === 'true') {
      await rm(join(homedir(), '.fnpack'), { recursive: true, force: true });
    }
  };
}
async function nas() {
  const targets = JSON.parse(e.RC_TARGETS);
  for (const arch of ['amd64', 'arm64']) await loadImage(`cloud-artifacts/release-docker-${arch}`, e.RC_VERSION, e.GITHUB_SHA, arch);
  if (targets.includes('fpk')) {
    const binary = await downloadVerifiedFnpack();
    const cleanupSigning = await setupFnpackSigning(binary);
    try {
      run('node', ['scripts/fpk/build-fpk.mjs'], { env: { ...e, DOCKERHUB_REPO: CLOUD_REPO, FPK_IMAGE_TAG: `v${e.RC_VERSION}`, FNPACK_BIN: binary } });
    } finally {
      await cleanupSigning();
    }
    await stageFiles('dist-fpk', 'release-fpk', /\.fpk$/);
  }
  if (targets.includes('upk')) {
    await chmod('ugcli', 0o700);
    run('node', ['scripts/upk/build-upk.mjs', '--version', e.RC_VERSION, '--arch', 'all', '--image', `${CLOUD_REPO}:v${e.RC_VERSION}`], { env: { ...e, DOCKERHUB_REPO: CLOUD_REPO } });
    await stageFiles('dist-upk', 'release-upk', /\.upk$/);
  }
}
async function fpkNative() {
  const { mergeStagedNativeFpkDirs } = await import('./fpk-native/lib.mjs');
  const binary = await downloadVerifiedFnpack();
  const cleanupSigning = await setupFnpackSigning(binary);
  const stageBase = 'fpk-native-stages';
  const workRoot = join(e.RUNNER_TEMP, 'fpk-native-pack');
  await mkdir(workRoot, { recursive: true });
  await mkdir('release-fpk-native', { recursive: true });

  const specs = [
    { key: 'x86', fileArch: 'x86_64' },
    { key: 'arm', fileArch: 'arm64' },
  ];
  try {
    const stagedDirs = {};
    for (const spec of specs) {
      const archive = join(stageBase, `fpk-native-stage-${spec.key}`, `stage-${spec.fileArch}.tar.gz`);
      const extractRoot = join(workRoot, spec.fileArch);
      await mkdir(extractRoot, { recursive: true });
      run('tar', ['-xzf', archive, '-C', extractRoot]);
      stagedDirs[spec.key] = join(extractRoot, `nowen-note-native-${e.RC_VERSION}-${spec.fileArch}`);
    }

    const universalDir = join(workRoot, `nowen-note-native-${e.RC_VERSION}-all`);
    mergeStagedNativeFpkDirs({
      x86Dir: stagedDirs.x86,
      armDir: stagedDirs.arm,
      outDir: universalDir,
      appName: 'nowen-note',
      version: e.RC_VERSION,
      servicePort: '3501',
    });

    const packOut = join(workRoot, 'out-all');
    await mkdir(packOut, { recursive: true });
    run(binary, ['build', '-d', universalDir], { cwd: packOut });
    const generated = [
      ...(await readdir(packOut)).filter(f => f.toLowerCase().endsWith('.fpk')).map(f => join(packOut, f)),
      ...(await readdir(universalDir)).filter(f => f.toLowerCase().endsWith('.fpk')).map(f => join(universalDir, f)),
    ];
    if (generated.length !== 1) throw Error(`通用原生 FPK 打包产物数量异常：${generated.length}`);
    const dest = join('release-fpk-native', `nowen-note-native-${e.RC_VERSION}.fpk`);
    await copyFile(generated[0], dest);
  } finally {
    await cleanupSigning();
  }
  const files = await artifactInventory('release-fpk-native');
  verifyNativeFpk('release-fpk-native', files, e.RC_VERSION);
}
async function artifactInventory(directory) {
  const entries = await readdir(directory);
  const files = [];
  for (const name of entries.sort()) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(name)) throw Error('无效产物文件名');
    files.push({ name, ...await fileDigest(join(directory, name)) });
  }
  if (!files.length) throw Error('空产物');
  return files;
}
function verifyFpk(directory, files, version) {
  const name = `nowen-note-${version}.fpk`;
  if (files.length !== 1 || files[0].name !== name) throw Error(`FPK 产物必须为 ${name}`);
  const archive = join(directory, name);
  const manifest = run('tar', ['-xOf', archive, 'manifest']);
  if (!/^platform[ \t]*=[ \t]*all[ \t]*$/m.test(manifest) || /^arch[ \t]*=[ \t]*\S+/m.test(manifest)) {
    throw Error('FPK 必须支持 AMD64 和 ARM64');
  }
  const app = execFileSync('tar', ['-xOf', archive, 'app.tgz']);
  const compose = run('tar', ['-xzOf', '-', 'docker/docker-compose.yaml'], { input: app, stdio: ['pipe', 'pipe', 'inherit'] });
  const image = compose.match(/^[ \t]*image:[ \t]*(\S+)[ \t]*$/m)?.[1];
  if (image !== `${CLOUD_REPO}:v${version}` || /^[ \t]*platform[ \t]*:/m.test(compose)) {
    throw Error('FPK 必须引用本版本的多架构镜像，并由 Docker 选择平台');
  }
}
function listNativeFpkMembers(archive) {
  // tar -tf 仅列文件名，无法识别指向构建机的软链接。GNU tar 和 bsdtar 的详细列表均以文件类型开头。
  const options = { maxBuffer: 64 * 1024 * 1024 };
  const link = run('tar', ['-tvf', archive], options).split(/\r?\n/).find(line => /^[lh]/.test(line));
  if (link) throw Error(`原生 FPK 不得包含链接：${link}`);
  return run('tar', ['-tf', archive], options).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

export function verifyNativeFpk(directory, files, version) {
  const expectedName = `nowen-note-native-${version}.fpk`;
  const actualNames = files.map(f => f.name).sort();
  if (actualNames.length !== 1 || actualNames[0] !== expectedName) {
    throw Error(`原生 FPK 产物必须为单架构合一通用包：${expectedName}`);
  }
  const archive = join(directory, expectedName);
  const archiveMembers = listNativeFpkMembers(archive);
  const resolveMember = target => {
    const hit = archiveMembers.find(member => member.replace(/^\.\//, '') === target);
    if (!hit) throw Error(`原生 FPK (${expectedName}) 缺少归档成员：${target}`);
    return hit;
  };
  const manifest = run('tar', ['-xOf', archive, resolveMember('manifest')]);
  const escapedVersion = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!new RegExp(`^version[ \\t]*=[ \\t]*${escapedVersion}[ \\t]*$`, 'm').test(manifest)) {
    throw Error(`原生 FPK (${expectedName}) manifest 版本与 ${version} 不一致`);
  }
  if (!/^platform[ \t]*=[ \t]*all[ \t]*$/m.test(manifest) || /^arch[ \t]*=[ \t]*\S+/m.test(manifest)) {
    throw Error(`原生 FPK (${expectedName}) platform 必须为 all 且不得固定 arch`);
  }
  if (!/^service_port[ \t]*=[ \t]*\d+[ \t]*$/m.test(manifest)) {
    throw Error(`原生 FPK (${expectedName}) 缺少 service_port`);
  }
  const privilege = JSON.parse(run('tar', ['-xOf', archive, resolveMember('config/privilege')]));
  if (privilege?.defaults?.['run-as'] !== 'package') {
    throw Error(`原生 FPK (${expectedName}) 必须使用 run-as=package 最小权限`);
  }
  const resource = JSON.parse(run('tar', ['-xOf', archive, resolveMember('config/resource')]));
  if (resource['docker-project']) {
    throw Error(`原生 FPK (${expectedName}) 不得包含 docker-project`);
  }
  const appMember = resolveMember('app.tgz');
  const inspectDir = mkdtempSync(join(tmpdir(), 'nowen-fpk-native-verify-'));
  let appMembers;
  try {
    execFileSync('tar', ['-xf', archive, '-C', inspectDir, appMember], { stdio: 'inherit' });
    appMembers = listNativeFpkMembers(join(inspectDir, appMember));
  } finally {
    rmSync(inspectDir, { recursive: true, force: true });
  }
  const entryList = appMembers.map(member => member.replace(/^\.\//, ''));
  const entries = new Set(entryList);
  if (entries.has('docker/docker-compose.yaml')) {
    throw Error(`原生 FPK (${expectedName}) 不得包含 Docker Compose 文件`);
  }
  for (const required of [
    'bin/x86_64/node',
    'bin/x86_64/ffmpeg',
    'bin/arm64/node',
    'bin/arm64/ffmpeg',
    'server/backend/dist/index.hardened.js',
    'server/backend/dist/startup-check.js',
    'server/frontend/dist/index.html',
  ]) {
    if (!entries.has(required)) {
      throw Error(`原生 FPK (${expectedName}) 缺少运行时文件：${required}`);
    }
  }
  if (entries.has('server/backend/node_modules/better-sqlite3/build/Release/better_sqlite3.node')) {
    throw Error(`原生 FPK (${expectedName}) 不得残留单架构 better-sqlite3/build/Release/better_sqlite3.node`);
  }
  for (const archTag of ['x64', 'arm64']) {
    const bindingRe = new RegExp(`^server/backend/node_modules/better-sqlite3/lib/binding/node-v\\d+-linux-${archTag}/better_sqlite3\\.node$`);
    if (!entryList.some(line => bindingRe.test(line))) {
      throw Error(`原生 FPK (${expectedName}) 缺少 better-sqlite3 (${archTag}) 原生绑定`);
    }
    for (const prefix of [
      `server/backend/node_modules/@img/sharp-linux-${archTag}/`,
      `server/backend/node_modules/@img/sharp-libvips-linux-${archTag}/`,
      `server/backend/node_modules/sqlite-vec-linux-${archTag}/`,
    ]) {
      if (!entryList.some(line => line.startsWith(prefix))) {
        throw Error(`原生 FPK (${expectedName}) 缺少原生依赖目录：${prefix}`);
      }
    }
  }
}
export async function makeManifest(input, directory, source) {
  const names = expectedArtifacts(input);
  const actual = (await readdir(directory)).filter(n => n.startsWith('release-') && n !== 'release-manifest').sort();
  if (JSON.stringify(actual) !== JSON.stringify([...names].sort())) throw Error('产物目标缺失或多出未选择目标');
  const artifacts = [];
  for (const name of names) {
    const dir = join(directory, name);
    const entry = await lstat(dir);
    if (!entry.isDirectory() || entry.isSymbolicLink()) throw Error('产物目录不是常规目录');
    if (['release-windows', 'release-macos', 'release-linux'].includes(name)) {
      const { verifyFormalDirectory } = await import('./release-center-formal-assets.mjs');
      await verifyFormalDirectory(dir, { platform: name.slice(8), version: input.version });
    }
    const files = await artifactInventory(dir);
    if (name === 'release-fpk') verifyFpk(dir, files, input.version);
    if (name === 'release-fpk-native') verifyNativeFpk(dir, files, input.version);
    artifacts.push({ name, files });
  }
  return { schema: 1, repository: CLOUD_REPO, ...input, ...source, artifacts };
}
async function macProof() {
  const signed = e.RC_MAC_SIGNING === 'true';
  if (signed) {
    for (const folder of ['mac', 'mac-arm64']) {
      const directory = join('dist-electron', folder);
      const apps = (await readdir(directory)).filter(name => name.endsWith('.app'));
      if (apps.length !== 1) throw Error('macOS 应用集合不完整');
      const app = join(directory, apps[0]);
      run('codesign', ['--verify', '--deep', '--strict', app]);
      const identity = spawnSync('codesign', ['-d', '--verbose=4', app], { encoding: 'utf8' });
      if (identity.status !== 0 || !identity.stderr.includes('Authority=Developer ID Application:')) throw Error('缺少 Developer ID Application 签名');
      run('xcrun', ['stapler', 'validate', app]);
    }
  }
  // Policy: public GitHub macOS builds are distributed unsigned and unnotarized.
  // Record the actual state; never fabricate a Developer ID / notarization proof.
  const proof = { sha: e.RC_SHA, version: e.RC_VERSION, request_id: e.RC_REQUEST_ID, run_id: Number(e.GITHUB_RUN_ID), run_attempt: Number(e.GITHUB_RUN_ATTEMPT), distribution: 'unsigned', signed, notarized: signed, files: await artifactInventory('rc-candidate/macos/assets') };
  await mkdir('mac-proof', { recursive: true });
  await writeFile('mac-proof/signature.json', JSON.stringify(proof));
}
export async function verifyMacProof(manifest, directory) {
  if (!manifest.targets.includes('macos')) return;
  const proof = await json(join(directory, 'release-macos-proof/signature.json'));
  // An unsigned macOS download is allowed by release policy, but its provenance,
  // exact SHA-256 file inventory and explicit UNSIGNED status remain mandatory.
  // Mixed or forged signed/notarized states must never be accepted.
  if (proof.distribution !== 'unsigned' || proof.signed !== false || proof.notarized !== false ||
      proof.sha !== manifest.commit_sha || proof.version !== manifest.version ||
      proof.request_id !== manifest.request_id || proof.run_id !== manifest.run_id ||
      proof.run_attempt !== manifest.run_attempt ||
      JSON.stringify(proof.files) !== JSON.stringify(manifest.artifacts.find(a => a.name === 'release-macos')?.files)) {
    throw Error('macOS 未签名分发证明、构建来源或 SHA-256 产物清单不匹配；禁止发布');
  }
}
async function manifest() {
  if (e.GITHUB_RUN_ATTEMPT !== '1') throw Error('请使用新请求 UUID 完整重建；不混用旧 attempt 的产物');
  const data = await makeManifest(request(), 'cloud-artifacts', { run_id: Number(e.GITHUB_RUN_ID), run_attempt: Number(e.GITHUB_RUN_ATTEMPT) });
  await writeFile('release-manifest.json', JSON.stringify(data, null, 2));
  await appendFile(e.GITHUB_STEP_SUMMARY, `## 构建完成，等待发布确认\n版本：${data.version}\n源码：${data.commit_sha}\n目标：${data.targets.join(', ')}\n产物保留 7 天；构建没有上传任何发布渠道。\n`);
}
export async function verifyManifest(manifest, directory, sourceRun, input) {
  assertBuildRun(sourceRun, input.source_run_id, input.source_attempt);
  if (manifest.schema !== 1 || manifest.repository !== CLOUD_REPO || manifest.run_id !== sourceRun.id || manifest.run_attempt !== sourceRun.run_attempt || manifest.commit_sha !== sourceRun.head_sha || manifest.version !== input.version || sourceRun.display_title !== `Release build ${manifest.request_id}`) throw Error('产物清单来源不匹配');
  const request = normalizeBuild(manifest);
  const rebuilt = await makeManifest(request, directory, { run_id: manifest.run_id, run_attempt: manifest.run_attempt });
  if (JSON.stringify(rebuilt) !== JSON.stringify(manifest)) throw Error('产物大小、摘要或清单被改变');
  if (input.channels.includes('github')) {
    if (!request.targets.includes('fpk')) throw Error('正式发布 GitHub 版本需要双架构飞牛 FPK；请用 fpk 目标重新构建');
    if (!input.channels.includes('docker')) throw Error('发布 NAS 包必须同时发布本次构建的 Docker 镜像');
    await verifyMacProof(manifest, directory);
  }
  if (input.channels.includes('docker') && !request.targets.includes('docker')) throw Error('本次构建没有 Docker 镜像');
  if (input.channels.includes('testflight') && !request.targets.includes('ios')) throw Error('本次构建没有 IPA');
  return manifest;
}
const api = path => JSON.parse(run('gh', ['api', `repos/${CLOUD_REPO}/${path}`]));
async function verify() {
  const input = normalizePublish({ version: e.RC_VERSION, request_id: e.RC_REQUEST_ID, source_run_id: e.RC_SOURCE_RUN, source_attempt: e.RC_SOURCE_ATTEMPT, channels: e.RC_CHANNELS, confirmation: e.RC_CONFIRMATION });
  const source = api(`actions/runs/${input.source_run_id}`);
  const manifest = await json('cloud-artifacts/release-manifest/release-manifest.json');
  // The manifest itself must come from the same, successful build; no local files are trusted.
  await verifyManifest(manifest, 'cloud-artifacts', source, input);
  await writeFile('verified-release.json', JSON.stringify(manifest));
  return manifest;
}
async function main(command) {
  requireRunner();
  const commands = { plan, prepare, 'android-signing': androidSigning, 'android-stage': androidStage, 'docker-stage': dockerStage, nas, 'fpk-native': fpkNative, manifest, verify, 'mac-proof': macProof };
  if (!commands[command]) throw Error('未知 Actions 操作');
  await commands[command]();
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
