import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const yaml = require("js-yaml");
const file = new URL("../../.github/workflows/sync-r2-release.yml", import.meta.url);
const publishFile = new URL("../../.github/workflows/release-publish.yml", import.meta.url);

test("R2 release workflow uses explicit stable and verified publication triggers", () => {
  const workflow = yaml.load(fs.readFileSync(file, "utf8"));
  assert.deepEqual(workflow.on.release.types, ["published"]);
  assert.equal(workflow.on.workflow_call.inputs.tag.required, true);
  assert.ok(workflow.on.workflow_dispatch.inputs.tag);
  assert.deepEqual(workflow.on.push.branches, ["main"]);
  assert.deepEqual(workflow.on.push.paths, [".github/workflows/sync-r2-release.yml"]);
  assert.equal(workflow.permissions.contents, "read");
  assert.match(workflow.concurrency.group, /r2-release-/);
  const jobs = Object.values(workflow.jobs);
  assert.equal(jobs.length, 1);
  const job = jobs[0];
  assert.equal(job["runs-on"], "ubuntu-latest");
  assert.equal(job["timeout-minutes"], 60);
  assert.match(job.if, /draft == false/);
  assert.ok(job.steps.some((step) => step.name === "Validate Cloudflare credentials"));
});

test("R2 mirrors exactly the core installers and optional complete legacy extension set", () => {
  const workflow = yaml.load(fs.readFileSync(file, "utf8"));
  const steps = Object.values(workflow.jobs)[0].steps;
  const select = steps.find((step) => step.name === "Download exact whitelist from GitHub Release").run;
  const upload = steps.find((step) => step.name === "Upload and verify R2 objects").run;
  assert.match(select, /Nowen-Note-\$version-setup\.exe/);
  assert.match(select, /Nowen-Note-\$version-arm64\.dmg/);
  assert.match(select, /Nowen-Note-\$version-x64\.dmg/);
  assert.match(select, /Nowen-Note-\$version-x86_64\.AppImage/);
  assert.match(select, /Nowen-Note-\$version-amd64\.deb/);
  assert.match(select, /Nowen-Note-\$version\.apk/);
  assert.match(select, /nowen-note-\$version-fpk-r1\.fpk/);
  assert.match(select, /nowen-clipper-/);
  assert.match(select, /edge/);
  assert.match(select, /firefox/);
  assert.match(select, /seven or ten unique files/);
  assert.doesNotMatch(select, /PLACEHOLDER|unused/);
  assert.match(select, /Incomplete legacy Clipper ZIP set/);
  assert.doesNotMatch(select, /--pattern '\*'/);
  assert.doesNotMatch(select, /Nowen-Note-Lite-\$version/);
  assert.doesNotMatch(select, /Nowen-Note-\$version\.aab/);
  assert.doesNotMatch(select, /io\.nowen\.note/);
  assert.match(select, /300000000/);
  assert.match(select, /SHA256SUMS/);
  assert.match(select, /sha256sum/);
  assert.match(upload, /nowen-releases/);
  assert.match(upload, /data-binary/);
  assert.match(upload, /md5sum/);
  assert.match(upload, /R2 remote size\/ETag mismatch/);
  assert.match(upload, /download\.nowen\.cn/);
  assert.match(upload, /manifest\.json/);
  assert.match(upload, /Publish the manifest LAST/);
  assert.match(upload, /manifest-verified\.json/);
});

test("R2 workflow is invoked from formal release publisher without blocking GitHub assets", () => {
  const publication = yaml.load(fs.readFileSync(publishFile, "utf8"));
  assert.deepEqual(publication.jobs["r2-downloads"].needs, ["verify", "github"]);
  assert.equal(publication.jobs["r2-downloads"].uses, "./.github/workflows/sync-r2-release.yml");
  assert.ok(publication.jobs["r2-downloads"].with.tag.includes("inputs.version"));
  assert.equal(publication.jobs["r2-downloads"].secrets, "inherit");
  const verify = publication.jobs.verify;
  const r2 = verify.steps.find((step) => step.id === "r2");
  assert.equal(verify.outputs.r2_downloads, "${{ steps.r2.outputs.enabled }}");
  assert.match(r2.run, /contains\(\["windows", "macos", "linux", "android", "fpk"\]\)/);
  assert.match(r2.run, /verified-release\.json/);
  assert.match(publication.jobs["r2-downloads"].if, /needs\.verify\.outputs\.r2_downloads == 'true'/);
  assert.doesNotMatch(publication.jobs["r2-hot-update"].if, /r2_downloads/);
  assert.equal(publication.jobs.github.environment, "release-github");
});

test("Actual workflow selects seven or ten exact assets, rejects partial and duplicate ZIPs", () => {
  const workflow = yaml.load(fs.readFileSync(file, "utf8"));
  const step = workflow.jobs.publish.steps.find(s => s.name === "Download exact whitelist from GitHub Release");
  const select = step.run.split("while IFS= read -r name; do")[0];
  const app = ["setup.exe","arm64.dmg","x64.dmg","x86_64.AppImage","amd64.deb"].map(s => "Nowen-Note-1.6.7-"+s)
    .concat("Nowen-Note-1.6.7.apk","nowen-note-1.6.7.fpk");
  const zip = ["nowen-clipper-0.5.0-edge.zip","nowen-clipper-0.5.0-firefox.zip","nowen-clipper-0.5.0.zip"];
  for (const [assets, expected, ok] of [
    [app, app, true],
    [app.concat(zip), app.concat(zip), true],
    [app.concat("nowen-note-1.6.7-fpk-r1.fpk"), app.slice(0,-1).concat("nowen-note-1.6.7-fpk-r1.fpk"), true],
    [app.concat(zip[0]), [], false],
    [app.concat(zip,zip[0]), [], false],
    [app.slice(0,-1), [], false]
  ]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),"nowen-r2-contract-"));
    try {
      fs.writeFileSync(path.join(dir,"fixture.json"),JSON.stringify({draft:false,prerelease:false,assets:assets.map(name => ({name,size:1}))}));
      const res=spawnSync("bash",["-c","gh(){ cat fixture.json; }\n"+select],{cwd:dir,env:{...process.env,TAG:"v1.6.7",GITHUB_REPOSITORY:"fixture/repo"},encoding:"utf8"});
      assert.equal(res.status===0,ok,res.stderr+"\n"+res.stdout);
      if(ok) assert.deepEqual(fs.readFileSync(path.join(dir,"selected.txt"),"utf8").trim().split("\n"),expected);
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  }
});
