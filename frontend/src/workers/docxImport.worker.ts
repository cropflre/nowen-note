import { parseDocxArrayBuffer } from "../lib/docxImportParser";

interface ParseRequest {
  type: "parse";
  requestId: string;
  fileName: string;
  originalBytes: number;
  buffer: ArrayBuffer;
}

function post(message: unknown, transfers?: Transferable[]): void {
  (self as unknown as { postMessage: (value: unknown, transfer?: Transferable[]) => void })
    .postMessage(message, transfers);
}

async function handleParse(request: ParseRequest): Promise<void> {
  const parsed = await parseDocxArrayBuffer(
    request.buffer,
    request.originalBytes,
    (update) => {
      post({
        type: "progress",
        requestId: request.requestId,
        ...update,
      });
    },
  );
  const transfers = parsed.images.map((image) => image.buffer as Transferable);
  post({
    type: "result",
    requestId: request.requestId,
    html: parsed.html,
    images: parsed.images,
    archiveStats: parsed.archiveStats,
    mammothWarnings: parsed.mammothWarnings,
    parseDurationMs: parsed.parseDurationMs,
  }, transfers);
}

(self as unknown as { onmessage: ((event: MessageEvent<ParseRequest>) => void) | null }).onmessage = (event) => {
  const request = event.data;
  if (!request || request.type !== "parse") return;
  void handleParse(request).catch((error: unknown) => {
    const value = error as { code?: string; message?: string; archiveStats?: unknown };
    post({
      type: "error",
      requestId: request.requestId,
      code: value?.code || "DOCX_PARSE_FAILED",
      message: value?.message || "Word 文档解析失败",
      archiveStats: value?.archiveStats,
    });
  });
};
