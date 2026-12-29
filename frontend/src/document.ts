import { loadDocumentCopy, mountDocument, type DocumentBridge } from "./lib/documentEditor";
import type { BinaryBridge } from "./lib/binaryDocument";
import type { ExtendedBridge, ExtendedFileSnapshot } from "./lib/extendedDocumentViewer";
import { applyViewerTheme, isExtendedPreviewFormat } from "./lib/documentAdapter";
import "./document.css";

function renderLoadingSkeleton() {
  document.body.innerHTML = `
    <div class="doc-skeleton" role="status" aria-busy="true">
      <div class="doc-skeleton-line" style="width:45%;height:20px"></div>
      <div class="doc-skeleton-line" style="width:92%"></div>
      <div class="doc-skeleton-line" style="width:84%"></div>
      <div class="doc-skeleton-line" style="width:68%"></div>
    </div>`;
}

async function openFile(bridge: DocumentBridge | BinaryBridge | ExtendedBridge) {
  renderLoadingSkeleton();
  const file = await bridge.read();
  document.documentElement.lang = file.locale;
  if (file.preferences?.theme) {
    applyViewerTheme(file.preferences.theme);
  }
  if ("kind" in file) {
    if (isExtendedPreviewFormat(file.kind)) {
      const { mountExtendedDocument } = await import("./lib/extendedDocumentViewer");
      return mountExtendedDocument(bridge as ExtendedBridge, file as ExtendedFileSnapshot);
    }
    const { mountBinaryDocument } = await import("./lib/binaryDocument");
    return mountBinaryDocument(bridge as BinaryBridge, file as Parameters<typeof mountBinaryDocument>[1]);
  }
  return mountDocument(bridge as DocumentBridge, file);
}

const bridge = (window as Window & { nowenDocument?: DocumentBridge | BinaryBridge | ExtendedBridge }).nowenDocument;
if (bridge) {
  document.documentElement.lang = navigator.language;
  openFile(bridge).catch(async () => {
    const copy = await loadDocumentCopy(document.documentElement.lang).catch(() => null);
    document.body.innerHTML = `<div class="doc-center-card" role="alert"></div>`;
    document.body.querySelector(".doc-center-card")!.textContent = copy?.local.readFailed ?? "Unable to read the file";
  });
}
