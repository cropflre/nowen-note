// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  getAttachmentRenderSource,
  installNoteAttachmentAccessBridge,
  invalidateStaleAttachmentAccessUrl,
  registerAttachmentAccessUrls,
  resetAttachmentAccessStateForTests,
} from "../noteAttachmentAccessBridge";
import { toast } from "@/lib/toast";

vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }));
const id = "123e4567-e89b-42d3-a456-426614174216";
const path = "/api/attachments/" + id;
const signed = window.location.origin + path + "?sig=verified&exp=2000000000&scope=v2.scope";
const transport = vi.fn();
beforeAll(() => {
  window.fetch = transport;
  installNoteAttachmentAccessBridge();
});
beforeEach(() => {
  transport.mockReset();
  vi.mocked(toast.error).mockReset();
  resetAttachmentAccessStateForTests();
  registerAttachmentAccessUrls({ [id]: signed });
});
afterEach(() => { vi.useRealTimers(); });

it("retries a blocked preview once through the signed proxy and preserves Range and inline", async () => {
  transport.mockRejectedValueOnce(new TypeError("CORS")).mockResolvedValueOnce(new Response("data"));
  const response = await window.fetch(path + "?inline=1", { headers: { Range: "bytes=0-3" } });
  expect(await response.text()).toBe("data");
  expect(transport).toHaveBeenCalledTimes(2);
  const retry = new URL(transport.mock.calls[1][0]);
  expect(retry.origin).toBe(window.location.origin);
  expect(retry.searchParams.get("proxy")).toBe("1");
  expect(retry.searchParams.get("sig")).toBe("verified");
  expect(retry.searchParams.get("inline")).toBe("1");
  expect(transport.mock.calls[1][1].headers.Range).toBe("bytes=0-3");
});

it("does not retry a Nowen denial, cancellation, explicit proxy, download or offline blob", async () => {
  transport.mockResolvedValueOnce(new Response(null, { status: 403 }));
  expect((await window.fetch(signed)).status).toBe(403);
  transport.mockRejectedValueOnce(new DOMException("cancel", "AbortError"));
  await expect(window.fetch(signed)).rejects.toThrow("cancel");
  transport.mockRejectedValue(new TypeError("failed"));
  for (const url of [signed + "&proxy=1", signed + "&download=1", "blob:https://server/offline"]) {
    await expect(window.fetch(url)).rejects.toThrow("failed");
  }
  expect(transport).toHaveBeenCalledTimes(5);
});

it("retries signed image and media elements at most once, keeping the canonical URL intact", () => {
  for (const tag of ["img", "video", "audio"]) {
    const el = document.createElement(tag) as HTMLImageElement | HTMLMediaElement;
    el.src = signed;
    document.body.append(el);
    el.dispatchEvent(new Event("error"));
    expect(new URL(el.src).searchParams.get("proxy")).toBe("1");
    const retry = el.src;
    el.dispatchEvent(new Event("error"));
    expect(el.src).toBe(retry);
    el.remove();
  }
});

it("evicts stale cached signatures on silent media=info 403 without popping a global toast", async () => {
  transport.mockResolvedValueOnce(
    new Response(
      JSON.stringify({ error: "附件所属笔记已变更，请刷新笔记后重试", code: "ATTACHMENT_NOTE_MISMATCH" }),
      { status: 403, headers: { "Content-Type": "application/json" } },
    ),
  );
  const response = await window.fetch(path + "?media=info");
  expect(response.status).toBe(403);
  await vi.waitFor(() => {
    expect(getAttachmentRenderSource(path).signedUrlPresent).toBe(false);
  });
  expect(toast.error).not.toHaveBeenCalled();
});

it("keeps valid preview signatures when download is forbidden, and pops toast on explicit denial", async () => {
  transport.mockResolvedValueOnce(
    new Response(
      JSON.stringify({ error: "当前分享不允许下载附件", code: "ATTACHMENT_DOWNLOAD_FORBIDDEN" }),
      { status: 403, headers: { "Content-Type": "application/json" } },
    ),
  );
  const response = await window.fetch(path + "?download=1");
  expect(response.status).toBe(403);
  await vi.waitFor(() => {
    expect(toast.error).toHaveBeenCalledWith("当前分享不允许下载附件");
  });
  expect(getAttachmentRenderSource(path).signedUrlPresent).toBe(true);
});

it("does not evict a newer signature when an older failed request finishes late", () => {
  const newer = window.location.origin + path + "?sig=newer-sig&exp=2000000000&scope=v2.scope";
  registerAttachmentAccessUrls({ [id]: newer });
  expect(invalidateStaleAttachmentAccessUrl(signed)).toBe(false);
  expect(getAttachmentRenderSource(path).signedUrlPresent).toBe(true);
  expect(invalidateStaleAttachmentAccessUrl(newer)).toBe(true);
  expect(getAttachmentRenderSource(path).signedUrlPresent).toBe(false);
});

it("keeps the signature when only the stored file is missing", async () => {
  transport.mockResolvedValue(Response.json({ error: "attachment file missing" }, { status: 404 }));
  expect((await window.fetch(path + "?media=info")).status).toBe(404);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(getAttachmentRenderSource(path).signedUrlPresent).toBe(true);
});

it("takes a new signature at once but does not accept the refused one again right away", () => {
  vi.useFakeTimers();
  expect(invalidateStaleAttachmentAccessUrl(signed)).toBe(true);
  registerAttachmentAccessUrls({ [id]: signed });
  expect(getAttachmentRenderSource(path).signedUrlPresent).toBe(false);
  registerAttachmentAccessUrls({ [id]: signed.replace("verified", "renewed") });
  expect(getAttachmentRenderSource(path).resolvedSrc).toContain("sig=renewed");

  expect(invalidateStaleAttachmentAccessUrl(signed.replace("verified", "renewed"))).toBe(true);
  vi.advanceTimersByTime(10_001);
  registerAttachmentAccessUrls({ [id]: signed.replace("verified", "renewed") });
  expect(getAttachmentRenderSource(path).signedUrlPresent).toBe(true);
});
