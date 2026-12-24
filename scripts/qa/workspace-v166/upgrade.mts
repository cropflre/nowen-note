// Only run in a dedicated synthetic temporary directory, with no production data.
import path from 'node:path';
const fixtureDir=process.env.TMPDIR;
if (!fixtureDir || !path.basename(fixtureDir).startsWith('nowen-workspace-legacy-fixture.') ||
    !process.env.DB_PATH || path.dirname(path.resolve(process.env.DB_PATH)) !== path.resolve(fixtureDir) ||
    process.env.NODE_ENV !== 'test') throw new Error('Unsafe QA setup: use an isolated nowen-workspace-legacy-fixture.* temporary directory');
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
const root=process.env.CANDIDATE_ROOT!+'/backend';
const req=createRequire(root+'/package.json');const Database=req('better-sqlite3');
const legacy=new Database(process.env.LEGACY_FIXTURE!,{readonly:true,fileMustExist:true});
const fixture=JSON.parse(fs.readFileSync(process.env.FIXTURE_JSON!,'utf8'));
const {getDb,closeDb}=await import(root+'/src/db/schema.ts');
const {getCurrentSchemaVersion}=await import(root+'/src/db/migrations.ts');
const {countPendingMutations}=await import(root+'/src/sync/outbox.ts');
const {countUnresolvedConflicts}=await import(root+'/src/sync/conflict.ts');
const {installNotebookTreeIntegrityGuards}=await import(root+'/src/runtime/notebook-tree-hardening.ts');
const db=getDb(); installNotebookTreeIntegrityGuards(db);
const digest=(db:any,sql:string,arg:string)=>createHash('sha256').update(JSON.stringify(db.prepare(sql).all(arg))).digest('hex');
const {p,scope,u}=fixture;
const checks=[
 ["outbox","SELECT mutationId,scopeKey,entityType,entityId,operation,baseVersion,payload,status FROM sync_outbox WHERE profileId=? ORDER BY mutationId",p],
 ["conflicts","SELECT id,scopeKey,entityType,entityId,basePayload,localPayload,remotePayload,status FROM sync_conflicts WHERE profileId=? ORDER BY id",p],
 ["notes","SELECT id,workspaceId,notebookId,title,content,contentText,version FROM notes WHERE userId=? ORDER BY id",u]
];
for(const [label,sql,arg] of checks){assert.equal(digest(db,sql,arg),digest(legacy,sql,arg),label+' hash differs');console.log(label+' digest unchanged');}
assert.equal(countPendingMutations(db,p),2076);assert.equal(countUnresolvedConflicts(db,p),29);assert.equal(countPendingMutations(db,p,scope),370);assert.equal(countUnresolvedConflicts(db,p,scope),27);
console.log('UPGRADE',getCurrentSchemaVersion(legacy),'->',getCurrentSchemaVersion(db),'pending/conflicts preserved: 2076/29 revoked 370/27');
legacy.close();closeDb();
