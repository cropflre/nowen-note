import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { getAttachmentsDir, getAttachmentStorageInfo } from "./attachment-storage";
import { isWorkspaceSyncReplica } from "./workspace-lifecycle";
import { isDesktopRuntime } from "../runtime/desktop-runtime";
import { extractAttachmentIdsFromContent, syncReferences } from "../lib/attachmentRefs";

import { rewriteAttachmentUrls, rewriteInternalNoteLinks } from "./workspaceNotebookTransfer";
import { extractNoteLinksFromContent, syncNoteLinks } from "../lib/noteLinks";

const FORMAT = "nowen-workspace-backup-v1";
export const MAX_WORKSPACE_BACKUP_BYTES = 24 * 1024 * 1024;
const MAX_BLOB_BYTES = 12 * 1024 * 1024;
const MAX_ROWS = 20000;
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const fields = {
  notebooks: ["id","userId","workspaceId","parentId","name","description","icon","color","sortOrder","isExpanded","isDeleted","deletedAt","createdAt","updatedAt"],
  notes: ["id","userId","workspaceId","notebookId","title","content","contentText","contentFormat","note_type","journal_date","isPinned","isFavorite","isLocked","isArchived","isTrashed","trashedAt","themeId","colorMark","version","sortOrder","createdAt","updatedAt"],
  attachments: ["id","noteId","userId","workspaceId","filename","mimeType","size","createdAt","uploadSource","folderId","trashedAt","trashedFromNoteId","trashedFromFolderId"],
  tags: ["id","userId","workspaceId","name","color","createdAt"],
  note_tags: ["noteId","tagId"],
  note_versions: ["id","noteId","userId","title","content","contentText","contentFormat","version","changeType","changeSummary","createdAt"],
  knowledge_tree_nodes: ["id","userId","workspaceId","scopeKey","parentId","nodeType","resourceType","resourceId","sortOrder","isExpanded","isDeleted","deletedAt","createdAt","updatedAt"],
  workspace_members: ["workspaceId","userId","role","joinedAt"],
  workspace_groups: ["id","workspaceId","name","description","createdBy","createdAt","updatedAt"],
  workspace_group_members: ["groupId","userId","addedAt"],
  note_acl: ["noteId","userId","permission","grantedBy","createdAt"],
  notebook_members: ["id","notebookId","userId","role","status","allowDownload","allowReshare","source","sourceId","invitedBy","createdAt","updatedAt"],
  knowledge_tree_acl: ["nodeId","userId","rolePreset","canView","canComment","canCreate","canEdit","canDelete","canMove","canDownload","canReshare","canManageMembers","grantedBy","createdAt","updatedAt"],
  knowledge_tree_group_acl: ["nodeId","groupId","rolePreset","grantedBy","createdAt","updatedAt"],
} as const;
type Table = keyof typeof fields;
type Row = Record<string, any>;
type Tables = Record<Table, Row[]>;
type Blob = { id:string; base64:string; sha256:string };
type Payload = { format:string; createdAt:string; workspace:{id:string;name:string;description:string;icon:string;ownerId:string}; tables:Tables; blobs:Blob[]; omitted:{resource:string;count:number}[] };
export type WorkspaceBackup = { payload:Payload; sha256:string };
const restoreTables = new Set<Table>(["notebooks","notes","attachments","tags","note_tags","note_versions","knowledge_tree_nodes"]);
const tableExists = (db:Database.Database,t:string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
const cols = (db:Database.Database,t:string) => new Set((db.prepare('PRAGMA table_info("'+t.replaceAll('"','""')+'")').all() as Row[]).map(r=>r.name));
const pick = (r:Row, names:readonly string[]) => Object.fromEntries(names.filter(k=>Object.hasOwn(r,k)).map(k=>[k,r[k]]));
function fail(code:string):never { throw Object.assign(new Error(code),{code}); }
function requireServer() {
  // Embedded sync copies are not authoritative and non-local storage cannot be
  // committed atomically with SQLite in this bounded format.
  if (isDesktopRuntime() || getAttachmentStorageInfo().driver !== "local") fail("WORKSPACE_BACKUP_SERVER_REQUIRED");
}
function localFile(relative:string) {
  if (!relative || relative.includes("\\") || path.isAbsolute(relative) || relative.split("/").some(s=>!s || s===".." || s===".")) fail("WORKSPACE_BACKUP_INVALID");
  const root = fs.realpathSync(getAttachmentsDir());
  const file = path.join(root,relative);
  const real = fs.realpathSync(file);
  if (!real.startsWith(root+path.sep) || real!==file || !fs.statSync(real).isFile()) fail("WORKSPACE_BACKUP_ATTACHMENT_UNAVAILABLE");
  return real;
}
function supportedNote(r:Row) {
  return ["tiptap-json","richtext","markdown"].includes(r.contentFormat) && ["normal","journal"].includes(r.note_type ?? "normal") &&
    typeof r.content==="string" && !r.content.includes("nowen-encrypted");
}
function select(db:Database.Database,t:Table,where:string,id:string) {
  if (!tableExists(db,t)) return [];
  return (db.prepare('SELECT * FROM "'+t+'" WHERE '+where+" ORDER BY rowid").all(id) as Row[]).map(r=>pick(r,fields[t]));
}
export function exportWorkspaceBackup(db:Database.Database,id:string,actor:string):WorkspaceBackup {
  requireServer();
  return db.transaction(() => {
    const ws = db.prepare("SELECT id,name,description,icon,ownerId FROM workspaces WHERE id=? AND ownerId=?").get(id,actor) as Payload["workspace"]|undefined;
    if (!ws) fail("WORKSPACE_BACKUP_FORBIDDEN");
    if (isWorkspaceSyncReplica(db,id)) fail("WORKSPACE_BACKUP_SERVER_REQUIRED");
    if(tableExists(db,"notebook_passwords") && db.prepare("SELECT 1 FROM notebook_passwords p JOIN notebooks n ON n.id=p.notebookId WHERE n.workspaceId=? LIMIT 1").get(id)) fail("WORKSPACE_BACKUP_UNSUPPORTED_CONTENT");
    const n="SELECT id FROM notes WHERE workspaceId=?", b="SELECT id FROM notebooks WHERE workspaceId=?", g="SELECT id FROM workspace_groups WHERE workspaceId=?", k="SELECT id FROM knowledge_tree_nodes WHERE workspaceId=?";
    const tables = Object.fromEntries(Object.keys(fields).map(t=>[t,[]])) as unknown as Tables;
    for (const t of ["notebooks","notes","attachments","tags","knowledge_tree_nodes","workspace_members","workspace_groups"] as const) tables[t]=select(db,t,"workspaceId=?",id);
    for(const [t,where] of [
      ["note_tags","noteId IN ("+n+")"],["note_versions","noteId IN ("+n+")"],["note_acl","noteId IN ("+n+")"],
      ["notebook_members","notebookId IN ("+b+")"],["workspace_group_members","groupId IN ("+g+")"],
      ["knowledge_tree_acl","nodeId IN ("+k+")"],["knowledge_tree_group_acl","nodeId IN ("+k+")"],
    ] as const) tables[t]=select(db,t,where,id);
    if(tables.notes.some(r=>!supportedNote(r)) || tables.note_versions.some(r=>!["tiptap-json","richtext","markdown"].includes(r.contentFormat)||String(r.content).includes("nowen-encrypted")) || tables.knowledge_tree_nodes.some(r=>!["notebook","note"].includes(r.resourceType))) fail("WORKSPACE_BACKUP_UNSUPPORTED_CONTENT");
    // Count all uncovered scope tables and common dependent relations, never
    // copying their rows. Unknown future modules are visible as exclusions.
    const sqlTables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as Row[];
    const quote=(v:string)=>'"'+v.replaceAll('"','""')+'"';
    const omitted:{resource:string;count:number}[]=[];
    const related:Record<string,string>={noteId:n,notebookId:b,nodeId:k,groupId:g,
      attachmentId:"SELECT id FROM attachments WHERE workspaceId=?",
      issueId:"SELECT id FROM workspace_issues WHERE workspaceId=?"};
    for(const {name} of sqlTables){
      if(Object.hasOwn(fields,name)||name==="workspaces"||name.startsWith("notes_fts")||name.startsWith("sqlite_"))continue;
      const columns=cols(db,name), filters:string[]=[], args:string[]=[];
      if(columns.has("workspaceId")){filters.push("workspaceId=?");args.push(id);}
      for(const [column,subquery] of Object.entries(related))if(columns.has(column)){
        filters.push(quote(column)+" IN ("+subquery+")");args.push(id);
      }
      if(!filters.length)continue;
      const count=Number(db.prepare("SELECT count(*) FROM "+quote(name)+" WHERE "+filters.join(" OR ")).pluck().get(...args));
      if(count>0)omitted.push({resource:name,count});
    }
    omitted.sort((a,b)=>a.resource.localeCompare(b.resource));
    // Explicitly disclose un-restored data. Invitations/secrets, history beyond
    // note versions, other modules, derived indexes and sync state are not copied.
    const blobs:Blob[]=[];
    let bytes=0;
    const noteIds=new Set(tables.notes.map(r=>r.id));
    if(tables.attachments.some(r=>!noteIds.has(r.noteId))) fail("WORKSPACE_BACKUP_SCOPE_MISMATCH");
    const sourcePaths=db.prepare("SELECT id,path,size FROM attachments WHERE workspaceId=?").all(id) as Row[];
    for(const row of sourcePaths){
      if(typeof row.size!=="number" || row.size<0 || bytes+row.size>MAX_BLOB_BYTES) fail("WORKSPACE_BACKUP_TOO_LARGE");
      let buffer:Buffer;
      try {
        const file=localFile(row.path);
        const size=fs.statSync(file).size;
        if(size!==row.size || bytes+size>MAX_BLOB_BYTES) fail("WORKSPACE_BACKUP_ATTACHMENT_UNAVAILABLE");
        buffer=fs.readFileSync(file);
      } catch { fail("WORKSPACE_BACKUP_ATTACHMENT_UNAVAILABLE"); }
      if(buffer.length!==row.size) fail("WORKSPACE_BACKUP_ATTACHMENT_UNAVAILABLE");
      bytes+=buffer.length;
      blobs.push({id:row.id,base64:buffer.toString("base64"),sha256:sha(buffer)});
    }
    const payload:Payload={format:FORMAT,createdAt:new Date().toISOString(),workspace:ws,tables,blobs,omitted};
    const result={payload,sha256:sha(JSON.stringify(payload))};
    validate(result,actor);
    return result;
  })();
}
function validate(input:unknown,actor:string):WorkspaceBackup {
  const bundle=input as WorkspaceBackup, p=bundle?.payload;
  if(!p || p.format!==FORMAT || p.workspace?.ownerId!==actor || typeof p.workspace?.name!=="string" || !p.workspace.name.trim() || p.workspace.name.length>200 || typeof p.workspace.id!=="string" || !p.tables || !Array.isArray(p.blobs)|| !Array.isArray(p.omitted)) fail("WORKSPACE_BACKUP_INVALID");
  if(p.omitted.some(r=>!r||typeof r.resource!=="string"||!Number.isSafeInteger(r.count)||r.count<0))fail("WORKSPACE_BACKUP_INVALID");
  const serialized=JSON.stringify(p);
  if(Buffer.byteLength(serialized)>MAX_WORKSPACE_BACKUP_BYTES-4096) fail("WORKSPACE_BACKUP_TOO_LARGE");
  if(sha(serialized)!==bundle.sha256) fail("WORKSPACE_BACKUP_HASH_MISMATCH");
  if(Object.keys(p.tables).length!==Object.keys(fields).length) fail("WORKSPACE_BACKUP_INVALID");
  let count=0;
  for(const t of Object.keys(fields) as Table[]){
    if(!Array.isArray(p.tables[t])) fail("WORKSPACE_BACKUP_INVALID");
    for(const r of p.tables[t]){
      if(!r || typeof r!=="object" || Array.isArray(r) || Object.entries(r).some(([k,v])=>!fields[t].includes(k as never) || !["string","number"].includes(typeof v)&&v!==null || typeof v==="number"&&!Number.isFinite(v))) fail("WORKSPACE_BACKUP_INVALID");
      if("workspaceId" in r && r.workspaceId!==p.workspace.id) fail("WORKSPACE_BACKUP_INVALID");
      if(++count>MAX_ROWS) fail("WORKSPACE_BACKUP_TOO_LARGE");
    }
  }
  const ids=(t:Table)=> {
    const set=new Set<string>();
    for(const r of p.tables[t]){
      if(typeof r.id!=="string" || !r.id || r.id.length>128 || set.has(r.id)) fail("WORKSPACE_BACKUP_INVALID");
      set.add(r.id);
    }
    return set;
  };
  const nb=ids("notebooks"), n=ids("notes"), at=ids("attachments"), tags=ids("tags"), nodes=ids("knowledge_tree_nodes");
  if([...nb,...n,...at,...tags].some(id=>!(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i).test(id))) fail("WORKSPACE_BACKUP_UNSUPPORTED_CONTENT");
  ids("note_versions");
  for(const r of p.tables.notebooks) if(r.parentId && !nb.has(r.parentId)) fail("WORKSPACE_BACKUP_SCOPE_MISMATCH");
  for(const r of p.tables.notes) if(!nb.has(r.notebookId)||!supportedNote(r)) fail("WORKSPACE_BACKUP_UNSUPPORTED_CONTENT");
  for(const r of p.tables.attachments) if(!n.has(r.noteId) || r.folderId || r.trashedAt || r.trashedFromNoteId || r.trashedFromFolderId) fail("WORKSPACE_BACKUP_UNSUPPORTED_CONTENT");
  for(const r of p.tables.note_tags) if(!n.has(r.noteId)||!tags.has(r.tagId)) fail("WORKSPACE_BACKUP_SCOPE_MISMATCH");
  for(const r of p.tables.note_versions) if(!n.has(r.noteId)||!["tiptap-json","richtext","markdown"].includes(r.contentFormat)||String(r.content).includes("nowen-encrypted")) fail("WORKSPACE_BACKUP_SCOPE_MISMATCH");
  for(const r of p.tables.knowledge_tree_nodes) if((r.parentId&&!nodes.has(r.parentId))||!(r.resourceType==="note"?n:r.resourceType==="notebook"?nb:new Set()).has(r.resourceId)) fail("WORKSPACE_BACKUP_SCOPE_MISMATCH");
  // Trees must be acyclic before preview, not merely at insertion.
  ordered(p.tables.notebooks);
  ordered(p.tables.knowledge_tree_nodes);
  const treeRows=new Map(p.tables.knowledge_tree_nodes.map(r=>[r.id,r]));
  for(const row of p.tables.knowledge_tree_nodes) if(row.parentId && treeRows.get(row.parentId)?.isDeleted) fail("WORKSPACE_BACKUP_UNSUPPORTED_CONTENT");
  const blobIds=new Set<string>();const attachmentRows=new Map(p.tables.attachments.map(r=>[r.id,r]));let bytes=0;
  for(const b of p.blobs){
    if(!b || !at.has(b.id) || blobIds.has(b.id)||typeof b.base64!=="string") fail("WORKSPACE_BACKUP_INVALID");
    const raw=Buffer.from(b.base64,"base64");
    if(raw.toString("base64")!==b.base64||sha(raw)!==b.sha256||raw.length!==attachmentRows.get(b.id)?.size) fail("WORKSPACE_BACKUP_HASH_MISMATCH");
    if((bytes+=raw.length)>MAX_BLOB_BYTES) fail("WORKSPACE_BACKUP_TOO_LARGE");
    blobIds.add(b.id);
  }
  if(blobIds.size!==at.size) fail("WORKSPACE_BACKUP_ATTACHMENT_UNAVAILABLE");
  const sourceNotes=new Map([...n].map(id=>[id.toLowerCase(),id]));
  // The archive is a closed scope. Reject links into another workspace or
  // personal note rather than retain a hidden ACL/backlink relationship.
  for(const r of [...p.tables.notes,...p.tables.note_versions]){
    for(const content of [r.content,r.contentText]){
      for(const attachment of extractAttachmentIdsFromContent(content??"")) if(!at.has(attachment)) fail("WORKSPACE_BACKUP_SCOPE_MISMATCH");
      if(typeof content==="string" && (extractNoteLinksFromContent(content).some(link=>!sourceNotes.has(link.targetNoteId.toLowerCase())) || rewriteInternalNoteLinks(content,sourceNotes).externalNoteLinkCount>0)) fail("WORKSPACE_BACKUP_SCOPE_MISMATCH");
    }
  }
  return bundle;
}
function ordered(rows:Row[]):Row[]{
  const children=new Map<string,Row[]>(), result:Row[]=[];
  const ids=new Set(rows.map(r=>r.id));
  for(const r of rows){
    if(!r.parentId){result.push(r);continue;}
    if(!ids.has(r.parentId))fail("WORKSPACE_BACKUP_SCOPE_MISMATCH");
    const list=children.get(r.parentId)||[];list.push(r);children.set(r.parentId,list);
  }
  for(let i=0;i<result.length;i++)result.push(...(children.get(result[i].id)||[]));
  if(result.length!==rows.length)fail("WORKSPACE_BACKUP_SCOPE_MISMATCH");
  return result;
}
function mappedId(digest:string,kind:string,id:string){
  const hex=sha(digest+":"+kind+":"+id);
  return [hex.slice(0,8),hex.slice(8,12),"4"+hex.slice(13,16),"8"+hex.slice(17,20),hex.slice(20,32)].join("-");
}
export function previewWorkspaceBackup(db:Database.Database,input:unknown,actor:string) {
  requireServer();
  const bundle=validate(input,actor), p=bundle.payload;
  // Ownership can change after export. If the source still exists, do not
  // restore a stale backup on behalf of its previous owner.
  if(db.prepare("SELECT 1 FROM workspaces WHERE id=? AND ownerId<>?").get(p.workspace.id,actor)) fail("WORKSPACE_BACKUP_FORBIDDEN");
  const workspaceId=mappedId(bundle.sha256,"workspace",actor);
  const alreadyRestored=!!db.prepare("SELECT 1 FROM workspaces WHERE id=?").get(workspaceId);
  let conflict=false;
  for(const t of ["notebooks","notes","attachments","tags","note_versions"] as const) for(const r of p.tables[t]){
    const id=mappedId(bundle.sha256,t,r.id);
    if(db.prepare('SELECT 1 FROM "'+t+'" WHERE id=?').get(id)) conflict=true;
    if(t==="attachments" && fs.existsSync(path.join(getAttachmentsDir(),"workspace-restore-"+id))) conflict=true;
  }
  return {workspaceId,name:p.workspace.name+" (Recovered)",sha256:bundle.sha256,alreadyRestored,canRestore:!alreadyRestored&&!conflict,conflict,
    resources:Object.entries(p.tables).map(([resource,rows])=>({resource,count:rows.length,restored:restoreTables.has(resource as Table)})),
    omitted:p.omitted,attachmentBytes:p.tables.attachments.reduce((sum,r)=>sum+r.size,0)};
}
function insert(db:Database.Database,t:Table,r:Row){
  const allowed=cols(db,t), keys=Object.keys(r).filter(k=>allowed.has(k));
  db.prepare('INSERT INTO "'+t+'" ('+keys.map(k=>'"'+k+'"').join(",")+') VALUES ('+keys.map(()=>"?").join(",")+')').run(...keys.map(k=>r[k]));
}
export function restoreWorkspaceBackup(db:Database.Database,input:unknown,actor:string,confirmation:string){
  const bundle=validate(input,actor), p=bundle.payload, preview=previewWorkspaceBackup(db,bundle,actor);
  if(confirmation!==bundle.sha256) fail("WORKSPACE_BACKUP_CONFIRM_REQUIRED");
  if(preview.alreadyRestored) fail("WORKSPACE_BACKUP_ALREADY_RESTORED");
  if(!preview.canRestore) fail("WORKSPACE_BACKUP_CONFLICT");
  const dest=preview.workspaceId, maps=new Map<string,string>();
  for(const t of ["notebooks","notes","attachments","tags","note_versions"] as const) for(const r of p.tables[t]) {
    if(maps.has(r.id)) fail("WORKSPACE_BACKUP_INVALID");
    maps.set(r.id,mappedId(bundle.sha256,t,r.id));
  }
  const requiredMap=(v:string)=>maps.get(v)??fail("WORKSPACE_BACKUP_SCOPE_MISMATCH");
  const map=(v:any)=>v==null?null:requiredMap(v);
  // Replace UUID identifiers in embedded URLs and structured editor content
  // without touching arbitrary words or title/body text that resembles an ID.
  const notesMap=new Map(p.tables.notes.map(r=>[r.id.toLowerCase(),requiredMap(r.id)]));
  const attachmentMap=new Map(p.tables.attachments.map(r=>[r.id.toLowerCase(),requiredMap(r.id)]));
  const replace=(v:any)=> typeof v==="string" ? rewriteInternalNoteLinks(rewriteAttachmentUrls(v,attachmentMap),notesMap).content : v;
  for(const r of p.tables.attachments) if(!/^[0-9a-f-]{36}$/i.test(r.id)) fail("WORKSPACE_BACKUP_UNSUPPORTED_CONTENT");
  const restoredAttachments=new Set(attachmentMap.values());
  const restoredNotes=new Set(notesMap.values());
  for(const r of [...p.tables.notes,...p.tables.note_versions]){
    for(const content of [r.content,r.contentText]){
      const rewritten=replace(content);
      for(const id of extractAttachmentIdsFromContent(rewritten)) if(!restoredAttachments.has(id)) fail("WORKSPACE_BACKUP_UNSUPPORTED_CONTENT");
      if(typeof rewritten==="string" && extractNoteLinksFromContent(rewritten).some(link=>!restoredNotes.has(link.targetNoteId.toLowerCase()))) fail("WORKSPACE_BACKUP_SCOPE_MISMATCH");
    }
  }
  const written:string[]=[];
  const blobById=new Map(p.blobs.map(b=>[b.id,b]));
  try{
    db.transaction(()=>{
      if(db.prepare("SELECT 1 FROM workspaces WHERE id=? AND ownerId<>?").get(p.workspace.id,actor)) fail("WORKSPACE_BACKUP_FORBIDDEN");
      if(db.prepare("SELECT 1 FROM workspaces WHERE id=?").get(dest)) fail("WORKSPACE_BACKUP_ALREADY_RESTORED");
      db.prepare("INSERT INTO workspaces(id,name,description,icon,ownerId) VALUES(?,?,?,?,?)").run(dest,preview.name,String(p.workspace.description??""),String(p.workspace.icon??"🏢"),actor);
      db.prepare("INSERT INTO workspace_members(workspaceId,userId,role) VALUES(?,?,'owner')").run(dest,actor);
      // Original users, grants and invitation links are never auto-created/regranted.
      // A recovered workspace starts private; original ACL records remain in the file.
      for(const r of ordered(p.tables.notebooks)) insert(db,"notebooks",{...r,id:map(r.id),workspaceId:dest,userId:actor,parentId:map(r.parentId)});
      for(const r of p.tables.notes) insert(db,"notes",{...r,id:map(r.id),workspaceId:dest,userId:actor,notebookId:map(r.notebookId),content:replace(r.content),contentText:replace(r.contentText),themeId:null,isFavorite:0});
      for(const r of p.tables.tags) insert(db,"tags",{...r,id:map(r.id),workspaceId:dest,userId:actor});
      for(const r of p.tables.note_tags) insert(db,"note_tags",{noteId:map(r.noteId),tagId:map(r.tagId)});
      for(const r of p.tables.note_versions) insert(db,"note_versions",{...r,id:map(r.id),noteId:map(r.noteId),userId:actor,content:replace(r.content),contentText:replace(r.contentText)});
      const dir=getAttachmentsDir();fs.mkdirSync(dir,{recursive:true});
      for(const r of p.tables.attachments){
        const rel="workspace-restore-"+map(r.id), abs=path.join(dir,rel);
        const fd=fs.openSync(abs,"wx",0o600);written.push(abs);
        try{fs.writeFileSync(fd,Buffer.from(blobById.get(r.id)!.base64,"base64"));}finally{fs.closeSync(fd);}
        insert(db,"attachments",{...r,id:map(r.id),noteId:map(r.noteId),workspaceId:dest,userId:actor,path:rel,folderId:null});
      }
      const nodeIds=new Map(p.tables.knowledge_tree_nodes.map(r=>[r.id,r.resourceType+":"+map(r.resourceId)]));
      for(const r of ordered(p.tables.knowledge_tree_nodes)){
        const id=nodeIds.get(r.id)!;
        const existing=db.prepare("SELECT id FROM knowledge_tree_nodes WHERE id=? AND workspaceId=?").get(id,dest);
        if(!existing) fail("WORKSPACE_BACKUP_SCOPE_MISMATCH");
        const parent=r.parentId?nodeIds.get(r.parentId):null;
        db.prepare("UPDATE knowledge_tree_nodes SET parentId=?,sortOrder=?,isExpanded=? WHERE id=? AND workspaceId=?").run(parent,r.sortOrder??0,r.isExpanded??1,id,dest);
      }
      for(const r of p.tables.notes) {
        syncReferences(db,requiredMap(r.id),replace(r.content));
        syncNoteLinks(db,actor,requiredMap(r.id),replace(r.content));
      }
    }).immediate();
  }catch(e){for(const file of written)try{fs.unlinkSync(file);}catch{/* orphan cleanup is safer than deleting any preexisting file */}throw e;}
  return {workspaceId:dest,name:preview.name};
}
