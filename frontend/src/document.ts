import { loadDocumentCopy, mountDocument, type DocumentBridge } from "./lib/documentEditor";
import type { BinaryBridge } from "./lib/binaryDocument";
import "./document.css";

async function openFile(bridge: DocumentBridge | BinaryBridge) {
  const file = await bridge.read();
  document.documentElement.lang = file.locale;
  if ("kind" in file) {
    const { mountBinaryDocument } = await import("./lib/binaryDocument");
    return mountBinaryDocument(bridge as BinaryBridge, file);
  }
  return mountDocument(bridge as DocumentBridge, file);
}

const bridge = (window as Window & { nowenDocument?: DocumentBridge | BinaryBridge }).nowenDocument;
if (bridge) {
  document.documentElement.lang = navigator.language;
  openFile(bridge).catch(async () => {
    const copy = await loadDocumentCopy(document.documentElement.lang).catch(() => null);
    document.body.textContent = copy?.local.readFailed ?? "Unable to read the file";
  });
}
