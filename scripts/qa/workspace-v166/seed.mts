// Only run in a dedicated synthetic temporary directory, with no production data.
import path from 'node:path';
const fixtureDir=process.env.TMPDIR;
if (!fixtureDir || !path.basename(fixtureDir).startsWith('nowen-workspace-legacy-fixture.') ||
    !process.env.DB_PATH || path.dirname(path.resolve(process.env.DB_PATH)) !== path.resolve(fixtureDir) ||
    process.env.NODE_ENV !== 'test') throw new Error('Unsafe QA setup: use an isolated nowen-workspace-legacy-fixture.* temporary directory');
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
const root=process.env.LEGACY_ROOT!+'/backend';
const require=createRequire(root+'/package.json');const Database=require('better-sqlite3');
const {getDb,getDbPath,closeDb}=await import(root+'/src/db/schema.ts');
const {getCurrentSchemaVersion}=await import(root+'/src/db/migrations.ts');
const {ensureNormalizedSearchFts}=await import(root+'/src/lib/searchIndex.ts');
const {installNotebookTreeIntegrityGuards}=await import(root+'/src/runtime/notebook-tree-hardening.ts');
const {transferWorkspaceNotesToOwner}=await import(root+'/src/services/workspace-deletion.ts');
const {copyWorkspaceScopeToPersonal,refreshWorkspaceScopeStates,markWorkspaceScopeActive}=await import(root+'/src/sync/workspaceScopes.ts');
const {createProfile,switchActiveProfile}=await import(root+'/src/sync/profile.ts');
const {ensureDevice}=await import(root+'/src/sync/device.ts');
const {enqueueMutation,countPendingMutations}=await import(root+'/src/sync/outbox.ts');
const {recordConflict,countUnresolvedConflicts}=await import(root+'/src/sync/conflict.ts');
const {listAuthorizedScopes}=await import(root+'/src/sync/scope.ts');
const u='qa-history-owner', w='qa-revoked-workspace', scope='workspace:'+w;
const d=getDb();installNotebookTreeIntegrityGuards(d);
d.prepare("INSERT INTO users(id,username,passwordHash) VALUES(?,?,'qa')").run(u,u);
d.prepare("INSERT INTO workspaces(id,name,ownerId) VALUES(?,?,?)").run(w,'synthetic old workspace',u);
d.prepare("INSERT INTO workspace_members(workspaceId,userId,role) VALUES(?,?,'owner')").run(w,u);
const insertNotebook=d.prepare("INSERT INTO notebooks(id,userId,workspaceId,parentId,name,createdAt) VALUES(?,?,?,?,?,?)");
insertNotebook.run('qa-personal',u,null,null,'personal','2026-01-01');
insertNotebook.run('qa-root',u,w,null,'root','2026-01-01');
insertNotebook.run('qa-parent',u,w,'qa-root','child','2026-01-03');
insertNotebook.run('qa-deep',u,w,'qa-parent','deep','2026-01-02');
const ins=d.prepare("INSERT INTO notes(id,userId,workspaceId,notebookId,title,content,contentText,contentFormat,version) VALUES(?,?,?,?,?,?,?,?,1)");
d.transaction(()=>{
 for(let i=0;i<2076;i++){
 const workspace=i<370?w:null;const id='qa-note-'+i;ins.run(id,u,workspace,workspace?'qa-deep':'qa-personal',id,'base '+i,'base '+i,'markdown');
 }
 d.prepare("UPDATE notebooks SET isDeleted=1,deletedAt='2026-12-22 13:00:00' WHERE id='qa-parent'").run();
})();
console.log('legacy schema',getCurrentSchemaVersion(d));
d.pragma('wal_checkpoint(TRUNCATE)');
const qa=process.env.TMPDIR!;
fs.copyFileSync(getDbPath(),qa+'/legacy-local.db');
const c=new Database(qa+'/legacy-local.db');c.pragma('foreign_keys=ON');ensureNormalizedSearchFts(c);installNotebookTreeIntegrityGuards(c);
const p=createProfile(c,{name:'QA old sync',serverUrl:'https://qa.invalid',localUserId:u,remoteUserId:u});
const device=ensureDevice(c,{profileId:p.id,deviceName:'QA Win',platform:'win32'});
switchActiveProfile(c,p.id);c.prepare("UPDATE sync_profiles SET bootstrapStatus='ready' WHERE id=?").run(p.id);
const descriptors=listAuthorizedScopes(d,u);refreshWorkspaceScopeStates(c,p.id,descriptors,u);
for(const desc of descriptors)markWorkspaceScopeActive(c,p.id,desc.scopeKey,desc.accessFingerprint);
c.prepare("UPDATE sync_state SET lastSequence=15778,lastSyncAt='2026-12-22 14:02:04',lastError='SERVER_ERROR' WHERE profileId=? AND scopeKey='personal'").run(p.id);
// Real legacy data/queue tables. Update bodies with capture suppressed, then enqueue one exact mutation for each.
const {runChangeFeedSuppressed}=await import(root+'/src/sync/suppression.ts');
runChangeFeedSuppressed(c,()=>c.transaction(()=>{for(let i=0;i<2076;i++){const id='qa-note-'+i;c.prepare('UPDATE notes SET content=?,contentText=? WHERE id=?').run('local '+i,'local '+i,id);}})());
c.transaction(()=>{
 for(let i=0;i<2076;i++){
 const id='qa-note-'+i;const row=c.prepare('SELECT * FROM notes WHERE id=?').get(id);
 enqueueMutation(c,{profileId:p.id,deviceId:device.id,scopeKey:i<370?scope:'personal',entityType:'note',entityId:id,operation:'upsert',baseVersion:1,payload:row});
 }
 for(const i of [...Array.from({length:27},(_,i)=>i),370,371]) {
  const node=c.prepare('SELECT * FROM knowledge_tree_nodes WHERE id=?').get('note:qa-note-'+i);
  if(!node) throw new Error('missing knowledge tree node '+i);
  recordConflict(c,{profileId:p.id,scopeKey:i<370?scope:'personal',entityType:'knowledge_tree_node',entityId:node.id,localVersion:1,remoteVersion:1,localPayload:node,remotePayload:{...node,sortOrder:node.sortOrder+1}});
 }
})();
refreshWorkspaceScopeStates(c,p.id,descriptors.filter(x=>x.scopeKey!==scope),u);
assert.equal(countPendingMutations(c,p.id),2076);assert.equal(countUnresolvedConflicts(c,p.id),29);
assert.equal(countPendingMutations(c,p.id,scope),370);assert.equal(countUnresolvedConflicts(c,p.id,scope),27);
console.log('legacy totals',countPendingMutations(c,p.id),countUnresolvedConflicts(c,p.id),'revoked',countPendingMutations(c,p.id,scope),countUnresolvedConflicts(c,p.id,scope));
try { d.transaction(()=>{transferWorkspaceNotesToOwner(d,w,u);d.prepare('DELETE FROM workspaces WHERE id=?').run(w)})(); throw Error('unexpected deletion success'); }
catch(e:any){assert.match(e.message,/NOTEBOOK_PARENT_NOT_FOUND/);console.log('legacy workspace DELETE fails',e.message);}
try { copyWorkspaceScopeToPersonal(c,w,u);throw Error('unexpected copy success'); }catch(e:any){assert.match(e.message,/NOTEBOOK_PARENT_NOT_FOUND/);console.log('legacy copy-to-personal fails',e.message);}
assert.equal(countPendingMutations(c,p.id),2076);assert.equal(countUnresolvedConflicts(c,p.id),29);
c.pragma('wal_checkpoint(TRUNCATE)');c.close();d.pragma('wal_checkpoint(TRUNCATE)');closeDb();
fs.writeFileSync(qa+'/fixture.json',JSON.stringify({u,w,p:p.id,deviceId:device.id,scope,schemaVersion:164,rawPending:2076,rawConflicts:29},null,2)); console.log('FIXTURE READY',qa);
