// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { resolvePublicAttachmentOrigin } from "@/lib/publicAttachmentUrl";

describe("publicAttachmentUrl", () => {
  it("does not advertise a frontend-only build origin for links created by the server", () => {
    vi.stubEnv("VITE_PUBLIC_WEB_ORIGIN", "https://frontend.example");
    try {
      expect(resolvePublicAttachmentOrigin({ filePublicOrigin: "", publicWebOrigin: "" }))
        .toEqual({ origin: "", source: "current" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("prefers the dedicated file public origin", () => {
    expect(resolvePublicAttachmentOrigin({
      filePublicOrigin: "https://files.example.com",
      publicWebOrigin: "https://notes.example.com",
    })).toEqual({
      origin: "https://files.example.com",
      source: "file",
    });
  });

  it("falls back to the configured public web origin", () => {
    expect(resolvePublicAttachmentOrigin({
      filePublicOrigin: "",
      publicWebOrigin: "https://notes.example.com",
    })).toEqual({
      origin: "https://notes.example.com",
      source: "public-web",
    });
  });
});
