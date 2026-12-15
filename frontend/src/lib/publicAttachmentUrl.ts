import { normalizePublicWebOrigin } from "@/lib/publicWebOrigin";

export interface PublicAttachmentUrlOptions {
  filePublicOrigin?: string | null;
  publicWebOrigin?: string | null;
}

export interface PublicAttachmentOriginResolution {
  origin: string;
  source: "file" | "public-web" | "current";
}

export function resolvePublicAttachmentOrigin(
  options: PublicAttachmentUrlOptions = {},
): PublicAttachmentOriginResolution {
  const fileOrigin = normalizePublicWebOrigin(options.filePublicOrigin);
  if (fileOrigin) return { origin: fileOrigin, source: "file" };

  // The server issuing /api/f/ links cannot see the frontend's Vite origin or WebView URL.
  const webOrigin = normalizePublicWebOrigin(options.publicWebOrigin);
  if (webOrigin) return { origin: webOrigin, source: "public-web" };

  return { origin: "", source: "current" };
}
