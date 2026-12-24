// Canonical business-module dictionaries; legacy aggregate JSON files are generated compatibility outputs.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const dir = fileURLToPath(new URL("../frontend/src/i18n/locales/", import.meta.url));
const langs = ["zh-CN", "zh-TW", "en", "ja", "ko"];
const domains = {
  core: "common auth sidebar noteList language boot coreUiI18n auditI18n note tags theme appearance fonts searchReplace slash",
  editor: "editor tiptap editorTabs markdown markdownPluginMenu richText editorExperience editorError editorOps editorToolbar editorExtra editorActions codeToolbar codeBlockFormatting typography cjkTypography emojiPicker noteLink noteSplit comments noteSummaryCard htmlNoteFormat diagram mindMap mindMapAppearanceUi mindMapCardI18n",
  tasks: "tasks habits calendar holidayCalendar diary journal dailyRecords taskComposer taskRemoval taskDigest taskTransfer taskUiAudit taskDescriptionEditor editorTaskAudit calendarExportTarget automation",
  ai: "ai aiChat aiChatUi aiChatTask aiCollaboration aiMemory remainingAiUi aiBinaryI18n agent assetAI",
  settings: "settings securitySettings userManagement preferences shortcutsSettings shortcutUi stats diagnostics logs about whatsNew versions tokens ecosystem authorStoryUi skinUi",
  sync: "dataManager desktopSafety server serverConnection folderSync folderSyncUi mobileSync mobileSyncState unsentEdits failedUploads syncBadge syncSettingsTab desktopSyncPanel conflictCenter treeConflict offlineAvailability webdav encryptedUi encryptedBlock encryptedCreate encryptedNote encryptedDecryption encryptedConversion migration",
  imports: "urlImport miCloud oppoCloud iCloud youdao youdaoImport wechatAssistant wechatCapture wechatImportUi importKnownUi yuqueFileImport wordEditorUi sheetEditorUi pptEditor xlsxPreview obsidianUi roundTripReviewUi importBatchUi importShareUi systemTransferUi noteTransfer",
  sharing: "share shareUi shareManagementUi sharedReader publicNotebook notebookPermissions workspaceSwitcher workspaceManagement workspaceMembers workspaceLayout knowledgeTreeMenu knowledgeTreePermissions knowledgeTreeUi issues commentCenter notificationCenter",
  platform: "platformUi updateUi download quickNote mobileAccount mobileLite androidFiles mobileSearch fullscreenViewerUi attachmentDetail attachmentUi mediaSheet noteImageExportUi htmlAttachmentPreview htmlAttachmentNotes voice",
  extensions: "plugins pluginApps extensionCenter extensionSettings builtinModules clipper personalStudioUi htmlPlayground noteTemplatePicker",
  "settings-details": "settingsNav aiSettingsI18n embeddingSettingsI18n",
  mcp: "mcpConnect",
  finance: "finance",
  novel: "novelStudio",
};
const deferred = new Set(["finance", "novel", "settings-details", "mcp"]);
const protocolPaths = ["editorError.runtimeDescription", "editorError.runtimeHint", "editorError.invalidDescription", "editorError.invalidHintPrefix", "editorError.invalidHintSuffix", ...["rate_limit","auth","client","provider","timeout","config","storage","other"].map(code=>"embeddingSettingsI18n.example_"+code)];
const sharedPaths = ["finance.category.asset.collection", "finance.subscriptions.due.today", "novelStudio.title", "novelStudio.writer.adjust", "novelStudio.state.location", "novelStudio.project.export"];
const rootToDomain = new Map();
for(const [domain, roots] of Object.entries(domains)) for(const root of roots.split(" ")) {
  if (rootToDomain.has(root) && rootToDomain.get(root) !== domain) throw Error("Ambiguous namespace: " + root);
  rootToDomain.set(root,domain);
}
const modules = [...Object.keys(domains), "library"];
const read = p => JSON.parse(fs.readFileSync(p,"utf8"));
const emit = (p,o) => fs.writeFileSync(p,JSON.stringify(o,null,2)+"\n");
const sorted = o => Object.fromEntries(Object.entries(o).sort(([a],[b])=>a.localeCompare(b)));
function split(all) {
  const result=Object.fromEntries(modules.map(m=>[m,{}]));
  for (const [key,value] of Object.entries(all)) result[rootToDomain.get(key)??"library"][key]=value;
  return result;
}
function combine(parts) {
  const all={};
  for(const part of parts) for(const [key,value] of Object.entries(part)) {
    if(Object.hasOwn(all,key)) throw Error("Duplicate module namespace: "+key);
    all[key]=value;
  }
  return all;
}
function subset(all, paths = sharedPaths) {
  const output={};
  for(const key of paths) {
    const parts=key.split(".");let src=all,dst=output;
    for(const part of parts.slice(0,-1)){src=src[part];dst=dst[part]??={};}
    const leaf=parts.at(-1);assert.equal(typeof src[leaf],"string",key);dst[leaf]=src[leaf];
  }
  return output;
}
const fromLegacy=process.argv.includes("--from-legacy");
const generate=process.argv.includes("--generate")||fromLegacy;
for(const lang of langs){
  const legacy=path.join(dir,lang+".json"), folder=path.join(dir,lang);
  if(fromLegacy) {
    fs.mkdirSync(folder,{recursive:true});
    const parts=split(read(legacy));for(const [module,part] of Object.entries(parts))emit(path.join(folder,module+".json"),part);
  }
  const parts=modules.map(m=>read(path.join(folder,m+".json")));
  const combined=combine(parts);
  const expected=split(combined);
  for(let i=0;i<modules.length;i++) assert.deepEqual(parts[i],expected[modules[i]],lang+"/"+modules[i]+" namespace ownership");
  const shared=subset(combined), sharedFile=path.join(folder,"feature-shared.json");
  if(lang==="zh-CN"){const protocol=subset(combined,protocolPaths), file=path.join(folder,"protocol.json");if(generate)emit(file,protocol);assert.deepEqual(read(file),protocol,"Chinese fixed diagnostic messages are stale");}
  const imports=modules.filter(m=>!deferred.has(m)).map(m=>`import ${m} from "./${m}.json";`);
  const pack=imports.join("\n")+"\nimport shared from \"./feature-shared.json\";\nexport default { "+modules.filter(m=>!deferred.has(m)).map(m=>"..."+m).join(", ")+", ...shared };\n";
  if(generate){
    emit(sharedFile,shared);
    // Keep original document ordering for existing repository tests and minimize diff churn.
    const old=read(legacy),ordered={};for(const k of Object.keys(old))if(Object.hasOwn(combined,k))ordered[k]=combined[k];
    for(const k of Object.keys(combined))if(!Object.hasOwn(ordered,k))ordered[k]=combined[k];
    if(!fromLegacy)emit(legacy,ordered);
    fs.writeFileSync(path.join(folder,"pack.ts"),pack);
  }
  assert.deepEqual(sorted(combined),sorted(read(legacy)),lang+" aggregate is stale; run npm run i18n:generate");
  assert.deepEqual(read(sharedFile),shared,lang+" shared copy is stale");
  assert.equal(fs.readFileSync(path.join(folder,"pack.ts"),"utf8"),pack,lang+" pack is stale");
}
// Deferred feature keys may only escape their feature boundary via the explicit shared subset.
const sourceRoot=path.resolve(dir,"../..");
function scan(folder){
  for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
    if(entry.name==="i18n"||entry.name==="__tests__"||/\.(test|spec)\./.test(entry.name))continue;
    const file=path.join(folder,entry.name);
    if(entry.isDirectory()){scan(file);continue;}
    if(!/\.tsx?$/.test(file))continue;
    const normalized=file.replaceAll(path.sep,"/");
    for(const match of fs.readFileSync(file,"utf8").matchAll(/["'`]((?:finance|novelStudio|settingsNav|aiSettingsI18n|embeddingSettingsI18n|mcpConnect)\.[a-zA-Z0-9_.-]+)["'`]/g)){
      const key=match[1];
      if((key.startsWith("finance.")&&normalized.includes("/features/finance/"))||(key.startsWith("novelStudio.")&&normalized.includes("/components/novel-studio/")))continue;
      if(key.startsWith("mcpConnect.")&&/\/(?:McpQuickConnect|TokenManagement|McpOAuthConsent)\.tsx$/.test(normalized))continue;
      if(/^(?:settingsNav|aiSettingsI18n|embeddingSettingsI18n)\./.test(key)&&/\/(?:SettingsModal|SettingsNavSidebar|AISettingsPanel|AISettingsReliabilityShell|EmbeddingSettingsPanel|EmbeddingIndexFailureDetails)\.tsx$/.test(normalized))continue;
      assert(sharedPaths.includes(key),`Deferred key ${key} is used outside its loaded module in ${normalized}; declare it in sharedPaths.`);
    }
  }
}
scan(sourceRoot);
console.log("Five languages: canonical business modules, compatibility aggregates, shared feature keys and pack indexes match.");
