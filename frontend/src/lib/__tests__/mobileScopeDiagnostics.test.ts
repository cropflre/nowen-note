import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { readMobileWorkspaceScopes } from "../mobileScopeDiagnostics";
import type { NativeDatabase } from "../nativeDatabase";

const require=createRequire(import.meta.url);
interface Sqlite {
  run(sql:string):void;
  prepare(sql:string):{bind(args:unknown[]):void;step():boolean;getAsObject():Record<string,unknown>;free():void};
  close():void;
}
const init=require("sql.js") as (options: {wasmBinary: Uint8Array})=>Promise<{Database:new()=>Sqlite}>;

describe("mobile scope diagnostics",()=>{
  it("DCC-006/011: accounts for frozen and active records without combining profile IDs or claiming a receipt",async()=>{
    const SQL=await init({wasmBinary:readFileSync(require.resolve("sql.js/dist/sql-wasm.wasm"))});
    const sqlite=new SQL.Database();
    const db={
      query:async(sql:string,args:unknown[]=[])=>{
        const stmt=sqlite.prepare(sql);try{stmt.bind(args);const rows=[];while(stmt.step())rows.push(stmt.getAsObject());return rows;}finally{stmt.free();}
      },
    } as unknown as NativeDatabase;
    try {
      sqlite.run(`
        CREATE TABLE sync_workspace_scopes(profileId TEXT,scopeKey TEXT,workspaceId TEXT,workspaceName TEXT,role TEXT,canWrite INT,accessFingerprint TEXT,accessStatus TEXT,updatedAt TEXT);
        CREATE TABLE sync_state(profileId TEXT,scopeKey TEXT,lastSyncAt TEXT,lastError TEXT);
        CREATE TABLE sync_outbox(profileId TEXT,scopeKey TEXT,status TEXT);
        CREATE TABLE sync_conflicts(profileId TEXT,scopeKey TEXT,status TEXT);
        INSERT INTO sync_workspace_scopes VALUES ('a','workspace:1','1','Eligible','editor',1,'f','active','now'),('a','workspace:2','2','Revoked','viewer',0,'f','access_revoked','now'),('b','workspace:1','1','Other identity','editor',1,'b','active','now');
        INSERT INTO sync_state VALUES ('a','workspace:1','2026-12-29T01:00:00Z',NULL),('b','workspace:1','2026-12-30T01:00:00Z','SECRET');
        INSERT INTO sync_outbox VALUES ('a','workspace:1','pending'),('a','workspace:1','inflight'),('a','workspace:2','failed'),('a','workspace:orphan','pending'),('b','workspace:1','pending');
        INSERT INTO sync_conflicts VALUES ('a','workspace:2','unresolved'),('a','workspace:2','resolved'),('a','workspace:orphan','unresolved'),('b','workspace:1','unresolved');
      `);
      const summary=await readMobileWorkspaceScopes(db,"a");
      expect(summary.profileId).toBe("a");
      expect(summary.items.map(row=>row.workspaceName)).toEqual(["Eligible","Revoked"]);
      expect(summary.items[0]).toMatchObject({pendingMutations:1,inflightMutations:1,conflictCount:0,lastSyncAt:"2026-12-29T01:00:00Z",lastError:null});
      expect(summary.recovery).toMatchObject({activePendingMutations:1,frozenPendingMutations:2,activeConflicts:0,frozenConflicts:2});
      expect(summary.recovery?.scopes.find(row=>row.scopeKey==="workspace:orphan")).toMatchObject({frozen:true,disposition:"unverified",pendingMutations:1,conflictCount:1});
    } finally { sqlite.close(); }
  });
});
