import { loadDocumentCopy, mountDocument, type DocumentBridge } from "./lib/documentEditor";
import "./document.css";

const bridge = (window as Window & { nowenDocument?: DocumentBridge }).nowenDocument;
if (bridge) {
  document.documentElement.lang = navigator.language;
  mountDocument(bridge).catch(async () => {
    const copy = await loadDocumentCopy(document.documentElement.lang).catch(() => null);
    document.body.textContent = copy?.local.readFailed ?? "Unable to read the file";
  });
}
