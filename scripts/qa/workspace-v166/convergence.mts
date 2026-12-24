// End-to-end historical client/server upgrade with real SyncEngine/Hono routes.
import path from 'node:path';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
const fixtureDir=process.env.TMPDIR;
if (!fixtureDir || !path.basename(fixtureDir).startsWith('nowen-workspace-legacy-fixture.') ||
    !process.env.DB_PATH || path.dirname(path.resolve(process.env.DB_PATH)) !== path.resolve(fixtureDir) ||
    process.env.NODE_ENV !== 'test') throw Error('Unsafe QA setup');
const root=process.env.CANDIDATE_ROOT!+'/backend';
const req=createRequire(root+'/package.json');const Database=req('better-sqlite3');const {Hono}=req('hono');
const {getDb,closeDb}=await import(root+'/src/db/schema.ts');
const {runMigrations}=await import(root+'/src/db/migrations.ts');
const {ensureNormalizedSearchFts}=await import(root+'/src/lib/searchIndex.ts');
const {installNotebookTreeIntegrityGuards}=await import(root+'/src/runtime/notebook-tree-hardening.ts');
const {default:workspaceRoutes}=await import(root+'/src/routes/workspaces.ts');
const {default:syncV2Routes}=await import(root+'/src/routes/sync-v2.ts');
const {SyncEngine}=await import(root+'/src/sync/engine.ts');
const {SyncRemoteClient}=await import(root+'/src/sync/remote.ts');
const {runChangeFeedSuppressed}=await import(root+'/src/sync/suppression.ts');
const {countPendingMutations}=await import(root+'/src/sync/outbox.ts');
const f=JSON.parse(fs.readFileSync(process.env.FIXTURE_JSON!,'utf8')), {u,w,p,scope,deviceId}=f;
const server=getDb();installNotebookTreeIntegrityGuards(server);
const localFile=path.join(fixtureDir,'convergence-local.db');
assert.equal(path.dirname(path.resolve(localFile)),path.resolve(fixtureDir));
const local=new Database(localFile,{fileMustExist:true});local.pragma('foreign_keys=ON');ensureNormalizedSearchFts(local);runMigrations(local);installNotebookTreeIntegrityGuards(local);
const live=process.argv[2]==='live';
if (live) for (const d of [server,local]) runChangeFeedSuppressed(d,()=>d.prepare("UPDATE notebooks SET isDeleted=0,deletedAt=NULL WHERE id='qa-parent'").run());
const app=new Hono();app.use('*',async(c:any,next:any)=>{c.req.raw.headers.set('X-User-Id',u);await next()});
app.route('/api/workspaces',workspaceRoutes);app.route('/api/sync/v2',syncV2Routes);
// Emulate an exact old cursor: the synthetic dataset has fewer historical events than the user's real database.
// Reserve numbers up to the known cursor; real migration/push writes above it via triggers.
server.prepare("UPDATE sqlite_sequence SET seq=15778 WHERE name='sync_changes_v2'").run();
const r=await app.request('/api/workspaces/'+w,{method:'DELETE'});assert.equal(r.status,200,JSON.stringify(await r.clone().json()));
const client=new SyncRemoteClient({serverUrl:'https://qa.invalid',token:'synthetic'},{fetchImpl:async(url:any,init:any)=>{const x=new URL(url);return app.request(x.pathname+x.search,{method:init?.method,headers:init?.headers,body:init?.body})}});
let engine=new SyncEngine({db:local,profileId:p,deviceId,userId:u,client,intervalMs:0,localChangePollMs:0,scheduler:{setTimeout:()=>0,clearTimeout:()=>{}}});
try {
 for(let i=0;i<22;i++){
  const status=await engine.syncOnce();
  console.log('cycle',i+1,'error',status.lastError,'diagnostic',JSON.stringify(status.lastErrorDiagnostic??null),'personal pending',countPendingMutations(local,p,'personal'),'frozen',countPendingMutations(local,p,scope),'cursor',status.localCursor);
  if(status.lastError)throw Error('Real engine cannot converge: '+status.lastError);
  if(countPendingMutations(local,p,'personal')===0)break;
 }
 assert.equal(countPendingMutations(local,p,'personal'),0,'personal outbox did not drain');
 const same=server.prepare("SELECT COUNT(*) AS n FROM notes WHERE userId=? AND id LIKE 'qa-note-%' AND content=('local '||substr(id,9))").get(u).n;
 assert.equal(same,live?2076:1706,'server must acknowledge all eligible updates without overriding tombstoned parent');
 if (!live) {
  const conflicts=local.prepare("SELECT entityId,localPayload,remotePayload FROM sync_conflicts WHERE profileId=? AND scopeKey='personal' AND entityType='note' AND status='unresolved'").all(p);
  assert.equal(conflicts.length,370,'deleted ancestor safely blocks 370 body writes, not a global sync outage');
  for(const c of conflicts){
   const i=c.entityId.slice('qa-note-'.length);
   assert.equal(JSON.parse(c.localPayload).content,'local '+i);
   assert.equal(JSON.parse(c.remotePayload).content,'base '+i);
  }
  console.log('370 edits under deleted parent retained as explicit two-sided conflicts; server was not implicitly restored.');
 }
 assert.equal(countPendingMutations(local,p,scope),370,'revoked workspace mutations must not silently disappear');
 const conflicts=local.prepare("SELECT count(*) AS n FROM sync_conflicts WHERE profileId=? AND scopeKey=?").get(p,scope).n; assert.equal(conflicts,27);
 console.log('actual SyncEngine drained eligible work, retained frozen source outbox and conflict records; live ancestor='+live);
} finally{engine.stop();local.close();closeDb();}
