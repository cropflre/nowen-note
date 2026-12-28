import { Miniflare } from 'miniflare';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const deployDir=fileURLToPath(new URL('../../deploy/cloudflare/',import.meta.url));
execFileSync('node',['build.mjs'],{cwd:deployDir,env:{...process.env,NOWEN_SKIP_FRONTEND:'1'},stdio:'inherit'});
let contents=await readFile(new URL('dist/worker.mjs','file://'+deployDir),'utf8');
// Test-only harness: invokes exactly the production RPC via an internal Worker request.
const needle='async fetch(request, env4) {\n    const { pathname } = new URL(request.url);';
assert.ok(contents.includes(needle));
contents=contents.replace(needle,needle+`\n    if (pathname === '/__test_reset') { try { return Response.json(await env4.NOWEN.get(env4.NOWEN.idFromName('main')).resetDailyDemo('2026-12-24')); } catch(e) { return Response.json({error:String(e),stack:e.stack},{status:500}); } }\n    if (pathname === '/__test_cross') { return Response.json(await env4.NOWEN.get(env4.NOWEN.idFromName('main')).testCross(await request.json())); }`);
const rpcNeedle='  async resetDailyDemo(day) {';
assert.ok(contents.includes(rpcNeedle));
contents=contents.replace(rpcNeedle,`  async testCross(body) { if (body.remove) this.ctx.storage.sql.exec("DELETE FROM notes WHERE id='cross-test-note'"); else this.ctx.storage.sql.exec("INSERT INTO notes (id,userId,notebookId,title) VALUES ('cross-test-note',?,?, 'synthetic cross owner')",body.admin,body.nb); return {ok:true}; }\n`+rpcNeedle);
const mf=new Miniflare({modules:[{type:'ESModule',path:'worker.mjs',contents}],compatibilityDate:'2026-07-30',compatibilityFlags:['nodejs_compat'],bindings:{ADMIN_PASSWORD:'test-only-secret-12345',NOWEN_CLOUDFLARE_DEMO:'1'},durableObjects:{NOWEN:{className:'NowenDO',useSQLite:true},ATTACHMENTS:{className:'AttachmentDO',useSQLite:true}},serviceBindings:{ASSETS:()=>new Response('test-assets')}});
const call=async(path,method='GET',token,body)=>{const r=await mf.dispatchFetch('https://test.invalid'+path,{method,headers:{...(token?{Authorization:`Bearer ${token}`} : {}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const t=await r.text();let b;try{b=JSON.parse(t)}catch{b=t}return {status:r.status,body:b}};
const ok=(r,status=200)=>{assert.equal(r.status,status,JSON.stringify(r.body));return r.body};
try{
  console.log('health',ok(await call('/api/health')).version);
  const admin=ok(await call('/api/auth/login','POST',null,{username:'admin',password:'test-only-secret-12345'}));const adminNotes=ok(await call('/api/notebooks','GET',admin.token));assert.ok(adminNotes.length>0);
  const demo=ok(await call('/api/auth/demo-login','POST',null,{}));
  assert.equal(demo.user.role,'user');assert.equal(demo.user.isDemo,true);
  assert.equal((await call('/api/trash?workspaceId=personal')).status,401);
  assert.deepEqual(ok(await call('/api/plugins','GET',demo.token)),[]);assert.deepEqual(ok(await call('/api/plugins/frontend-manifest','GET',demo.token)),[]);
  const nb=ok(await call('/api/notebooks','POST',demo.token,{name:'demo-temporary'}),201);
  const note=ok(await call('/api/notes','POST',demo.token,{title:'demo-test',notebookId:nb.id,content:'{"type":"doc","content":[]}',contentText:'demo-test'}),201);
  ok(await call(`/api/notebooks/${nb.id}`,'DELETE',demo.token));
  const trash=ok(await call('/api/trash?workspaceId=personal','GET',demo.token));assert.ok(trash.items.length>0);console.log('trash actual items',trash.items.length);
  const restore=await call('/api/trash/batch?workspaceId=personal','POST',demo.token,{action:'restore',ids:trash.items.map(i=>i.id)});assert.equal(restore.status,200,JSON.stringify(restore.body));
  assert.equal(ok(await call('/api/trash?workspaceId=personal','GET',demo.token)).items.length,0);assert.equal((await call(`/api/notes/${note.id}`,'GET',demo.token)).status,200);

  // Exercise the real upload/delete API; note trash alone does not trigger attachment retention.
  const adminNote=ok(await call('/api/notes','POST',admin.token,{title:'admin attachment',notebookId:adminNotes[0].id,content:'{"type":"doc","content":[]}',contentText:''}),201);
  const upload=async(token,noteId,filename)=>{
    const form=new FormData();
    form.set('noteId',noteId);
    form.set('file',new File(['synthetic shared bytes'],filename,{type:'text/plain'}));
    const response=new Response(form);
    const r=await mf.dispatchFetch('https://test.invalid/api/attachments',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':response.headers.get('Content-Type')},body:await response.arrayBuffer()});
    assert.equal(r.status,201,await r.clone().text());return r.json();
  };
  const demoFile=await upload(demo.token,note.id,'demo.txt');
  const adminFile=await upload(admin.token,adminNote.id,'admin.txt');
  ok(await call('/api/attachments/'+demoFile.id,'DELETE',demo.token));
  ok(await call('/api/attachments/'+adminFile.id,'DELETE',admin.token));
  const demoTrash=ok(await call('/api/files/trash','GET',demo.token));
  const adminTrash=ok(await call('/api/files/trash','GET',admin.token));
  assert.ok(JSON.stringify(demoTrash).includes(demoFile.id));
  assert.ok(JSON.stringify(adminTrash).includes(adminFile.id));
  const crossRef=ok(await call('/api/notes','POST',admin.token,{title:'cross reference',notebookId:adminNotes[0].id,content:JSON.stringify({type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'/api/attachments/'+demoFile.id}]}]}),contentText:''}),201);
  const blocked=await call('/__test_reset');assert.equal(blocked.status,500);assert.match(blocked.body.error,/Cross-account attachment reference/);
  assert.ok(JSON.stringify(ok(await call('/api/files/trash','GET',demo.token))).includes(demoFile.id));
  // Remove the reference in this synthetic fixture only.
  ok(await call('/api/notes/'+crossRef.id,'PUT',admin.token,{version:crossRef.version,content:'{"type":"doc","content":[]}',contentText:''}));
  console.log('PASS foreign attachment references refuse reset and retain trash');

  // Simulate a foreign-owned note nested inside the demo notebook. No real user data.
  ok(await call('/__test_cross','POST',null,{admin:admin.user.id,nb:nb.id}));
  const refused=await call('/__test_reset');assert.equal(refused.status,500);assert.match(refused.body.error,/Cross-account cascade/);assert.equal((await call(`/api/notes/${note.id}`,'GET',demo.token)).status,200);assert.equal((await call('/api/notes/cross-test-note','GET',admin.token)).status,200);console.log('PASS cross-account cascade blocked atomically');
  ok(await call('/__test_cross','POST',null,{remove:true}));
  const reset=ok(await call('/__test_reset'));console.log('reset',JSON.stringify(reset));assert.equal(reset.status,'reset');
  assert.equal((await call('/api/notebooks','GET',demo.token)).status,401);
  const demo2=ok(await call('/api/auth/demo-login','POST',null,{}));assert.notEqual(demo2.user.id,demo.user.id);assert.equal(ok(await call('/api/notebooks','GET',demo2.token)).some(n=>n.id===nb.id),false);assert.equal(ok(await call('/api/trash?workspaceId=personal','GET',demo2.token)).items.length,0);
  const again=ok(await call('/__test_reset'));assert.equal(again.status,'already-reset');assert.equal(ok(await call('/api/notebooks','GET',admin.token)).length,adminNotes.length);
  assert.ok(JSON.stringify(ok(await call('/api/files/trash','GET',admin.token))).includes(adminFile.id));
  assert.ok(!JSON.stringify(ok(await call('/api/files/trash','GET',demo2.token))).includes(demoFile.id));
  ok(await call('/api/files/trash/restore','POST',admin.token,{ids:[adminFile.id]}));
  const data=await mf.dispatchFetch('https://test.invalid/api/attachments/'+adminFile.id,{headers:{Authorization:`Bearer ${admin.token}`}});
  assert.equal(data.status,200);assert.equal(await data.text(),'synthetic shared bytes');
  console.log('PASS reset, revoked old identity, duplicate guard, admin retained, trash restore, empty plugin manifests');
}finally{await mf.dispose()}
