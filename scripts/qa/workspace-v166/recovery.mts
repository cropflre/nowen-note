// This acceptance script executes only against copies of the synthetic v1.6.6 fixture.
import path from 'node:path';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
const fixtureDir=process.env.TMPDIR;
if (!fixtureDir || !path.basename(fixtureDir).startsWith('nowen-workspace-legacy-fixture.') ||
    !process.env.DB_PATH || path.dirname(path.resolve(process.env.DB_PATH)) !== path.resolve(fixtureDir) ||
    process.env.NODE_ENV !== 'test') throw new Error('Unsafe recovery fixture configuration');
const root=process.env.CANDIDATE_ROOT!+'/backend';
const req=createRequire(root+'/package.json');const Database=req('better-sqlite3');const {Hono}=req('hono');
const f=JSON.parse(fs.readFileSync(process.env.FIXTURE_JSON!,'utf8'));
const {getDb,closeDb}=await import(root+'/src/db/schema.ts');
const {installNotebookTreeIntegrityGuards}=await import(root+'/src/runtime/notebook-tree-hardening.ts');
const db=getDb();installNotebookTreeIntegrityGuards(db);
const {u,w,p,scope}=f;
const {default:router}=process.argv[2]==='delete' ? await import(root+'/src/routes/workspaces.ts') : await import(root+'/src/routes/sync-local.ts');
const app=new Hono();app.use('*',async(c:any,next:any)=>{c.req.raw.headers.set('X-User-Id',u);await next()});
app.route('/',router);
if(process.argv[2]==='delete') {
 const before=db.prepare("SELECT id,title,content FROM notes WHERE userId=? ORDER BY id").all(u);
 const response=await app.request('/'+w,{method:'DELETE'});
 assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM workspaces WHERE id=?').get(w).n,0);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes WHERE workspaceId=?').get(w).n,0);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes WHERE userId=? AND workspaceId IS NULL').get(u).n,2076);
 assert.deepEqual(db.prepare("SELECT id,title,content FROM notes WHERE userId=? ORDER BY id").all(u),before);
 assert.deepEqual(db.prepare("SELECT parentId,isDeleted,deletedAt FROM notebooks WHERE id='qa-parent'").get(),{parentId:'qa-root',isDeleted:1,deletedAt:'2026-12-22 13:00:00'});
 assert.equal(db.prepare("SELECT parentId FROM notebooks WHERE id='qa-deep'").get().parentId,'qa-parent');
 console.log('actual DELETE route succeeded; original 2076 note IDs/body and 3-level/deleted hierarchy preserved.');
} else {
 const legacy=new Database(process.env.LEGACY_FIXTURE!,{readonly:true,fileMustExist:true});
 const digest=(d:any,sql:string,arg:string)=>createHash('sha256').update(JSON.stringify(d.prepare(sql).all(arg))).digest('hex');
 const originals=[
  ['outbox','SELECT mutationId,scopeKey,entityType,entityId,operation,baseVersion,payload,status FROM sync_outbox WHERE profileId=? AND scopeKey=\'workspace:qa-revoked-workspace\' ORDER BY mutationId',p],
  ['conflicts','SELECT id,scopeKey,entityType,entityId,basePayload,localPayload,remotePayload,status FROM sync_conflicts WHERE profileId=? ORDER BY id',p],
  ['notes','SELECT id,workspaceId,notebookId,title,content,contentText,version FROM notes WHERE workspaceId=? ORDER BY id',w]
 ];
 const before=Object.fromEntries(originals.map(([name,sql,a])=>[name,digest(db,sql,a)]));
 for(const [name,sql,a] of originals)assert.equal(before[name],digest(legacy,sql,a));
 const diagnostics=await app.request('/diagnostics');assert.equal(diagnostics.status,200);const status=await diagnostics.json();
 assert.equal(status.pendingMutations,2076);assert.equal(status.conflictCount,29);
 assert.equal(status.recovery.activePendingMutations,1706);assert.equal(status.recovery.frozenPendingMutations,370);
 assert.equal(status.recovery.activeConflicts,2);assert.equal(status.recovery.frozenConflicts,27);
 const conflicts=await app.request('/conflicts');assert.equal(conflicts.status,200);const listed=await conflicts.json();
 assert.equal(listed.total,29);assert.equal(listed.items.filter((row:any)=>row.scopeDisposition==='access_revoked').length,27);
 console.log('actual diagnostics/conflicts API separates 1706/2 active from 370/27 frozen; aggregate remains 2076/29');
 const request=()=>app.request('/scopes/'+encodeURIComponent(scope)+'/copy-to-personal',{method:'POST'});
 let result=await request();assert.equal(result.status,200,JSON.stringify(await result.clone().json()));let body=await result.json();console.log('Actual recovery route:',JSON.stringify(body));
 let personal=db.prepare('SELECT COUNT(*) AS n FROM notes WHERE userId=? AND workspaceId IS NULL').get(u).n;
 assert.equal(personal,2076,'must copy all 370 notes, including descendants');
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes WHERE workspaceId=?').get(w).n,370);
 const queuedAfter=db.prepare('SELECT COUNT(*) AS n FROM sync_outbox WHERE profileId=?').get(p).n;
 result=await request();assert.equal(result.status,200);console.log('explicit retry:',JSON.stringify(await result.json()));
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes WHERE userId=? AND workspaceId IS NULL').get(u).n,personal,'retry creates duplicates');
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sync_outbox WHERE profileId=?').get(p).n,queuedAfter);
 for(const [name,sql,a] of originals)assert.equal(digest(db,sql,a),before[name],name+' old rows altered');
 console.log('actual recovery route preserves originally revoked outbox, 29 conflict records and original workspace bodies; no duplicates on retry');
 legacy.close();
}
closeDb();
