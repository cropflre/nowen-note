// From backend: node tests/sync-upgrade-lab.cjs. Only synthetic data under mkdtemp.
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { execFileSync } = require("node:child_process");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "sync-upgrade-"));
const fixture = `
const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const schema=require('./src/db/schema.ts'),db=schema.getDb(),dir=process.env.ELECTRON_USER_DATA;
const store=require('./src/services/attachment-storage.ts');
const file=store.getLocalAttachmentPath('lab.pdf');
const hash=()=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
if(process.env.SEED_LAB==='1'){
  const profile=require('./src/sync/profile.ts');
  db.exec("INSERT INTO users(id,username,passwordHash) VALUES('owner','owner','x')");
  const {id}=profile.createProfile(db,{name:'test',serverUrl:'http://127.0.0.1',localUserId:'owner',remoteUserId:'owner'});
  profile.switchActiveProfile(db,id);
  const device=require('./src/sync/device.ts').ensureDevice(db,{profileId:id});
  require('./src/sync/outbox.ts').enqueueMutation(db,{profileId:id,deviceId:device.id,entityType:'note',entityId:'n',operation:'upsert',payload:{content:'body'}});
  store.ensureAttachmentsDir();fs.writeFileSync(file,'synthetic');
  for(let i=0;i<4;i++)db.prepare("INSERT INTO notebooks(id,name,userId,parentId) VALUES(?,'Book','owner',?)").run('b'+i,i?'b'+(i-1):null);
  db.exec("INSERT INTO notes(id,title,content,contentText,contentFormat,notebookId,userId) VALUES('n','t','body','body','markdown','b3','owner')");
  db.prepare("INSERT INTO attachments(id,noteId,userId,filename,path,size,hash,mimeType) VALUES('a','n','owner','lab.pdf','lab.pdf',9,?,'application/pdf')").run(hash());
}
const snapshot=['SELECT id,userId,workspaceId,parentId FROM notebooks ORDER BY id','SELECT id,userId,notebookId,content,version FROM notes','SELECT id,noteId,hash,path FROM attachments','SELECT mutationId,scopeKey,baseVersion,payload,status FROM sync_outbox ORDER BY rowid','SELECT id,localUserId,remoteUserId FROM sync_profiles'].map(sql=>db.prepare(sql).all());
assert.equal(snapshot[2][0].hash,hash());assert.ok(snapshot[3].length);
assert.equal(db.pragma('integrity_check',{simple:true}),'ok');assert.deepEqual(db.pragma('foreign_key_check'),[]);
if(process.env.SEED_LAB==='1')fs.writeFileSync(dir+'/before',JSON.stringify(snapshot));
else assert.deepEqual(snapshot,JSON.parse(fs.readFileSync(dir+'/before')));
console.log('LAB',process.env.TAG_LAB,schema.getDbSchemaVersion(),snapshot[3].length,hash());schema.closeDb();
`;
try {
  for (const tag of ["v1.6.6", "v1.6.7"]) {
    const dir = path.join(root, tag);
    fs.mkdirSync(dir);
    const archive = path.join(dir, "src.tar");
    execFileSync(
      "git",
      [
        "archive",
        "--output=" + archive,
        tag,
        "backend/src",
        "backend/package.json",
        "packages",
      ],
      { cwd: path.resolve("..") },
    );
    execFileSync("tar", ["xf", archive, "-C", dir]);
    const old = path.join(dir, "backend");
    fs.symlinkSync(
      path.resolve("node_modules"),
      path.join(old, "node_modules"),
    );
    for (const cwd of [old, process.cwd(), process.cwd()])
      execFileSync(process.execPath, ["--import", "tsx", "-e", fixture], {
        cwd,
        stdio: "inherit",
        env: {
          ...process.env,
          DB_PATH: path.join(dir, "db.sqlite"),
          ELECTRON_USER_DATA: dir,
          NOWEN_LOCAL_FIRST_SYNC_V2: "1",
          SEED_LAB: cwd === old ? "1" : "0",
          TAG_LAB: tag,
        },
      });
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
