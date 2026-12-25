import { describe, expect, it } from "vitest";

import { BlockPatchRequestError } from "@/lib/blockPatchApi";
import {
  resolveTiptapBlockPatchEnabled,
  shouldRetryTiptapBlockPatch,
} from "@/lib/tiptapBlockPatchRuntime";

const base = {
  editable: true,
  isGuest: false,
  presentationMode: false,
  contentFormat: "tiptap-json",
} as const;

describe("Tiptap Block Patch rollout", () => {
  it("defaults to optimized modes and supports explicit session overrides", () => {
    expect(resolveTiptapBlockPatchEnabled({ ...base, mode: "normal" })).toBe(false);
    expect(resolveTiptapBlockPatchEnabled({ ...base, mode: "viewport-optimized" })).toBe(true);
    expect(resolveTiptapBlockPatchEnabled({ ...base, mode: "lightweight-edit" })).toBe(true);
    expect(resolveTiptapBlockPatchEnabled({ ...base, mode: "normal", override: "on" })).toBe(true);
    expect(resolveTiptapBlockPatchEnabled({ ...base, mode: "lightweight-edit", override: "off" })).toBe(false);
  });

  it("never enables writes for guests, presentations or non-Tiptap documents", () => {
    expect(resolveTiptapBlockPatchEnabled({ ...base, mode: "lightweight-edit", isGuest: true })).toBe(false);
    expect(resolveTiptapBlockPatchEnabled({ ...base, mode: "lightweight-edit", presentationMode: true })).toBe(false);
    expect(resolveTiptapBlockPatchEnabled({ ...base, mode: "lightweight-edit", contentFormat: "markdown" })).toBe(false);
  });

  it("asks again only when the answer was lost", () => {
    const refused = (code: string) => Object.assign(new BlockPatchRequestError(code), { code });
    expect(shouldRetryTiptapBlockPatch(refused("BLOCK_PATCH_TIMEOUT"))).toBe(true);
    expect(shouldRetryTiptapBlockPatch(new TypeError("Failed to fetch"))).toBe(true);
    for (const code of ["BLOCK_FORMAT_UNSUPPORTED", "INVALID_BLOCK_NODE", "LIST_MOVE_INVALID", "VERSION_CONFLICT"]) {
      expect(shouldRetryTiptapBlockPatch(refused(code))).toBe(false);
    }
  });
});
