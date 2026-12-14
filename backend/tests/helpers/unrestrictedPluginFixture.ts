import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";

export type PluginFiles = Record<string, string | Buffer>;

export async function withOpenMode<T>(value: string | undefined, run: () => T | Promise<T>): Promise<T> {
  const previous = process.env.NOWEN_PLUGIN_OPEN_MODE;
  if (value === undefined) delete process.env.NOWEN_PLUGIN_OPEN_MODE; else process.env.NOWEN_PLUGIN_OPEN_MODE = value;
  try { return await run(); }
  finally { process.env.NOWEN_PLUGIN_OPEN_MODE = previous; }
}

export function v4Manifest(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, name: id, description: "API V4 test plugin", version: "1.0.0", apiVersion: 4, runtime: "unrestricted", entries: { server: "server/index.mjs" }, ...overrides };
}

export async function packPlugin(files: PluginFiles): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) zip.file(name, content);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

export function writePlugin(directory: string, files: PluginFiles): void {
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(directory, ...name.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}
