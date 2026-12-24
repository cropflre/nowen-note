// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/toast", () => ({
  toast: { error: vi.fn() },
}));

import {
  acquireAttachmentRenderUrl,
  extractAttachmentId,
  getAttachmentRenderSource,
  requiresVerifiedAttachmentAccess,
  getPersistentAttachmentUrl,
  mergeSignedAttachmentUrl,
  previewProxyUrl,
  registerAttachmentAccessUrls,
  registerNativeAttachmentUrl,
  registerOfflineAttachmentBlob,
  rememberAttachmentApiOrigin,
  resetAttachmentAccessStateForTests,
  resolveAttachmentAccessUrl,
  setNativeAttachmentResolver,
  subscribeAttachmentAccess,
  unregisterOfflineAttachmentObjectUrl,
} from "@/lib/noteAttachmentAccessBridge";

const ATTACHMENT_ID = "123e4567-e89b-42d3-a456-426614174216";

describe("noteAttachmentAccessBridge", () => {
  beforeEach(() => {
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:https://notes.example.com/default"),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
    resetAttachmentAccessStateForTests();
    window.history.replaceState({}, "", "/note/test");
  });

  it("defers bare private attachments until access is verified", () => {
    const id = "5bc403c1-2c1f-4541-ba2a-c8e9ab1b5fbd";
    expect(requiresVerifiedAttachmentAccess(`/api/attachments/${id}`)).toBe(true);
    expect(requiresVerifiedAttachmentAccess(`/api/attachments/${id}?inline=1`)).toBe(true);
    expect(requiresVerifiedAttachmentAccess(`/api/attachments/${id}?exp=123&sig=abc&scope=v2.scope`)).toBe(false);
    expect(requiresVerifiedAttachmentAccess(`/api/attachments/${id}?share=opaque`)).toBe(false);
    expect(requiresVerifiedAttachmentAccess("https://example.com/video.mp4")).toBe(false);
  });

  it("recognizes only canonical note attachment ids", () => {
    expect(extractAttachmentId(`https://files.example/api/attachments/${ATTACHMENT_ID}/image.png`)).toBe(ATTACHMENT_ID);
    expect(requiresVerifiedAttachmentAccess(`/api/attachments/${ATTACHMENT_ID}/image.png`)).toBe(true);
    expect(getPersistentAttachmentUrl(`https://files.example/api/attachments/${ATTACHMENT_ID}/image.png?share=token`)).toBe(`/api/attachments/${ATTACHMENT_ID}`);
    expect(extractAttachmentId(`/api/attachments/${ATTACHMENT_ID}`)).toBe(ATTACHMENT_ID);
    expect(extractAttachmentId(`https://api.example.com/api/attachments/${ATTACHMENT_ID}?w=720`)).toBe(ATTACHMENT_ID);
    expect(extractAttachmentId("/api/task-attachments/123")).toBeNull();
    expect(extractAttachmentId("/api/attachments/not-a-uuid")).toBeNull();
  });

  it("keeps preview/download parameters and replaces stale access signatures", () => {
    rememberAttachmentApiOrigin("https://api.example.com/api/notes/note-1");
    const signed = `/api/attachments/${ATTACHMENT_ID}?exp=2000000000&sig=server-value&scope=v2.scope`;
    const merged = new URL(mergeSignedAttachmentUrl(
      `/api/attachments/${ATTACHMENT_ID}?download=1&w=720&exp=1&sig=old&scope=old`,
      signed,
    ));
    expect(merged.origin).toBe("https://api.example.com");
    expect(merged.searchParams.get("download")).toBe("1");
    expect(merged.searchParams.get("w")).toBe("720");
    expect(merged.searchParams.get("exp")).toBe("2000000000");
    expect(merged.searchParams.get("sig")).toBe("server-value");
    expect(merged.searchParams.get("scope")).toBe("v2.scope");
  });

  it("resolves a relative signature against the observed attachment API origin", () => {
    rememberAttachmentApiOrigin("https://notes-api.example.com/api/notes/note-1");
    const raw = `http://127.0.0.1:3001/api/attachments/${ATTACHMENT_ID}?w=240`;
    const signed = `/api/attachments/${ATTACHMENT_ID}?exp=2000000000&sig=server-value&scope=v2.scope`;
    const merged = new URL(mergeSignedAttachmentUrl(raw, signed));

    expect(merged.origin).toBe("https://notes-api.example.com");
    expect(merged.searchParams.get("w")).toBe("240");
  });

  it("does not let a later stale loopback request replace a trusted API origin", () => {
    expect(rememberAttachmentApiOrigin("https://notes.example.com/api/notes/note-1"))
      .toBe("https://notes.example.com");
    expect(rememberAttachmentApiOrigin(`http://127.0.0.1:3001/api/attachments/${ATTACHMENT_ID}`))
      .toBe("https://notes.example.com");
  });

  it("rebases an absolute loopback signed URL to the request origin", () => {
    const badSigned = `http://127.0.0.1:3001/api/attachments/${ATTACHMENT_ID}?exp=2000000000&sig=server-value&scope=v2.scope`;
    const accessEndpoint = "https://notes.example.com/api/attachments/access/urls?noteId=note-1";

    expect(registerAttachmentAccessUrls({ [ATTACHMENT_ID]: badSigned }, accessEndpoint)).toBe(1);

    const resolved = new URL(resolveAttachmentAccessUrl(
      `http://127.0.0.1:3001/api/attachments/${ATTACHMENT_ID}?w=640`,
    ));
    expect(resolved.origin).toBe("https://notes.example.com");
    expect(resolved.pathname).toBe(`/api/attachments/${ATTACHMENT_ID}`);
    expect(resolved.searchParams.get("w")).toBe("640");
    expect(resolved.searchParams.get("sig")).toBe("server-value");
  });

  it("repairs a legacy loopback attachment URL before the signature map is ready", () => {
    rememberAttachmentApiOrigin("https://notes.example.com/api/notes/note-1");
    const resolved = new URL(resolveAttachmentAccessUrl(
      `http://127.0.0.1:3001/api/attachments/${ATTACHMENT_ID}?w=320`,
    ));

    expect(resolved.origin).toBe("https://notes.example.com");
    expect(resolved.searchParams.get("w")).toBe("320");
  });

  it("resolves image, media and download requests from the same access map", () => {
    const signed = `/api/attachments/${ATTACHMENT_ID}?exp=2000000000&sig=server-value&scope=v2.scope`;
    expect(registerAttachmentAccessUrls(
      { [ATTACHMENT_ID]: signed },
      "https://api.example.com/api/attachments/access/urls?noteId=note-1",
    )).toBe(1);

    const imageUrl = new URL(resolveAttachmentAccessUrl(`/api/attachments/${ATTACHMENT_ID}?w=320`));
    expect(imageUrl.origin).toBe("https://api.example.com");
    expect(imageUrl.searchParams.get("w")).toBe("320");
    expect(imageUrl.searchParams.get("sig")).toBe("server-value");

    const downloadUrl = new URL(resolveAttachmentAccessUrl(`/api/attachments/${ATTACHMENT_ID}?download=1`));
    expect(downloadUrl.searchParams.get("download")).toBe("1");
    expect(downloadUrl.searchParams.get("sig")).toBe("server-value");
  });

  it("ignores malformed access maps", () => {
    expect(registerAttachmentAccessUrls({
      "not-a-uuid": "https://api.example.com/api/attachments/not-a-uuid?sig=x",
      [ATTACHMENT_ID]: `/api/attachments/${ATTACHMENT_ID}`,
    })).toBe(0);
  });

  it("keeps an offline render URL alive until the mounted consumer releases it", () => {
    const revokeObjectUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:https://notes.example.com/offline-a");
    const signed = `/api/attachments/${ATTACHMENT_ID}?exp=2000000000&sig=server-value&scope=v2.scope`;
    registerAttachmentAccessUrls({ [ATTACHMENT_ID]: signed }, "https://notes.example.com/api/notes/note-1");
    const objectUrl = registerOfflineAttachmentBlob(ATTACHMENT_ID, new Blob(["image"]));
    const release = acquireAttachmentRenderUrl(objectUrl!);

    unregisterOfflineAttachmentObjectUrl(ATTACHMENT_ID);

    expect(resolveAttachmentAccessUrl(`/api/attachments/${ATTACHMENT_ID}`)).toContain("sig=server-value");
    expect(revokeObjectUrl).not.toHaveBeenCalledWith(objectUrl);

    release();
    expect(revokeObjectUrl).toHaveBeenCalledWith(objectUrl);
  });

  it("publishes a replacement object URL before revoking the leased previous URL", () => {
    const createObjectUrl = vi.spyOn(URL, "createObjectURL")
      .mockReturnValueOnce("blob:https://notes.example.com/offline-old")
      .mockReturnValueOnce("blob:https://notes.example.com/offline-new");
    const revokeObjectUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const oldUrl = registerOfflineAttachmentBlob(ATTACHMENT_ID, new Blob(["old"]))!;
    const releaseOldUrl = acquireAttachmentRenderUrl(oldUrl);

    const newUrl = registerOfflineAttachmentBlob(ATTACHMENT_ID, new Blob(["replacement-image"]))!;

    expect(createObjectUrl).toHaveBeenCalledTimes(2);
    expect(resolveAttachmentAccessUrl(`/api/attachments/${ATTACHMENT_ID}`)).toBe(newUrl);
    expect(revokeObjectUrl).not.toHaveBeenCalledWith(oldUrl);

    releaseOldUrl();
    expect(revokeObjectUrl).toHaveBeenCalledWith(oldUrl);
  });

  it("recovers persistent identity from both active and retired object URLs", () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:https://notes.example.com/offline-a");
    const objectUrl = registerOfflineAttachmentBlob(ATTACHMENT_ID, new Blob(["image"]))!;

    expect(getPersistentAttachmentUrl(objectUrl)).toBe(`/api/attachments/${ATTACHMENT_ID}`);
    unregisterOfflineAttachmentObjectUrl(ATTACHMENT_ID);
    expect(getPersistentAttachmentUrl(objectUrl)).toBe(`/api/attachments/${ATTACHMENT_ID}`);
  });

  it("reports render-source diagnostics without exposing note content", () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:https://notes.example.com/offline-a");
    registerOfflineAttachmentBlob(ATTACHMENT_ID, new Blob(["image"]));

    expect(getAttachmentRenderSource(`/api/attachments/${ATTACHMENT_ID}`)).toMatchObject({
      attachmentId: ATTACHMENT_ID,
      persistentSrc: `/api/attachments/${ATTACHMENT_ID}`,
      resolvedSrc: "blob:https://notes.example.com/offline-a",
      offlineObjectUrlHit: true,
      signedUrlPresent: false,
    });
  });

  it("手机本机文件的地址不需要服务器签名，读不出来时也不会改走服务器代理", () => {
    const local = `https://localhost/_capacitor_file_/data/user/0/com.nowen.note/files/attachments/2d0f97ea2fe2242c/${ATTACHMENT_ID}`;
    expect(extractAttachmentId(local)).toBe(ATTACHMENT_ID);
    expect(requiresVerifiedAttachmentAccess(local)).toBe(false);
    expect(previewProxyUrl(local)).toBeNull();
    // 别的设备写进正文的旧本机路径，在这里仍换成稳定地址并要求签名。
    expect(resolveAttachmentAccessUrl(local)).toBe(`/api/attachments/${ATTACHMENT_ID}`);
    expect(requiresVerifiedAttachmentAccess(resolveAttachmentAccessUrl(local))).toBe(true);
  });

  it("DCC-003: 手机续期不清空本机附件地址，退出登录才清空", () => {
    const local = "https://localhost/_capacitor_file_/photo";
    registerNativeAttachmentUrl(ATTACHMENT_ID, local);
    window.dispatchEvent(new CustomEvent("nowen:token-changed", { detail: { authenticated: true } }));
    expect(resolveAttachmentAccessUrl(`/api/attachments/${ATTACHMENT_ID}`)).toBe(local);
    window.dispatchEvent(new CustomEvent("nowen:token-changed", { detail: { authenticated: false } }));
    expect(resolveAttachmentAccessUrl(`/api/attachments/${ATTACHMENT_ID}`)).not.toBe(local);
  });

  it("DCC-003: 显示到还没准备好的附件时单独准备一次，好了通知界面；没人在等的不打扰界面", () => {
    const prepare = vi.fn();
    setNativeAttachmentResolver(prepare);
    const changed = vi.fn();
    const unsubscribe = subscribeAttachmentAccess(changed);
    const stable = `/api/attachments/${ATTACHMENT_ID}`;
    expect(resolveAttachmentAccessUrl(stable)).toBe(stable);
    resolveAttachmentAccessUrl(stable);
    expect(prepare.mock.calls).toEqual([[ATTACHMENT_ID]]);

    registerNativeAttachmentUrl("223e4567-e89b-42d3-a456-426614174216", "https://localhost/_capacitor_file_/other");
    expect(changed).not.toHaveBeenCalled();
    registerNativeAttachmentUrl(ATTACHMENT_ID, "https://localhost/_capacitor_file_/photo");
    expect(changed).toHaveBeenCalledOnce();
    expect(resolveAttachmentAccessUrl(stable)).toBe("https://localhost/_capacitor_file_/photo");
    unsubscribe();
  });
});
