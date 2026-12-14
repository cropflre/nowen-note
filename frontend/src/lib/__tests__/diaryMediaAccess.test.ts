import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api";

const ID = "4f0c2b8a-5d61-4a4f-9f0e-2f3a1b6c7d8e";
const SIGNED = `/api/diary/attachments/${ID}?exp=1&sig=ab&scope=v2.x`;

const respond = (body: unknown) => vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
  new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }));

afterEach(() => {
  vi.restoreAllMocks();
  window.dispatchEvent(new CustomEvent("nowen:token-changed", { detail: { authenticated: false } }));
});

describe("说说附件签名地址", () => {
  it("时间线下发的地址用于展示，退出登录后丢弃", async () => {
    expect(api.diaryImages.urlFor(ID)).toMatch(new RegExp(`/api/diary/attachments/${ID}$`));
    respond({ items: [{ id: "d1", images: [ID], media: [], accessUrls: { [ID]: SIGNED } }], hasMore: false, nextCursor: null });
    await api.getDiaryTimeline();
    expect(api.diaryImages.urlFor(ID).endsWith(SIGNED)).toBe(true);
    window.dispatchEvent(new CustomEvent("nowen:token-changed", { detail: { authenticated: false } }));
    expect(api.diaryImages.urlFor(ID)).not.toContain("sig=");
  });

  it("草稿里的附件按 ID 换取签名地址", async () => {
    const fetchSpy = respond({ accessUrls: { [ID]: SIGNED } });
    await api.diaryImages.sign([ID]);
    expect(String(fetchSpy.mock.calls[0][0])).toContain("/diary/attachments/access-urls");
    expect(api.diaryImages.urlFor(ID).endsWith(SIGNED)).toBe(true);
    await api.diaryImages.sign([]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
