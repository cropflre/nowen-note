import React, { Suspense, useEffect, useState } from "react";

import {
  HTML_ATTACHMENT_CONVERT_EVENT,
  type HtmlAttachmentConvertRequestDetail,
} from "@/lib/htmlAttachmentConvertEvents";

const LazyHtmlAttachmentConvertDialog = React.lazy(() => import("./HtmlAttachmentConvertDialog"));

/**
 * 常驻的 HTML 附件转笔记入口：附件抽屉、编辑器菜单与知识树菜单都只派发事件，
 * 由这里统一打开向导，避免在多层编辑器组件之间逐级传递回调。
 */
export default function HtmlAttachmentConvertHost() {
  const [request, setRequest] = useState<(HtmlAttachmentConvertRequestDetail & { key: number }) | null>(null);

  useEffect(() => {
    const onRequest = (event: Event) => {
      const detail = (event as CustomEvent<HtmlAttachmentConvertRequestDetail>).detail;
      if (!detail?.noteId) return;
      setRequest({ ...detail, key: Date.now() });
    };
    window.addEventListener(HTML_ATTACHMENT_CONVERT_EVENT, onRequest);
    return () => window.removeEventListener(HTML_ATTACHMENT_CONVERT_EVENT, onRequest);
  }, []);

  if (!request) return null;
  return (
    <Suspense fallback={null}>
      <LazyHtmlAttachmentConvertDialog
        key={request.key}
        noteId={request.noteId}
        initialAttachmentId={request.attachmentId}
        initialFilename={request.filename}
        onClose={() => setRequest(null)}
      />
    </Suspense>
  );
}
