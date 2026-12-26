import React from "react";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import { appI18nReady } from "../src/i18n";
import AttachmentPreview from "../src/components/attachmentPreview/AttachmentPreview";

void appI18nReady.then(() => createRoot(document.getElementById("root")!).render(
  <main className="mx-auto max-w-4xl p-3">
    <AttachmentPreview url="/fixture.xlsx" filename="预算.xlsx" mimeType="application/octet-stream" size={1024} />
  </main>,
));
