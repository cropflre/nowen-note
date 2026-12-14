import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { Hono } from "hono";

const temp=fs.mkdtempSync(path.join(os.tmpdir(),"nowen-asset-desktop-"));
process.env.DB_PATH=path.join(temp,"server.db");process.env.ELECTRON_USER_DATA=temp;
process.env.NOWEN_LOCAL_FIRST_SYNC_V2="1";
const USER="asset-desktop-owner";
const locals:Database.Database[]=[];

test.after(async()=>{
  for(const db of locals) db.close();
  (await import("../src/db/schema")).closeDb();fs.rmSync(temp,{recursive:true,force:true});
});

test("desktop directory CRUD captures durable organization mutations and converges through real Sync V2 routes",async()=>{
  const {getDb}=await import("../src/db/schema");
  const {createProfile,switchActiveProfile}=await import("../src/sync/profile");
  const {ensureDevice}=await import("../src/sync/device");
  const {SyncEngine}=await import("../src/sync/engine");
  const {SyncRemoteClient}=await import("../src/sync/remote");
  const {default:routes}=await import("../src/routes/sync-v2");
  const server=getDb();server.prepare("INSERT INTO users(id,username,passwordHash) VALUES (?,?,'x')").run(USER,USER);
  server.prepare("INSERT INTO attachment_folders(id,userId,name) VALUES ('server-folder',?,'Server folder')").run(USER);
  await server.backup(path.join(temp,"desktop.db"));
  const local=new Database(path.join(temp,"desktop.db"));locals.push(local);local.pragma("foreign_keys=ON");
  const profile=createProfile(local,{name:"Asset desktop",serverUrl:"http://asset-sync.test"});switchActiveProfile(local,profile.id);
  local.prepare("UPDATE sync_profiles SET remoteUserId=?,bootstrapStatus='ready' WHERE id=?").run(USER,profile.id);
  const device=ensureDevice(local,{profileId:profile.id});
  const app=new Hono();app.use('*',async(c,next)=>{c.req.raw.headers.set("X-User-Id",USER);await next();});app.route('/api/sync/v2',routes);
  let offline=false,loseAssetAck=true;
  local.prepare("INSERT INTO attachment_folders(id,userId,name) VALUES ('desktop-before-binding',?,'Existing local asset folder')").run(USER);
  const remote=new SyncRemoteClient({serverUrl:"http://asset-sync.test",token:"fixture"},{fetchImpl:async(url,init)=>{
    if(offline) throw new Error("offline fixture");
    const response=await app.request(url,init);
    if(loseAssetAck && url.includes("/ack?") && url.includes("attachment_organization")) {loseAssetAck=false;throw new Error("initial asset ACK lost");}
    return response;
  }});
  const engine=new SyncEngine({db:local,profileId:profile.id,deviceId:device.id,userId:USER,client:remote,intervalMs:0,scheduler:{setTimeout:()=>0,clearTimeout:()=>{}}});
  try{
    let status=await engine.syncOnce();assert.equal(status.state,"offline");
    assert.equal((local.prepare("SELECT ready FROM asset_sync_bindings WHERE profileId=?").get(profile.id) as {ready:number}).ready,0);
    const bindingIntents=local.prepare("SELECT mutationId FROM sync_outbox WHERE entityType='attachment_organization'").all();assert.equal(bindingIntents.length,1);
    status=await engine.syncOnce();assert.equal(status.lastError,null,JSON.stringify(status));
    assert.equal((server.prepare("SELECT COUNT(*) AS count FROM sync_v2_applied_mutations WHERE entityType='attachment_organization' AND entityId='folder:desktop-before-binding'").get() as {count:number}).count,1);
    assert.equal((local.prepare("SELECT ready FROM asset_sync_bindings WHERE profileId=?").get(profile.id) as {ready:number}).ready,1);
    local.prepare("INSERT INTO attachment_folders(id,userId,name,parentId) VALUES ('desktop-child',?,'Local child','server-folder')").run(USER);
    local.prepare("UPDATE attachment_folders SET name='Renamed before sync' WHERE id='desktop-child'").run();
    const queued=local.prepare("SELECT mutationId,payload,baseVersion FROM sync_outbox WHERE entityType='attachment_organization' ORDER BY rowid").all();assert.equal(queued.length,2);
    offline=true;status=await engine.syncOnce();assert.equal(status.state,"offline");
    assert.deepEqual(local.prepare("SELECT mutationId,payload,baseVersion FROM sync_outbox WHERE entityType='attachment_organization' ORDER BY rowid").all(),queued);
    offline=false;status=await engine.syncOnce();assert.equal(status.lastError,null,JSON.stringify(status));
    assert.equal((server.prepare("SELECT name FROM attachment_folders WHERE id='desktop-child'").get() as {name:string}).name,"Renamed before sync");
    assert.equal((local.prepare("SELECT COUNT(*) AS count FROM sync_outbox WHERE entityType='attachment_organization'").get() as {count:number}).count,0);
    server.prepare("UPDATE attachment_folders SET parentId=NULL,name='Moved on Web' WHERE id='desktop-child'").run();
    status=await engine.syncOnce();assert.equal(status.lastError,null);
    assert.deepEqual(local.prepare("SELECT name,parentId FROM attachment_folders WHERE id='desktop-child'").get(),{name:"Moved on Web",parentId:null});
    local.prepare("DELETE FROM attachment_folders WHERE id='desktop-child'").run();status=await engine.syncOnce();assert.equal(status.lastError,null);
    assert.equal(server.prepare("SELECT 1 FROM attachment_folders WHERE id='desktop-child'").get(),undefined);
    assert.equal((server.prepare("SELECT json_extract(payload,'$.deleted') AS deleted FROM asset_sync_metadata WHERE id='folder:desktop-child'").get() as {deleted:number}).deleted,1);
  }finally{engine.stop();}
});

test("asset migration preserves queue order, failed retry state, conflict history and the feed high-water mark",async()=>{
  const {getDb}=await import("../src/db/schema");const {assetSyncMigration}=await import("../src/db/assetSyncMigration");
  const server=getDb();await server.backup(path.join(temp,"migration.db"));
  const db=new Database(path.join(temp,"migration.db"));locals.push(db);db.pragma("foreign_keys=ON");
  const {createProfile,switchActiveProfile}=await import("../src/sync/profile");
  const {ensureDevice}=await import("../src/sync/device");
  const profile=createProfile(db,{name:"Migration",serverUrl:"http://migration.test"});switchActiveProfile(db,profile.id);const device=ensureDevice(db,{profileId:profile.id});
  db.prepare(`INSERT INTO sync_outbox(id,mutationId,profileId,deviceId,entityType,entityId,operation,status,retryCount,lastError)
    VALUES ('old-1','old-mutation-1',?,?,'note','retained','upsert','failed',7,'NETWORK_UNAVAILABLE')`).run(profile.id,device.id);
  db.prepare(`INSERT INTO sync_conflicts(id,profileId,entityType,entityId,localPayload,remotePayload,status,resolvedAt)
    VALUES ('old-conflict',?,'note','retained','{"content":"left"}','{"content":"right"}','resolved','resolved-time')`).run(profile.id);
  db.prepare("DELETE FROM sync_changes_v2 WHERE entityType='attachment_organization'").run();
  // Exercise v128's actual CHECK constraints again rather than only fresh v129 tables.
  const triggers=db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger'").all() as {name:string;sql:string}[];
  for(const t of triggers) db.exec(`DROP TRIGGER "${t.name}"`);
  for(const table of ['sync_outbox','sync_conflicts','sync_changes_v2']) {
    const sql=(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(table) as {sql:string}).sql;
    const indexes=db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL").all(table) as {sql:string}[];
    db.exec(sql.replace(/CREATE TABLE\s+(?:"[^"]+"|\w+)/i,`CREATE TABLE ${table}_old`).replace(", 'attachment_organization'",''));
    db.exec(`INSERT INTO ${table}_old SELECT * FROM ${table} ORDER BY rowid; DROP TABLE ${table}; ALTER TABLE ${table}_old RENAME TO ${table}`);
    for(const index of indexes) db.exec(index.sql);
  }
  for(const t of triggers) if(!t.name.startsWith('asset_sync_')) db.exec(t.sql);
  db.prepare("UPDATE sqlite_sequence SET seq=999999 WHERE name='sync_changes_v2'").run();
  const beforeQueue=db.prepare("SELECT * FROM sync_outbox ORDER BY rowid").all(),beforeConflicts=db.prepare("SELECT * FROM sync_conflicts ORDER BY rowid").all();
  db.transaction(()=>assetSyncMigration.up(db))();db.transaction(()=>assetSyncMigration.up(db))();
  assert.deepEqual(db.prepare("SELECT * FROM sync_outbox ORDER BY rowid").all(),beforeQueue);
  assert.deepEqual(db.prepare("SELECT * FROM sync_conflicts ORDER BY rowid").all(),beforeConflicts);
  assert.deepEqual(db.pragma("foreign_key_check"),[]);
  db.prepare("INSERT INTO attachment_folders(id,userId,name) VALUES ('after-migration',?,'After migration')").run(USER);
  assert.ok((db.prepare("SELECT MAX(sequence) AS sequence FROM sync_changes_v2").get() as {sequence:number}).sequence>999999);
});

test("directory routes reject signed-in writes until their exact profile has completed organization binding",async()=>{
  const {getDb}=await import("../src/db/schema");const db=getDb();
  const {createProfile}=await import("../src/sync/profile");const {ensureDevice}=await import("../src/sync/device");
  const {default:folders}=await import("../src/routes/attachment-folders");
  const profile=createProfile(db,{name:"Old remote",serverUrl:"http://old-remote.test"});
  db.prepare("UPDATE sync_profiles SET enabled=1,remoteUserId=?,bootstrapStatus='ready' WHERE id=?").run(USER,profile.id);ensureDevice(db,{profileId:profile.id});
  const app=new Hono();app.use('*',async(c,next)=>{c.req.raw.headers.set("X-User-Id",USER);await next();});app.route('/folders',folders);
  try{
    assert.equal(((await (await app.request('/folders')).json()) as {supported:boolean}).supported,false);
    const denied=await app.request('/folders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Unbound write'})});
    assert.equal(denied.status,409);assert.equal((await denied.json() as {code:string}).code,'ATTACHMENT_FOLDER_SYNC_NOT_READY');
    assert.equal(db.prepare("SELECT 1 FROM attachment_folders WHERE name='Unbound write'").get(),undefined);
    db.prepare("INSERT INTO asset_sync_bindings(profileId,userId,ready) VALUES (?,?,1)").run(profile.id,USER);
    const created=await app.request('/folders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Bound write'})});assert.equal(created.status,201);
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM sync_outbox WHERE profileId=? AND entityType='attachment_organization'").get(profile.id) as {count:number}).count,1);
  }finally{db.prepare("UPDATE sync_profiles SET enabled=0 WHERE id=?").run(profile.id);}
});

test("incoming trash visibility cannot reopen a previously public link after restoration",async()=>{
  const {getDb}=await import("../src/db/schema");await getDb().backup(path.join(temp,'policy.db'));
  const db=new Database(path.join(temp,'policy.db'));locals.push(db);db.pragma('foreign_keys=ON');
  (await import("../src/lib/searchIndex")).ensureNormalizedSearchFts(db);
  const {setAttachmentExternalAccessEnabled}=await import('../src/services/attachment-link-policy');
  const {applyAssetMetadataLocal,readAssetMetadata}=await import('../src/sync/assetOrganization');
  db.prepare("INSERT INTO notebooks(id,userId,name) VALUES ('policy-book',?,'Policy')").run(USER);
  db.prepare("INSERT INTO notes(id,userId,notebookId,title,content) VALUES ('policy-note',?,'policy-book','Policy','{}')").run(USER);
  db.prepare("INSERT INTO attachments(id,noteId,userId,filename,mimeType,size,path,hash) VALUES ('policy-file','policy-note',?,'kept.txt','text/plain',5,'kept-path','kept-hash')").run(USER);
  setAttachmentExternalAccessEnabled('policy-file',true,db);
  const payload=readAssetMetadata(db,'file:policy-file',USER)!;
  applyAssetMetadataLocal(db,[{...payload,version:2,trashedAt:'server-trash'}],USER);
  applyAssetMetadataLocal(db,[{...payload,version:3,trashedAt:null}],USER);
  assert.deepEqual(db.prepare("SELECT path,hash,trashedAt FROM attachments WHERE id='policy-file'").get(),{path:'kept-path',hash:'kept-hash',trashedAt:null});
  assert.equal((db.prepare("SELECT externalAccessEnabled FROM attachment_link_policies WHERE attachmentId='policy-file'").get() as {externalAccessEnabled:number}).externalAccessEnabled,0);
});

test("DCC-004: keep-remote resolves desktop attachment_organization push conflict across distinct local and remote userIds while rejecting foreign users",async()=>{
  const {getDb}=await import("../src/db/schema");await getDb().backup(path.join(temp,"resolve-cross-user.db"));
  const db=new Database(path.join(temp,"resolve-cross-user.db"));locals.push(db);db.pragma("foreign_keys=ON");
  const {createProfile,switchActiveProfile}=await import("../src/sync/profile");
  const {ensureDevice}=await import("../src/sync/device");
  const {recordConflict}=await import("../src/sync/conflict");
  const {applyConflictResolution}=await import("../src/sync/resolve");
  const localUser="desktop-local-user";
  const remoteUser="nas-remote-user";
  db.prepare("INSERT OR IGNORE INTO users(id,username,passwordHash) VALUES (?,?,'x')").run(localUser,localUser);
  const profile=createProfile(db,{name:"Cross user NAS",serverUrl:"http://cross-user.test"});
  switchActiveProfile(db,profile.id);
  db.prepare("UPDATE sync_profiles SET remoteUserId=?,bootstrapStatus='ready' WHERE id=?").run(remoteUser,profile.id);
  const device=ensureDevice(db,{profileId:profile.id});

  const conflictId=recordConflict(db,{
    profileId:profile.id,scopeKey:"personal",entityType:"attachment_organization",entityId:"folder:nas-folder-1",
    localPayload:{id:"folder:nas-folder-1",kind:"folder",resourceId:"nas-folder-1",userId:localUser,name:"Local Name",parentId:null,deleted:0,version:1},
    remotePayload:{id:"folder:nas-folder-1",kind:"folder",resourceId:"nas-folder-1",userId:remoteUser,name:"Remote Name",parentId:null,deleted:0,version:2},
    localVersion:1,remoteVersion:2,
  });
  applyConflictResolution(db,{conflictId,resolution:"keep-remote",deviceId:device.id,userId:localUser});
  assert.deepEqual(
    db.prepare("SELECT name,userId FROM attachment_folders WHERE id='nas-folder-1'").get(),
    {name:"Remote Name",userId:localUser},
  );

  const foreignConflictId=recordConflict(db,{
    profileId:profile.id,scopeKey:"personal",entityType:"attachment_organization",entityId:"folder:foreign-folder",
    localPayload:{id:"folder:foreign-folder",kind:"folder",resourceId:"foreign-folder",userId:localUser,name:"Local",parentId:null,deleted:0,version:1},
    remotePayload:{id:"folder:foreign-folder",kind:"folder",resourceId:"foreign-folder",userId:"someone-else",name:"Foreign",parentId:null,deleted:0,version:2},
    localVersion:1,remoteVersion:2,
  });
  assert.throws(
    ()=>applyConflictResolution(db,{conflictId:foreignConflictId,resolution:"keep-remote",deviceId:device.id,userId:localUser}),
    (error:unknown)=>(error as {code?:string})?.code==="SCOPE_FORBIDDEN",
  );
});

/** 一台与真实 /api/sync/v2 路由收敛的电脑；笔记先建在服务端，再整库复制给它。 */
async function desktopWithNote(name:string){
  const {getDb}=await import("../src/db/schema");
  const {createProfile,switchActiveProfile}=await import("../src/sync/profile");
  const {ensureDevice}=await import("../src/sync/device");
  const {SyncEngine}=await import("../src/sync/engine");
  const {SyncRemoteClient}=await import("../src/sync/remote");
  const {default:routes}=await import("../src/routes/sync-v2");
  const server=getDb();
  server.prepare("INSERT OR IGNORE INTO users(id,username,passwordHash) VALUES (?,?,'x')").run(USER,USER);
  server.prepare("INSERT INTO notebooks(id,userId,name) VALUES (?,?,'附件')").run(`${name}-book`,USER);
  server.prepare("INSERT INTO notes(id,userId,notebookId,title,content) VALUES (?,?,?,'附件','{}')").run(`${name}-note`,USER,`${name}-book`);
  await server.backup(path.join(temp,`${name}.db`));
  const local=new Database(path.join(temp,`${name}.db`));locals.push(local);local.pragma("foreign_keys=ON");
  (await import("../src/lib/searchIndex")).ensureNormalizedSearchFts(local);
  local.exec("DELETE FROM sync_outbox; DELETE FROM sync_profile_devices; DELETE FROM sync_profiles");
  const profile=createProfile(local,{name,serverUrl:`http://${name}.test`});switchActiveProfile(local,profile.id);
  local.prepare("UPDATE sync_profiles SET remoteUserId=?,bootstrapStatus='ready' WHERE id=?").run(USER,profile.id);
  const device=ensureDevice(local,{profileId:profile.id});
  const app=new Hono();app.use('*',async(c,next)=>{c.req.raw.headers.set("X-User-Id",USER);await next();});app.route('/api/sync/v2',routes);
  const remote=new SyncRemoteClient({serverUrl:`http://${name}.test`,token:"fixture"},{fetchImpl:async(url,init)=>app.request(url,init)});
  const engine=new SyncEngine({db:local,profileId:profile.id,deviceId:device.id,userId:USER,client:remote,intervalMs:0,scheduler:{setTimeout:()=>0,clearTimeout:()=>{}}});
  const upload=(id:string,folderId:string|null=null)=>local.prepare(`INSERT INTO attachments(id,noteId,userId,filename,mimeType,size,path,hash,folderId)
    VALUES (?,?,?,'a.txt','text/plain',5,?,'hash',?)`).run(id,`${name}-note`,USER,`pending-sync:${id}`,folderId);
  const sync=async()=>{for(let i=0;i<2;i+=1){const status=await engine.syncOnce();assert.equal(status.lastError,null,JSON.stringify(status));}};
  const conflicts=()=>local.prepare("SELECT entityId FROM sync_conflicts WHERE entityType='attachment_organization' AND status='unresolved' ORDER BY entityId").all()
    .map((row)=>(row as {entityId:string}).entityId);
  const folderOf=(db:Database.Database,id:string)=>(db.prepare("SELECT folderId FROM attachments WHERE id=?").get(id) as {folderId:string|null}|undefined)?.folderId;
  const version=(db:Database.Database,id:string)=>(db.prepare("SELECT version FROM asset_sync_metadata WHERE id=?").get(`file:${id}`) as {version:number}).version;
  await sync();
  return {server,local,engine,upload,sync,conflicts,folderOf,version,profileId:profile.id};
}

test("DCC-004: uploading a file, into the root or a folder, is not reported as an organization conflict",async()=>{
  const d=await desktopWithNote("upload");
  try{
    d.local.prepare("INSERT INTO attachment_folders(id,userId,name) VALUES ('upload-folder',?,'资料')").run(USER);
    await d.sync();
    d.upload("upload-root");d.upload("upload-foldered","upload-folder");
    await d.sync();
    assert.deepEqual(d.conflicts(),[]);
    assert.equal(d.folderOf(d.server,"upload-foldered"),"upload-folder","上传时选的文件夹要到达服务端");
    assert.equal(d.folderOf(d.server,"upload-root"),null);
    for(const id of ["upload-root","upload-foldered"]) assert.equal(d.version(d.local,id),d.version(d.server,id));
    d.local.prepare("UPDATE attachments SET folderId='upload-folder' WHERE id='upload-root'").run();
    await d.sync();
    assert.deepEqual(d.conflicts(),[],"版本号已对齐，之后的移动照常同步");
    assert.equal(d.folderOf(d.server,"upload-root"),"upload-folder");
  }finally{d.engine.stop();}
});

test("DCC-004: organization conflicts recorded by an older version close only when both sides already agree",async()=>{
  const d=await desktopWithNote("leftover");
  const {recordConflict}=await import("../src/sync/conflict");
  const {readAssetMetadata}=await import("../src/sync/assetOrganization");
  try{
    d.upload("leftover-same");d.upload("leftover-differs");
    await d.sync();
    for(const [id,remoteFolder] of [["leftover-same",null],["leftover-differs","elsewhere"]] as const){
      const local=readAssetMetadata(d.local,`file:${id}`,USER)!;
      recordConflict(d.local,{profileId:d.profileId,scopeKey:"personal",entityType:"attachment_organization",entityId:`file:${id}`,
        localVersion:0,localPayload:local,remoteVersion:1,remotePayload:{...local,folderId:remoteFolder,version:1}});
    }
    await d.sync();
    assert.deepEqual(d.conflicts(),["file:leftover-differs"]);
    // 收起后，别处对这个文件的移动能正常下来。
    d.server.prepare("INSERT INTO attachment_folders(id,userId,name) VALUES ('leftover-folder',?,'网页建的')").run(USER);
    d.server.prepare("UPDATE attachments SET folderId='leftover-folder' WHERE id='leftover-same'").run();
    await d.sync();
    assert.equal(d.folderOf(d.local,"leftover-same"),"leftover-folder");
  }finally{d.engine.stop();}
});

test("DCC-004: closing agreed conflicts does not release queued changes of a file that was already deleted",async()=>{
  const d=await desktopWithNote("purged");
  const {recordConflict}=await import("../src/sync/conflict");
  const {readAssetMetadata}=await import("../src/sync/assetOrganization");
  const queued=(id:string)=>d.local.prepare("SELECT status FROM sync_outbox WHERE entityType='attachment_organization' AND entityId=?").all(`file:${id}`);
  try{
    d.upload("purged-plain");d.upload("purged-held");
    await d.sync();
    // 没有排队变更：两边都已删除，记录直接收起。
    d.local.prepare("DELETE FROM attachments WHERE id='purged-plain'").run();
    await d.sync();
    assert.deepEqual(d.conflicts(),[]);
    // 旧版本移入回收站时留下的冲突会把这个文件之后的变更压在队列里，放开它们服务端找不到文件，只会反复失败。
    const before=readAssetMetadata(d.local,"file:purged-held",USER)!;
    recordConflict(d.local,{profileId:d.profileId,scopeKey:"personal",entityType:"attachment_organization",entityId:"file:purged-held",
      localVersion:1,localPayload:{...before,trashedAt:"2026-01-01 00:00:00"},remoteVersion:1,remotePayload:before});
    d.local.prepare("DELETE FROM attachments WHERE id='purged-held'").run();
    await d.sync();await d.sync();
    assert.deepEqual(d.conflicts(),["file:purged-held"]);
    assert.deepEqual(queued("purged-held"),[{status:"pending"}]);
  }finally{d.engine.stop();}
});

test("DCC-004: a first placement still conflicts once the server copy has been organized",async()=>{
  const {getDb}=await import("../src/db/schema");
  const {applyAssetOrganization,readAssetMetadata}=await import("../src/sync/assetOrganization");
  const server=getDb();
  server.prepare("INSERT OR IGNORE INTO users(id,username,passwordHash) VALUES (?,?,'x')").run(USER,USER);
  server.prepare("INSERT INTO notebooks(id,userId,name) VALUES ('moved-book',?,'附件')").run(USER);
  server.prepare("INSERT INTO notes(id,userId,notebookId,title,content) VALUES ('moved-note',?,'moved-book','附件','{}')").run(USER);
  server.prepare("INSERT INTO attachment_folders(id,userId,name) VALUES ('web-folder',?,'网页'),('device-folder',?,'电脑')").run(USER,USER);
  server.prepare("INSERT INTO attachments(id,noteId,userId,filename,mimeType,size,path) VALUES ('moved-file','moved-note',?,'a.txt','text/plain',5,'p')").run(USER);
  server.prepare("UPDATE attachments SET folderId='web-folder' WHERE id='moved-file'").run();
  const local=readAssetMetadata(server,"file:moved-file",USER)!;
  assert.throws(()=>applyAssetOrganization(server,{userId:USER,workspaceId:null,entityType:"attachment_organization",entityId:"file:moved-file",
    operation:"upsert",baseVersion:0,payload:{...local,folderId:"device-folder",version:1}} as never),(error:{code?:string})=>error.code==="VERSION_CONFLICT");
  assert.equal((server.prepare("SELECT folderId FROM attachments WHERE id='moved-file'").get() as {folderId:string}).folderId,"web-folder");
});

/** 与电脑端移入回收站、恢复相同的写入（services/attachment-trash 与回收站路由）。 */
const trashOn=(db:Database.Database,id:string)=>db.prepare(`UPDATE attachments SET trashedAt=datetime('now'),trashedBy=?,originalFolderId=folderId,folderId=NULL
  WHERE id=?`).run(USER,id);
const restoreOn=(db:Database.Database,id:string,folderId:string|null)=>db.prepare("UPDATE attachments SET folderId=?,trashedAt=NULL,trashedBy=NULL,originalFolderId=NULL WHERE id=?").run(folderId,id);
const trashRow=(db:Database.Database,id:string)=>db.prepare("SELECT trashedAt IS NOT NULL AS trashed,folderId,originalFolderId FROM attachments WHERE id=?").get(id) as
  {trashed:number;folderId:string|null;originalFolderId:string|null}|undefined;
/** 电脑端回收站路由的彻底删除。 */
const purgeOn=async(db:Database.Database,id:string)=>{
  const {purgeTrashedRows}=await import("../src/services/attachment-trash");
  db.transaction(()=>purgeTrashedRows(db,[{id}]))();
};
const assertSettled=(d:{local:Database.Database;conflicts:()=>string[]})=>{
  assert.deepEqual(d.local.prepare("SELECT entityType,status,lastError FROM sync_outbox").all(),[],"不能有反复失败的请求留在队列");
  assert.deepEqual(d.conflicts(),[]);
};

test("DCC-007: moving a file to the recycle bin and restoring it on a desktop reaches the server",async()=>{
  const d=await desktopWithNote("trash");
  const {setAttachmentExternalAccessEnabled,isAttachmentExternalAccessEnabled}=await import("../src/services/attachment-link-policy");
  try{
    d.local.prepare("INSERT INTO attachment_folders(id,userId,name) VALUES ('trash-folder',?,'照片')").run(USER);
    await d.sync();
    d.upload("trash-file","trash-folder");
    await d.sync();
    setAttachmentExternalAccessEnabled("trash-file",true,d.server);
    trashOn(d.local,"trash-file");
    await d.sync();
    assert.deepEqual(d.conflicts(),[]);
    assert.deepEqual(trashRow(d.server,"trash-file"),{trashed:1,folderId:null,originalFolderId:"trash-folder"});
    assert.equal(isAttachmentExternalAccessEnabled("trash-file"),false,"移入回收站要撤销公开链接");
    restoreOn(d.local,"trash-file","trash-folder");
    await d.sync();
    assert.deepEqual(d.conflicts(),[]);
    assert.deepEqual(trashRow(d.server,"trash-file"),{trashed:0,folderId:"trash-folder",originalFolderId:null});
    assert.deepEqual(d.local.prepare("SELECT 1 FROM sync_outbox WHERE entityType IN ('attachment','attachment_organization')").all(),[]);
  }finally{d.engine.stop();}
});

test("DCC-004: a file trashed on the web can be restored from a desktop",async()=>{
  const d=await desktopWithNote("web-trash");
  try{
    d.upload("web-trashed");
    await d.sync();
    trashOn(d.server,"web-trashed");
    await d.sync();
    assert.equal(trashRow(d.local,"web-trashed")!.trashed,1);
    restoreOn(d.local,"web-trashed",null);
    await d.sync();
    assert.deepEqual(d.conflicts(),[]);
    assert.equal(trashRow(d.server,"web-trashed")!.trashed,0);
  }finally{d.engine.stop();}
});

test("DCC-007: a desktop trash is refused while the server still uses or shares the file, and both sides survive",async()=>{
  const d=await desktopWithNote("in-use");
  const {applyConflictResolution}=await import("../src/sync/resolve");
  try{
    d.upload("used-file");d.upload("shared-file");
    await d.sync();
    // 另一台设备刚把它插进了笔记，这台电脑还不知道。
    d.server.prepare("UPDATE notes SET content=? WHERE id='in-use-note'").run('{"src":"/api/attachments/used-file"}');
    (await import("../src/services/file-shares")).ensureFileSharesTable();
    d.server.prepare(`INSERT INTO file_shares(id,token,attachmentId,noteId,ownerId) VALUES ('share-1','token-1','shared-file','in-use-note',?)`).run(USER);
    trashOn(d.local,"used-file");trashOn(d.local,"shared-file");
    await d.sync();
    assert.equal(trashRow(d.server,"used-file")!.trashed,0);
    assert.equal(trashRow(d.server,"shared-file")!.trashed,0);
    assert.deepEqual(d.conflicts(),["file:shared-file","file:used-file"]);
    const conflict=d.local.prepare("SELECT id FROM sync_conflicts WHERE entityId='file:used-file'").get() as {id:string};
    applyConflictResolution(d.local,{conflictId:conflict.id,resolution:"keep-remote",userId:USER,deviceId:"in-use-device"});
    assert.equal(trashRow(d.local,"used-file")!.trashed,0,"保留服务器版本会把文件从回收站放回来");
  }finally{d.engine.stop();}
});

test("DCC-006: a desktop cannot trash a file it may no longer edit, nor another account's file",async()=>{
  const {getDb}=await import("../src/db/schema");
  const {applyAssetOrganization,readAssetMetadata}=await import("../src/sync/assetOrganization");
  const server=getDb();
  server.prepare("INSERT OR IGNORE INTO users(id,username,passwordHash) VALUES (?,?,'x'),('trash-owner','trash-owner','x')").run(USER,USER);
  server.prepare("INSERT INTO notebooks(id,userId,name) VALUES ('private-book','trash-owner','别人的')").run();
  server.prepare("INSERT INTO notes(id,userId,notebookId,title,content) VALUES ('private-note','trash-owner','private-book','n','{}')").run();
  server.prepare("INSERT INTO attachments(id,noteId,userId,filename,mimeType,size,path) VALUES ('left-behind','private-note',?,'a.txt','text/plain',5,'p')").run(USER);
  const trash=(userId:string)=>{
    const current=readAssetMetadata(server,"file:left-behind",USER)!;
    return ()=>applyAssetOrganization(server,{userId,workspaceId:null,entityType:"attachment_organization",entityId:"file:left-behind",
      operation:"upsert",baseVersion:Number(current.version),payload:{...current,userId,trashedAt:"2026-01-01 00:00:00",originalFolderId:null}} as never);
  };
  assert.throws(trash(USER),(error:{code?:string})=>error.code==="VERSION_CONFLICT");
  assert.throws(trash("trash-owner"),(error:{code?:string})=>error.code==="SCOPE_FORBIDDEN");
  assert.equal(trashRow(server,"left-behind")!.trashed,0);
});

test("DCC-007: only an explicit permanent delete removes a file from the server recycle bin",async()=>{
  const d=await desktopWithNote("purge");
  const {getAttachmentsDir}=await import("../src/services/attachment-storage");
  try{
    d.upload("purge-explicit");d.upload("purge-implicit");
    await d.sync();
    const bytes=path.join(getAttachmentsDir(),"purge-explicit.txt");
    fs.mkdirSync(getAttachmentsDir(),{recursive:true});fs.writeFileSync(bytes,"bytes");
    d.server.prepare("UPDATE attachments SET path='purge-explicit.txt' WHERE id='purge-explicit'").run();
    trashOn(d.server,"purge-explicit");trashOn(d.server,"purge-implicit");
    await d.sync();
    await purgeOn(d.local,"purge-explicit");
    // 回收站路由之外的删除（旧版桌面端）不带明确标记。
    d.local.prepare("UPDATE attachments SET trashedAt=NULL WHERE id='purge-implicit'").run();
    d.local.prepare("DELETE FROM attachments WHERE id='purge-implicit'").run();
    await d.sync();
    assert.equal(trashRow(d.server,"purge-explicit"),undefined);
    assert.equal(fs.existsSync(bytes),false,"彻底删除要清掉服务端文件");
    assert.equal(trashRow(d.server,"purge-implicit")!.trashed,1,"服务端保留可恢复的副本");
    assertSettled(d);
  }finally{d.engine.stop();}
});

test("DCC-007: a file trashed and permanently deleted before the next sync is removed from the server",async()=>{
  const d=await desktopWithNote("offline-purge");
  try{
    d.upload("offline-purged");
    await d.sync();
    trashOn(d.local,"offline-purged");
    await purgeOn(d.local,"offline-purged");
    await d.sync();
    assert.equal(trashRow(d.server,"offline-purged"),undefined);
    assertSettled(d);
  }finally{d.engine.stop();}
});

test("DCC-004: a desktop permanent delete does not destroy a file another device restored",async()=>{
  const d=await desktopWithNote("restored-elsewhere");
  try{
    d.upload("restored-file");
    await d.sync();
    trashOn(d.local,"restored-file");
    await d.sync();
    restoreOn(d.server,"restored-file",null);
    await purgeOn(d.local,"restored-file");
    await d.sync();
    assert.deepEqual(trashRow(d.server,"restored-file"),{trashed:0,folderId:null,originalFolderId:null});
    assert.deepEqual(trashRow(d.local,"restored-file"),{trashed:0,folderId:null,originalFolderId:null},"别处恢复的文件要重新出现在这台电脑");
    assertSettled(d);
  }finally{d.engine.stop();}
});

test("DCC-007: a desktop permanent delete keeps a file the server still references",async()=>{
  const d=await desktopWithNote("purge-used");
  try{
    d.upload("purge-used-file");
    await d.sync();
    trashOn(d.local,"purge-used-file");
    await d.sync();
    d.server.prepare("UPDATE notes SET content=? WHERE id='purge-used-note'").run('{"src":"/api/attachments/purge-used-file"}');
    await purgeOn(d.local,"purge-used-file");
    await d.sync();
    assert.equal(trashRow(d.server,"purge-used-file")!.trashed,1);
    assert.equal(trashRow(d.local,"purge-used-file")!.trashed,1,"仍被使用的文件要回到这台电脑的回收站");
    assertSettled(d);
  }finally{d.engine.stop();}
});

test("DCC-004: removing an image on a desktop and then trashing it is not refused by the server reference index",async()=>{
  const d=await desktopWithNote("stale-reference");
  const id="0b6f3a52-9b0e-4f53-9d22-6d7f1c3a8e11";
  try{
    d.upload(id);
    await d.sync();
    d.server.prepare("INSERT INTO attachment_references(attachmentId,noteId) VALUES (?,'stale-reference-note')").run(id);
    trashOn(d.local,id);
    await d.sync();
    assert.equal(trashRow(d.server,id)!.trashed,1);
    assertSettled(d);
  }finally{d.engine.stop();}
});

test("DCC-007: the recycle bin purge marks its sync delete as explicit",async()=>{
  const {getDb}=await import("../src/db/schema");const db=getDb();
  const {createProfile,switchActiveProfile}=await import("../src/sync/profile");const {ensureDevice}=await import("../src/sync/device");
  const {default:trash}=await import("../src/routes/attachment-trash");
  db.prepare("INSERT OR IGNORE INTO users(id,username,passwordHash) VALUES (?,?,'x')").run(USER,USER);
  db.prepare("INSERT INTO notebooks(id,userId,name) VALUES ('route-book',?,'r')").run(USER);
  db.prepare("INSERT INTO notes(id,userId,notebookId,title,content) VALUES ('route-note',?,'route-book','n','{}')").run(USER);
  db.prepare("INSERT INTO attachments(id,noteId,userId,filename,mimeType,size,path,trashedAt) VALUES ('route-file','route-note',?,'a.txt','text/plain',5,'route-path',datetime('now'))").run(USER);
  const profile=createProfile(db,{name:"Purge route",serverUrl:"http://purge-route.test"});switchActiveProfile(db,profile.id);ensureDevice(db,{profileId:profile.id});
  db.prepare("UPDATE sync_profiles SET bootstrapStatus='ready' WHERE id=?").run(profile.id);
  try{
    const app=new Hono();app.use('*',async(c,next)=>{c.req.raw.headers.set("X-User-Id",USER);await next();});app.route('/trash',trash);
    const response=await app.request('/trash/purge',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:['route-file'],confirmation:'PERMANENTLY_DELETE'})});
    assert.equal(response.status,200);
    assert.deepEqual(db.prepare("SELECT payload FROM sync_outbox WHERE entityType='attachment' AND entityId='route-file' AND operation='delete'").all(),[{payload:'{"purge":true}'}]);
  }finally{db.prepare("UPDATE sync_profiles SET enabled=0 WHERE id=?").run(profile.id);db.prepare("DELETE FROM sync_outbox WHERE profileId=?").run(profile.id);}
});
