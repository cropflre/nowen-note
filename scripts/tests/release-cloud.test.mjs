import assert from "node:assert/strict";
import { test } from "node:test";
import { BUILD_TARGETS, normalizeBuild, normalizePublish, expectedArtifacts, assertBuildRun } from "../lib/release-cloud-contract.mjs";

const sha = "a".repeat(40);
const id = "21ca8625-56db-467f-a27b-e2b2e5addcd9";
test("cloud requests expand aliases and include Docker for NAS, without adding upload permission", () => {
  const request = normalizeBuild({ version: "1.5.3", commit_sha: sha, request_id: id, targets: "pc,upk" });
  assert.deepEqual(request.targets, ["windows", "macos", "linux", "docker", "upk"]);
  assert.ok(expectedArtifacts(request).includes("release-docker-arm64"));
  assert.equal(request.publish, undefined);
});
test("malformed and unsupported inputs fail before dispatch", () => {
  for (const extra of [{targets:"pc; curl evil"}, {targets:""}, {commit_sha:"main"}, {version:"1.5.3\nBAD=1"}, {request_id:"bad"}])
    assert.throws(() => normalizeBuild({version:"1.5.3",commit_sha:sha,request_id:id,targets:"pc",...extra}));
});
test("publishing requires explicit version confirmation and source attempt", () => {
  const input = {version:"1.5.3", request_id:id, source_run_id:101, source_attempt:1, channels:"github"};
  assert.throws(() => normalizePublish(input));
  assert.throws(() => normalizePublish({...input,confirmation:"1.5.3",channels:"store"}));
  assert.equal(normalizePublish({...input,confirmation:"1.5.3"}).source_run_id, 101);
});
test("only completed successful unified builds from this repo and exact attempt can be published", () => {
  const run = {id:101,run_attempt:1,event:"workflow_dispatch",path:".github/workflows/release-build.yml",status:"completed",conclusion:"success",head_sha:sha,display_title:`Release build ${id}`,repository:{full_name:"cropflre/nowen-note"}};
  assert.doesNotThrow(() => assertBuildRun(run,101,1));
  for (const extra of [{conclusion:"failure"},{path:".github/workflows/release-center-candidate.yml"},{run_attempt:2},{event:"pull_request"},{repository:{full_name:"attacker/fork"}}])
    assert.throws(() => assertBuildRun({...run,...extra},101,1));
});

import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeManifest, verifyManifest, fileDigest } from '../release-cloud-ci.mjs';
import { parseArgs } from '../release-cloud.mjs';
test('artifact verification rejects changed bytes, missing targets and foreign source attempts', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'nowen-cloud-inventory-'));
  t.after(() => rm(directory, {recursive:true,force:true}));
  await mkdir(join(directory,'release-clipper'));
  await writeFile(join(directory,'release-clipper','clipper.zip'),'fixture package');
  for (const arch of ['amd64', 'arm64']) {
    const imageDirectory = join(directory, `release-docker-${arch}`);
    await mkdir(imageDirectory);
    await writeFile(join(imageDirectory, 'image.json'), 'fixture image');
  }
  const input = normalizeBuild({version:'1.5.3',request_id:id,commit_sha:sha,targets:'clipper,docker'});
  const source = {id:101,run_attempt:1,event:'workflow_dispatch',path:'.github/workflows/release-build.yml',status:'completed',conclusion:'success',head_sha:sha,display_title:`Release build ${id}`,repository:{full_name:'cropflre/nowen-note'}};
  const publish = normalizePublish({version:'1.5.3',request_id:id,source_run_id:101,source_attempt:1,channels:'docker',confirmation:'1.5.3'});
  const manifest = await makeManifest(input,directory,{run_id:101,run_attempt:1});
  await mkdir(join(directory,'release-manifest'));
  await writeFile(join(directory,'release-manifest','release-manifest.json'),JSON.stringify(manifest));
  await verifyManifest(manifest,directory,source,publish);
  await assert.rejects(verifyManifest(manifest,directory,source,{...publish,channels:['github','docker']}), /需要双架构飞牛 FPK/);
  await assert.rejects(verifyManifest(manifest,directory,{...source,run_attempt:2},publish));
  await assert.rejects(verifyManifest(manifest,directory,source,{...publish,channels:['testflight']}));
  await writeFile(join(directory,'release-clipper','clipper.zip'),'tampered package');
  await assert.rejects(verifyManifest(manifest,directory,source,publish));
  await rm(join(directory,'release-clipper'),{recursive:true});
  await assert.rejects(makeManifest(input,directory,{run_id:101,run_attempt:1}));
});
test('the release inventory accepts a universal FPK and rejects architecture or image mismatches', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'nowen-fpk-inventory-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const request = normalizeBuild({ version: '1.6.2', request_id: id, commit_sha: sha, targets: 'fpk' });
  for (const arch of ['amd64', 'arm64']) {
    const imageDirectory = join(directory, `release-docker-${arch}`);
    await mkdir(imageDirectory);
    await writeFile(join(imageDirectory, 'image.json'), 'fixture image');
  }
  await mkdir(join(directory, 'release-fpk'));
  await mkdir(join(directory, 'docker'));
  const inventory = () => makeManifest(request, directory, { run_id: 101, run_attempt: 1 });
  const universal = 'platform = all\n';
  const compose = 'services:\n  nowen-note:\n    image: cropflre/nowen-note:v1.6.2\n';
  for (const { manifest, yaml, error } of [
    { manifest: universal, yaml: compose },
    { manifest: 'arch = x86_64\n', yaml: compose, error: /必须支持 AMD64 和 ARM64/ },
    { manifest: universal + 'arch = x86_64\n', yaml: compose, error: /必须支持 AMD64 和 ARM64/ },
    { manifest: universal, yaml: compose + '    platform: linux/amd64\n', error: /由 Docker 选择平台/ },
    { manifest: universal, yaml: compose.replace('v1.6.2', 'latest'), error: /必须引用本版本/ },
  ]) {
    await writeFile(join(directory, 'manifest'), manifest);
    await writeFile(join(directory, 'docker/docker-compose.yaml'), yaml);
    execFileSync('tar', ['-czf', 'app.tgz', 'docker/docker-compose.yaml'], { cwd: directory });
    execFileSync('tar', ['-cf', 'release-fpk/nowen-note-1.6.2.fpk', 'manifest', 'app.tgz'], { cwd: directory });
    if (error) await assert.rejects(inventory(), error);
    else assert.equal((await inventory()).artifacts.at(-1).files[0].name, 'nowen-note-1.6.2.fpk');
  }
});
test('all ships only the Docker FPK; the native FPK has to be selected explicitly', () => {
  const base = { version: '1.6.5', request_id: id, commit_sha: sha };
  const all = normalizeBuild({ ...base, targets: 'all' });
  assert.equal(all.targets.includes('fpk-native'), false);
  assert.deepEqual(all.targets, BUILD_TARGETS.filter(target => target !== 'fpk-native'));
  assert.ok(all.targets.includes('fpk'));
  assert.equal(expectedArtifacts(all).includes('release-fpk-native'), false);
  assert.deepEqual(normalizeBuild({ ...base, targets: 'all,fpk-native' }).targets, BUILD_TARGETS);
});
test('fpk-native is an independent target whose universal dual-arch archive is verified in the release inventory', async t => {
  const request = normalizeBuild({ version: '1.6.4', request_id: id, commit_sha: sha, targets: 'fpk-native' });
  assert.deepEqual(request.targets, ['fpk-native']);
  assert.deepEqual(expectedArtifacts(request), ['release-fpk-native']);

  const directory = await mkdtemp(join(tmpdir(), 'nowen-fpk-native-inventory-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'release-fpk-native'));

  const validAppEntries = [
    'bin/x86_64/node',
    'bin/x86_64/ffmpeg',
    'bin/arm64/node',
    'bin/arm64/ffmpeg',
    'server/backend/dist/index.hardened.js',
    'server/backend/dist/startup-check.js',
    'server/frontend/dist/index.html',
    'server/backend/node_modules/better-sqlite3/lib/binding/node-v137-linux-x64/better_sqlite3.node',
    'server/backend/node_modules/better-sqlite3/lib/binding/node-v137-linux-arm64/better_sqlite3.node',
    'server/backend/node_modules/@img/sharp-linux-x64/lib/sharp.node',
    'server/backend/node_modules/@img/sharp-linux-arm64/lib/sharp.node',
    'server/backend/node_modules/@img/sharp-libvips-linux-x64/lib/libvips.so',
    'server/backend/node_modules/@img/sharp-libvips-linux-arm64/lib/libvips.so',
    'server/backend/node_modules/sqlite-vec-linux-x64/vec0.so',
    'server/backend/node_modules/sqlite-vec-linux-arm64/vec0.so',
  ];

  const buildArchive = async (fileName, {
    manifestText,
    privilegeObj = { defaults: { 'run-as': 'package' }, username: 'nowen-note', groupname: 'nowen-note' },
    resourceObj = { 'data-share': { shares: [{ name: 'nowen-note/data', permission: { rw: ['nowen-note'] } }] } },
    appEntries = validAppEntries,
  }) => {
    const stage = await mkdtemp(join(directory, 'stage-'));
    const appDir = join(stage, 'app-content');
    await mkdir(join(stage, 'config'), { recursive: true });
    await writeFile(join(stage, 'manifest'), manifestText);
    await writeFile(join(stage, 'config/privilege'), JSON.stringify(privilegeObj));
    await writeFile(join(stage, 'config/resource'), JSON.stringify(resourceObj));
    for (const rel of appEntries) {
      const target = join(appDir, rel);
      await mkdir(join(target, '..'), { recursive: true });
      await writeFile(target, 'stub');
    }
    execFileSync('tar', ['-czf', join(stage, 'app.tgz'), '-C', appDir, '.']);
    execFileSync('tar', ['-cf', join(directory, 'release-fpk-native', fileName), '-C', stage, 'manifest', 'config/privilege', 'config/resource', 'app.tgz']);
  };

  const validAll = 'appname = nowen-note\nversion = 1.6.4\nplatform = all\nservice_port = 3501\n';

  // 旧双分包命名拒绝
  await buildArchive('nowen-note-native-1.6.4-x86_64.fpk', { manifestText: validAll });
  await assert.rejects(makeManifest(request, directory, { run_id: 101, run_attempt: 1 }), /单架构合一通用包/);
  await rm(join(directory, 'release-fpk-native', 'nowen-note-native-1.6.4-x86_64.fpk'));

  // 完整合并通用包通过
  await buildArchive('nowen-note-native-1.6.4.fpk', { manifestText: validAll });
  const ok = await makeManifest(request, directory, { run_id: 101, run_attempt: 1 });
  assert.deepEqual(
    ok.artifacts[0].files.map(f => f.name),
    ['nowen-note-native-1.6.4.fpk'],
  );

  // 违规用例逐个拒绝
  const badCases = [
    [{ manifestText: validAll.replace('platform = all', 'platform = x86') }, /platform 必须为 all/],
    [{ manifestText: validAll, privilegeObj: { defaults: { 'run-as': 'root' } } }, /run-as=package/],
    [{ manifestText: validAll, resourceObj: { 'docker-project': { projects: [] } } }, /不得包含 docker-project/],
    [{ manifestText: validAll, appEntries: [...validAppEntries, 'docker/docker-compose.yaml'] }, /不得包含 Docker Compose/],
    [{ manifestText: validAll, appEntries: validAppEntries.filter(e => e !== 'bin/arm64/ffmpeg') }, /缺少运行时文件：bin\/arm64\/ffmpeg/],
    [{ manifestText: validAll, appEntries: validAppEntries.filter(e => !e.includes('linux-arm64/better_sqlite3.node')) }, /缺少 better-sqlite3 \(arm64\) 原生绑定/],
    [{ manifestText: validAll, appEntries: [...validAppEntries, 'server/backend/node_modules/better-sqlite3/build/Release/better_sqlite3.node'] }, /不得残留单架构 better-sqlite3/],
  ];
  for (const [opts, pattern] of badCases) {
    await buildArchive('nowen-note-native-1.6.4.fpk', opts);
    await assert.rejects(makeManifest(request, directory, { run_id: 101, run_attempt: 1 }), pattern);
  }
});
test('remote CLI cannot accept local build flags or injected extra arguments', () => {
  assert.equal(parseArgs(['--target','pc,android','--wait']).wait,true);
  for (const args of [['--desktop-build','local'],['--push'],['--target'],['--version','--wait']]) assert.throws(() => parseArgs(args));
});

import { publishGitHub } from '../release-cloud-publish.mjs';
test('publisher reconciles a lost upload response, refuses tampering, and never overwrites foreign releases', async t => {
  const directory = await mkdtemp(join(tmpdir(),'nowen-cloud-publisher-'));
  t.after(() => rm(directory,{recursive:true,force:true}));
  const previous = process.env.GITHUB_STEP_SUMMARY;
  process.env.GITHUB_STEP_SUMMARY = join(directory,'summary');
  t.after(() => { if(previous === undefined) delete process.env.GITHUB_STEP_SUMMARY; else process.env.GITHUB_STEP_SUMMARY=previous; });
  const file = {name:'Nowen-Note-1.5.3-arm64.dmg',size:10,sha256:'c'.repeat(64)};
  const manifest = {version:'1.5.3',run_id:101,run_attempt:1,commit_sha:sha,targets:['macos'],artifacts:[{name:'release-macos',files:[file]}]};
  let tag=null, release=null, assets=[], uploads=0, publishes=0, drafts=0, loseUpload=true;
  const api = async (path, method='GET', body) => {
    if (path.startsWith('git/ref/tags/')) return tag;
    if (path==='git/refs') { tag={object:{type:'commit',sha:body.sha}}; return tag; }
    if (path.startsWith('releases/tags/')) return release?.draft ? null : release;
    if (path.startsWith('releases?per_page=100&page=')) return release ? [release] : [];
    if (path==='releases' && method==='POST') { drafts++; release={...body,id:1}; return release; }
    if (path.includes('/assets?')) return assets;
    if (path==='releases/1' && method==='PATCH') { publishes++; release.draft=false; return release; }
    throw Error(`unexpected API ${method} ${path}`);
  };
  const execute = () => { uploads++; assets=[{name:file.name,size:10,digest:`sha256:${file.sha256}`}]; if(loseUpload) throw Error('response lost'); };
  await assert.rejects(publishGitHub(manifest,api,execute),/response lost/);
  assert.equal(publishes,0); assert.equal(release.draft,true);
  assert.match(release.body,/macOS 安装包未进行 Apple Developer ID 签名或公证/);
  loseUpload=false;
  await publishGitHub(manifest,api,execute);
  assert.equal(uploads,1); assert.equal(drafts,1); assert.equal(publishes,1);
  await publishGitHub(manifest,api,execute); assert.equal(publishes,1);
  assets[0].digest=`sha256:${'d'.repeat(64)}`;
  await assert.rejects(publishGitHub(manifest,api,execute),/摘要不匹配/);
  release.body='foreign release'; tag=null;
  await assert.rejects(publishGitHub(manifest,api,execute),/禁止接管/);
  assert.equal(tag,null);
});

test('GitHub draft discovery refuses foreign and duplicate drafts before writing', async () => {
  const manifest={version:'1.5.4',run_id:101,run_attempt:1,commit_sha:sha,artifacts:[{name:'release-clipper',files:[{name:'clipper.zip',size:1,sha256:'c'.repeat(64)}]}]};
  const marker=`<!-- nowen-cloud:101:1:${sha} -->`;
  for(const [drafts,error] of [
    [[{id:1,tag_name:'v1.5.4',draft:true,body:'foreign'}],/禁止接管/],
    [[{id:1,tag_name:'v1.5.4',draft:true,body:marker},{id:2,tag_name:'v1.5.4',draft:true,body:marker}],/多个同标签/],
  ]) {
    let writes=0;
    const api=async (path,method='GET')=>{
      if(method!=='GET'){writes++;throw Error('unexpected write');}
      if(path.startsWith('git/ref/tags/'))return {object:{type:'commit',sha}};
      if(path.startsWith('releases/tags/'))return null;
      if(path.startsWith('releases?per_page=100&page='))return drafts;
      throw Error('unexpected API '+path);
    };
    await assert.rejects(publishGitHub(manifest,api,()=>{writes++;}),error);
    assert.equal(writes,0);
  }
});

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
test('CLI persists an uncertain dispatch, then finds it once even after the branch moves', {skip:process.platform==='win32'}, async t => {
  const directory=await mkdtemp(join(tmpdir(),'nowen-cloud-cli-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  await mkdir(join(directory,'bin'));
  const calls=join(directory,'calls'), accepted=join(directory,'accepted');
  await writeFile(join(directory,'bin','gh'),`#!${process.execPath}
const fs=require('node:fs');const args=process.argv.slice(2);fs.appendFileSync(process.env.CLOUD_CALLS,JSON.stringify(args)+'\\n');
if(args[0]==='api') console.log('a'.repeat(40));
else if(args[0]==='run'&&args[1]==='list') console.log(fs.existsSync(process.env.CLOUD_ACCEPTED)?JSON.stringify([{databaseId:101,displayTitle:'Release build ${id}',headSha:'a'.repeat(40),url:'https://github.com/cropflre/nowen-note/actions/runs/101'}]):'[]');
else if(args[0]==='workflow'){fs.writeFileSync(process.env.CLOUD_ACCEPTED,'accepted');process.exit(1);}
else process.exit(2);
`,{mode:0o755});
  const args=[fileURLToPath(new URL('../release-cloud.mjs',import.meta.url)),'--branch','release/v1.5.4','--version','1.5.3','--target','clipper','--request-id',id.toUpperCase()];
  const env={...process.env,PATH:`${join(directory,'bin')}:${process.env.PATH}`,NOWEN_RELEASE_DATA:join(directory,'data'),CLOUD_CALLS:calls,CLOUD_ACCEPTED:accepted};
  const first=spawnSync(process.execPath,args,{encoding:'utf8',env});assert.equal(first.status,1);assert.match(first.stderr,/触发结果待核实/);
  const second=spawnSync(process.execPath,args,{encoding:'utf8',env});assert.equal(second.status,0,second.stderr);assert.match(second.stdout,/actions\/runs\/101/);
  const records=(await readFile(calls,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(records.filter(args=>args[0]==='workflow').length,1);
  assert.equal(records.filter(args=>args[0]==='api').length,1);
  const conflict=spawnSync(process.execPath,[...args,'--target','android'],{encoding:'utf8',env});assert.equal(conflict.status,1);assert.match(conflict.stderr,/其他参数/);
});

import { verifyMacProof } from '../release-cloud-ci.mjs';
test('unsigned macOS release requires explicit truthful status and exact pinned source/inventory', async t => {
 const directory=await mkdtemp(join(tmpdir(),'nowen-cloud-mac-proof-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 await mkdir(join(directory,'release-macos-proof'));
 const manifest={targets:['macos'],version:'1.5.5',request_id:id,run_id:101,run_attempt:1,commit_sha:sha,artifacts:[{name:'release-macos',files:[{name:'mac.zip',size:1,sha256:'b'.repeat(64)}]}]};
 const proof={sha,version:manifest.version,request_id:id,run_id:101,run_attempt:1,distribution:'unsigned',signed:false,notarized:false,files:manifest.artifacts[0].files};
 const file=join(directory,'release-macos-proof','signature.json');
 await writeFile(file,JSON.stringify(proof));
 await verifyMacProof(manifest,directory);
 for (const invalid of [
  {...proof,distribution:'signed'},
  {...proof,distribution:undefined},
  {...proof,signed:true},
  {...proof,notarized:true},
  {...proof,signed:true,notarized:true},
  {...proof,sha:'f'.repeat(40)},
  {...proof,run_attempt:2},
  {...proof,request_id:'999'},
  {...proof,files:[{...proof.files[0],sha256:'f'.repeat(64)}]},
 ]) {
   await writeFile(file,JSON.stringify(invalid));
   await assert.rejects(verifyMacProof(manifest,directory),/未签名分发证明|清单不匹配/);
 }
 await writeFile(file,JSON.stringify(proof));
 await verifyMacProof(manifest,directory);
});

import { compareVersions } from '../lib/release-cloud-contract.mjs';
test('Docker latest cannot regress when an older build finishes later', () => {
 assert.equal(compareVersions('1.5.4','1.5.3'),1);
 assert.equal(compareVersions('1.10.0','1.9.99'),1);
 assert.equal(compareVersions('1.5.3','1.5.3'),0);
 assert.throws(()=>compareVersions(undefined,'1.5.3'));
});

import { publishDocker } from '../release-cloud-publish.mjs';
test('Docker promotes verified archives across runner image IDs and rejects corruption or conflicting versions', async t => {
 const directory=await mkdtemp(join(tmpdir(),'nowen-cloud-docker-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const previousSummary=process.env.GITHUB_STEP_SUMMARY,previousFetch=global.fetch;
 process.env.GITHUB_STEP_SUMMARY=join(directory,'summary');
 t.after(()=>{global.fetch=previousFetch;if(previousSummary===undefined)delete process.env.GITHUB_STEP_SUMMARY;else process.env.GITHUB_STEP_SUMMARY=previousSummary;});
 const images=['amd64','arm64'].map((arch,i)=>({ref:`cropflre/nowen-note:v1.5.3-${arch}`,id:`sha256:${String(i+1).repeat(64)}`,arch,sha,version:'1.5.3'}));
 const runnerImages=images.map((image,i)=>({...image,id:`sha256:${String(i+3).repeat(64)}`}));
 for(const image of images){const dir=join(directory,`release-docker-${image.arch}`);await mkdir(dir);await writeFile(join(dir,'image.tar'),'verified archive');image.archiveSha256=(await fileDigest(join(dir,'image.tar'))).sha256;await writeFile(join(dir,'image.json'),JSON.stringify(image));}
 const remote=new Map(),local=new Map(),calls=[];let lose=true,badRevision=false;
 global.fetch=async url=>({status:remote.has(String(url).split('/').at(-1))?200:404,ok:true});
 const execute=(command,args)=>{
  calls.push(args);
  if(args[0]==='load'){const image=runnerImages.find(image=>args.at(-1).includes(image.arch));local.set(image.ref,image);return '';}
  if(args[0]==='push'){const image=local.get(args[1]);remote.set(args[1].split(':').at(-1),[image]);if(lose){lose=false;throw Error('push response lost');}return '';}
  if(args[0]==='pull'){const arch=args[2].split('/').at(-1);local.set(args[3],remote.get(args[3].split(':').at(-1)).find(image=>image.arch===arch));return '';}
  if(args[0]==='image'){const ref=args.at(-1),image=local.get(ref);const index=remote.get(ref.split(':').at(-1))?.length>1;return JSON.stringify([{Id:index&&!args.includes('--platform')?`sha256:${'e'.repeat(64)}`:image.id,Architecture:image.arch,Os:'linux',Config:{Labels:{'org.opencontainers.image.version':image.version,'org.opencontainers.image.revision':badRevision?'f'.repeat(40):image.sha}}}]);}
  if(args.includes('inspect'))return JSON.stringify({digest:`sha256:${'e'.repeat(64)}`});
  if(args.includes('create')){const tag=args[args.indexOf('-t')+1].split(':').at(-1);remote.set(tag,runnerImages);return '';}
  throw Error(`unexpected ${command} ${args}`);
 };
 const manifest={version:'1.5.3',commit_sha:sha};
 await assert.rejects(publishDocker(manifest,execute,directory),/push response lost/);
 await publishDocker(manifest,execute,directory);
 assert.equal(calls.filter(args=>args[0]==='push').length,2);
 const writes=calls.filter(args=>args.includes('create')||args[0]==='push').length;
 await publishDocker(manifest,execute,directory);
 assert.equal(calls.filter(args=>args.includes('create')||args[0]==='push').length,writes);
 remote.set('v1.5.3',[{...images[0],id:`sha256:${'f'.repeat(64)}`},images[1]]);
 await assert.rejects(publishDocker(manifest,execute,directory),/禁止覆盖/);
 assert.equal(calls.filter(args=>args.includes('create')||args[0]==='push').length,writes);
 badRevision=true;
 await assert.rejects(publishDocker(manifest,execute,directory),/来源、架构或版本不匹配/);
 badRevision=false;
 await writeFile(join(directory,'release-docker-amd64','image.tar'),'corrupted archive');
 await assert.rejects(publishDocker(manifest,execute,directory),/归档 SHA-256 不匹配/);
 assert.equal(calls.filter(args=>args.includes('create')||args[0]==='push').length,writes);
});

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { assertGzipLayers } from '../release-cloud-ci.mjs';
test('Docker staging accepts gzip layers and rejects the uncompressed layers docker save emits on overlay2', async t => {
 const directory=await mkdtemp(join(tmpdir(),'nowen-docker-layers-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const archive=async(name,layerType,nested=false)=>{
  const root=join(directory,name),blobs=join(root,'blobs','sha256');await mkdir(blobs,{recursive:true});
  const blob=async(mediaType,value)=>{const text=JSON.stringify(value),digest=createHash('sha256').update(text).digest('hex');await writeFile(join(blobs,digest),text);return {mediaType,digest:`sha256:${digest}`,size:text.length};};
  let descriptor=await blob('application/vnd.oci.image.manifest.v1+json',{schemaVersion:2,config:{mediaType:'application/vnd.oci.image.config.v1+json',digest:`sha256:${'c'.repeat(64)}`,size:2},
   layers:[{mediaType:'application/vnd.oci.image.layer.v1.tar+gzip',digest:`sha256:${'1'.repeat(64)}`,size:1},{mediaType:layerType,digest:`sha256:${'2'.repeat(64)}`,size:1}]});
  if(nested)descriptor=await blob('application/vnd.oci.image.index.v1+json',{schemaVersion:2,manifests:[descriptor]});
  await writeFile(join(root,'index.json'),JSON.stringify({schemaVersion:2,manifests:[descriptor]}));
  execFileSync('tar',['-cf',`${root}.tar`,'-C',root,'index.json','blobs']);
  return `${root}.tar`;
 };
 assertGzipLayers(await archive('buildkit','application/vnd.oci.image.layer.v1.tar+gzip'));
 assertGzipLayers(await archive('docker-media-types','application/vnd.docker.image.rootfs.diff.tar.gzip',true));
 const saved=await archive('docker-save','application/vnd.oci.image.layer.v1.tar');
 assert.throws(()=>assertGzipLayers(saved),/未压缩：application\/vnd\.oci\.image\.layer\.v1\.tar$/);
 const nestedSaved=await archive('nested-docker-save','application/vnd.docker.image.rootfs.diff.tar',true);
 assert.throws(()=>assertGzipLayers(nestedSaved),/未压缩/);
 assert.throws(()=>assertGzipLayers(saved,member=>member==='index.json'?'{"manifests":[]}':''),/没有找到镜像层/);
});

test('calling the new shell entry without arguments only displays usage on system Bash', () => {
 const entry=fileURLToPath(new URL('../release.sh',import.meta.url));
 const result=spawnSync('bash',[entry],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/GitHub Actions 发版入口/);
});
