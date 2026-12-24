import { createRequire } from "node:module";
const require=createRequire(new URL("../frontend/package.json", import.meta.url));
const {chromium}=require("playwright");
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import {gzipSync} from "node:zlib";
if(!process.argv[2]||!process.argv[3])throw Error("Usage: node scripts/benchmark-i18n-loading.mjs <optimized-dist> <eager-dist> [result-json]");
const roots={optimized:path.resolve(process.argv[2]),eager:path.resolve(process.argv[3])};
const output=process.argv[4]||"/tmp/nowen-i18n-benchmark-results.json";
const entries={};
for(const [name,root] of Object.entries(roots)){
 const manifest=JSON.parse(await fs.readFile(path.join(root,".vite/manifest.json"),"utf8"));
 const localeFiles=new Map(Object.entries(manifest).filter(([k])=>k.includes("src/i18n/locales/")).map(([k,v])=>["/"+v.file,k]));
 const server=http.createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,"http://127.0.0.1");
   if(url.pathname.startsWith("/api/")){res.writeHead(200,{"Content-Type":"application/json"});res.end("{}");return;}
   const file=url.pathname==="/"?path.join(root,"index.html"):path.resolve(root,"."+url.pathname);
   if(!file.startsWith(root+"/")){res.writeHead(403);res.end();return;}
   const body=await fs.readFile(file);
   const types={".js":"text/javascript",".css":"text/css",".html":"text/html",".json":"application/json",".wasm":"application/wasm",".svg":"image/svg+xml"};
   res.writeHead(200,{"Content-Type":types[path.extname(file)]||"application/octet-stream","Cache-Control":url.pathname.startsWith("/assets/")?"public, max-age=31536000, immutable":"no-store"});res.end(body);
  }catch{res.writeHead(404);res.end()}
 });
 await new Promise(r=>server.listen(0,"127.0.0.1",r));entries[name]={server,root,localeFiles,manifest};
}
const browser=await chromium.launch({headless:true,args:["--enable-precise-memory-info"]});
const results=[];
async function run(name,language,verify=false){
 const {root,server,localeFiles}=entries[name],context=await browser.newContext();
 await context.addInitScript(locale=>localStorage.setItem("i18nextLng",locale),language);
 const page=await context.newPage(),files=new Set(),localeRequests=[],errors=[];
 page.on("request",r=>{const pathname=new URL(r.url()).pathname;if(pathname.startsWith("/assets/")&&pathname.endsWith(".js"))files.add(pathname);if(localeFiles.has(pathname))localeRequests.push(localeFiles.get(pathname));});
 page.on("pageerror",e=>errors.push(String(e)));
 const start=Date.now();await page.goto("http://127.0.0.1:"+server.address().port+"/");
 const select=page.locator("select").filter({has:page.locator('option[value="ja"]')});
 await select.waitFor({timeout:45000});
 const ms=Date.now()-start, html=await page.locator("html").getAttribute("lang");
 const heap=await page.evaluate(()=>performance.memory?.usedJSHeapSize??null);
 const requested=[...files]; let bytes=0,gzip=0;
 for(const f of requested){const data=await fs.readFile(path.join(root,f));bytes+=data.length;gzip+=gzipSync(data,{level:6}).length;}
 const row={name,language,ms,bytes,gzip,heap,requests:requested.length,localeRequests:[...localeRequests],html,errors:[...errors]};
 if(html!==language||errors.length)throw Error(JSON.stringify(row));
 if(name==="optimized"){
  const expected=language==="en"?["en"]:["en",language];
  if(localeRequests.length!==expected.length||localeRequests.some(k=>!expected.some(l=>k.endsWith("/"+l+"/pack.ts"))))throw Error("Unexpected initial resources "+JSON.stringify(row));
 }
 if(verify){
  await select.selectOption("ko");await page.waitForFunction(()=>document.documentElement.lang==="ko");
  await select.selectOption("en");await page.waitForFunction(()=>document.documentElement.lang==="en");
  await context.setOffline(true);
  await select.selectOption("ko");await page.waitForFunction(()=>document.documentElement.lang==="ko");
  await select.selectOption("zh-TW");await page.getByRole("alert").filter({hasText:/실패|실패했습니다|작업 실패/}).first().waitFor({timeout:10000}).catch(()=>{});
  await page.waitForFunction(()=>!document.querySelector('select[aria-busy="true"]'));
  if(await page.locator("html").getAttribute("lang")!=="ko"||await page.evaluate(()=>localStorage.getItem("i18nextLng"))!=="ko")throw Error("Failed uncached locale changed existing language");
  row.offlineCachedSwitch=true;row.offlineUncachedKeepsLanguage=true;
  console.log("Offline cached switch and uncached failure preservation passed");
 }
 await context.close();results.push(row);console.log(JSON.stringify(row));
}
try{
 // Alternate strategies to reduce warm-machine/run-order effects.
 for(let i=0;i<3;i++)for(const name of (i%2?["optimized","eager"]:["eager","optimized"]))await run(name,"zh-CN");
 await run("optimized","ja",true);await run("optimized","en");
 const med=arr=>[...arr].sort((a,b)=>a-b)[Math.floor(arr.length/2)];
 const grouped={};for(const name of Object.keys(entries)){const rows=results.filter(r=>r.name===name&&r.language==="zh-CN");grouped[name]=Object.fromEntries(["ms","bytes","gzip","heap","requests"].map(k=>[k,med(rows.map(r=>r[k]))]));}
 const localeChunks={};for(const [key,v] of Object.entries(entries.optimized.manifest)){if(!key.includes("src/i18n/locales/"))continue;const data=await fs.readFile(path.join(entries.optimized.root,v.file));localeChunks[key]={bytes:data.length,gzip:gzipSync(data,{level:6}).length};}
 const result={runs:results,median:grouped,localeChunks};
 await fs.writeFile(output,JSON.stringify(result,null,2));console.log("MEDIAN",JSON.stringify(grouped));
}finally{await browser.close();for(const {server} of Object.values(entries))server.close();}
