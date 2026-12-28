import { mountDocument, type DocumentBridge } from "./lib/documentEditor";
import "./document.css";

const bridge = (window as Window & { nowenDocument?: DocumentBridge }).nowenDocument;
if (bridge) {
  mountDocument(bridge).catch(() => {
    document.body.textContent = "无法读取文件 / Unable to read the file";
  });
}
