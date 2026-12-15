// @vitest-environment jsdom
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { installNoteAttachmentAccessBridge, registerAttachmentAccessUrls, resetAttachmentAccessStateForTests } from "../noteAttachmentAccessBridge";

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
  resetAttachmentAccessStateForTests();
  registerAttachmentAccessUrls({ [id]: signed });
});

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
