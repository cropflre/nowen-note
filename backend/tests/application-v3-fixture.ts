import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

export const exampleDirectory = fileURLToPath(new URL("../../examples/plugins/hello-nowen-app/", import.meta.url));
export const V3_GATES = ["NOWEN_EXTENSIONS_V21", "NOWEN_UI_EXTENSIONS", "NOWEN_UI_LAYOUT_EDITOR", "NOWEN_SANDBOXED_PLUGIN_UI", "NOWEN_EXTENSION_V3_CORE", "NOWEN_EXTENSION_V3_APP_PAGES"];
export async function examplePackage(id = "nowenlab.hello-app", extraPermissions: string[] = []) {
  const manifest = JSON.parse(fs.readFileSync(path.join(exampleDirectory, "manifest.json"), "utf8")); manifest.id = id;
  manifest.permissions.push(...extraPermissions);
  const zip = new JSZip(); zip.file("manifest.json", JSON.stringify(manifest));
  for (const file of Object.keys(manifest.contributes.uiAssets)) zip.file(file, fs.readFileSync(path.join(exampleDirectory, file)));
  return zip.generateAsync({ type: "nodebuffer" });
}
