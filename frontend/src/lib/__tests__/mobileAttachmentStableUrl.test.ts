import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { installMobileLocalFirstBridge } from "@/lib/mobileLocalFirstBridge";
import { extractNativeAttachmentId, replaceNativeAttachmentUrls } from "@/lib/nativeAttachmentPath";
import {
  extractAttachmentId, getPersistentAttachmentUrl, registerAttachmentAccessUrls, registerNativeAttachmentUrl,
  resetAttachmentAccessStateForTests, resolveAttachmentAccessUrl,
} from "@/lib/noteAttachmentAccessBridge";
import { hasPersistentNoteAttachmentReference } from "@/lib/noteAttachmentAccessPriming";
import { parseMarkdownVideoLine } from "@/lib/markdownVideoSyntax";
import { rememberAttachmentLimit } from "@/lib/attachmentLimitMemory";
import { getBaseUrl } from "@/lib/api.impl";
import type { NativeDatabase } from "@/lib/nativeDatabase";
import type { NativeLocalRepository } from "@/lib/nativeLocalRepository";

// jsdom 的 Blob 没有 arrayBuffer。
vi.mock("@/lib/photoUploadMime", () => ({ resolvePhotoUploadMime: async (file: File) => file.type }));
vi.mock("@/lib/mobileLocalModuleBridge", () => ({ installMobileLocalModuleBridge: () => () => {} }));
vi.mock("@/lib/mobileLocalAdvancedTaskBridge", () => ({ installMobileLocalAdvancedTaskBridge: () => () => {} }));
vi.mock("@/lib/mobileLocalAttachmentFolderBridge", () => ({ installMobileLocalAttachmentFolderBridge: () => () => {} }));
vi.mock("@/lib/mobileLocalNoteRelationsBridge", () => ({ installMobileLocalNoteRelationsBridge: () => () => {} }));

const ID = "123e4567-e89b-42d3-a456-426614174216";
const APP_ID = "9F1C2D3E-1111-4222-8333-444455556666";
const android = `https://localhost/_capacitor_file_/data/user/0/com.nowen.note/files/attachments/0123456789abcdef/${ID}`;
const ios = `capacitor://localhost/_capacitor_file_/var/mobile/Containers/Data/Application/${APP_ID}/Documents/attachments/0123456789abcdef/${ID}`;
let restore: (() => void) | undefined;

function install(deviceOnly: boolean) {
  localStorage.setItem(deviceOnly ? "nowen-mobile-force-local-mode" : "nowen-token", deviceOnly ? "1" : "token");
  const local = (id: string) => `https://localhost/_capacitor_file_/files/attachments/0123456789abcdef/${id}`;
  const save = vi.fn(async (input: { id: string; filename: string; mimeType: string; blob: Blob }) =>
    ({ id: input.id, noteId: "note", filename: input.filename, mimeType: input.mimeType, size: input.blob.size, available: true }));
  const repository = {
    notes: { get: vi.fn(async (id: string) => ({ id })) },
    attachments: { save, resolveUrl: vi.fn(async (id: string) => { registerNativeAttachmentUrl(id, local(id)); return local(id); }) },
    getCachedAttachmentUrl: () => null,
  } as unknown as NativeLocalRepository;
  restore = installMobileLocalFirstBridge(repository, { query: async () => [], run: async () => ({ changes: 0 }) } as unknown as NativeDatabase, "user");
  return { save, local };
}

beforeEach(() => {
  localStorage.clear();
  resetAttachmentAccessStateForTests();
  Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } });
});
afterEach(() => { restore?.(); restore = undefined; vi.unstubAllGlobals(); Reflect.deleteProperty(window, "Capacitor"); });

describe("手机插入附件写进正文的地址", () => {
  it.each([false, true])("DCC-011: 图片、视频和文件都返回稳定地址并登记本机文件（仅此设备=%s）", async (deviceOnly) => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    const { local } = install(deviceOnly);
    for (const [name, type] of [["a.png", "image/png"], ["b.mp4", "video/mp4"], ["c.pdf", "application/pdf"]]) {
      const result = await api.attachments.upload("note", new File(["x"], name, { type }));
      expect(result.url).toBe(`/api/attachments/${result.id}`);
      expect(resolveAttachmentAccessUrl(result.url)).toBe(local(result.id));
    }
  });

  it("DCC-003: 超过服务器给过的上限时不存入本机，从没拿到过上限时不拦", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    const { save } = install(false);
    await api.attachments.upload("note", new File(["12345"], "a.bin"));
    rememberAttachmentLimit(4, getBaseUrl());
    await expect(api.attachments.upload("note", new File(["12345"], "a.bin"))).rejects.toMatchObject({ code: "ATTACHMENT_TOO_LARGE", maxSizeBytes: 4 });
    await api.attachments.upload("note", new File(["1234"], "a.bin"));
    expect(save).toHaveBeenCalledTimes(2);
  });
});

describe("识别旧手机写进正文的本机路径", () => {
  it("DCC-011: 只取账号哈希后面的附件编号，不取 iOS 应用目录的编号", () => {
    expect(extractNativeAttachmentId(android)).toBe(ID);
    expect(extractNativeAttachmentId(ios)).toBe(ID);
    expect(extractNativeAttachmentId(`http://localhost:8100/_app_file_/x/attachments/0123456789abcdef/${ID}?t=1`)).toBe(ID);
    expect(getPersistentAttachmentUrl(ios)).toBe(`/api/attachments/${ID}`);
  });

  it("DCC-011: 外站链接和只有片段相似的文字不受影响", () => {
    const text = [
      `https://evil.example/_capacitor_file_/x/attachments/0123456789abcdef/${ID}`,
      `https://localhost/_capacitor_file_/a) (/attachments/0123456789abcdef/${ID}`,
      `https://localhost/_capacitor_file_/x/attachments/${ID}`,
      `https://localhost/_capacitor_file_/x/attachments/0123456789abcdef/${ID}-copy`,
    ].join("\n");
    expect(replaceNativeAttachmentUrls(text)).toBe(text);
    expect(extractAttachmentId(text.split("\n")[0])).toBeNull();
    expect(replaceNativeAttachmentUrls(`[a](${android}) ${ios}`)).toBe(`[a](/api/attachments/${ID}) /api/attachments/${ID}`);
  });

  it("DCC-011: 网页打开旧路径时使用服务器签名地址，Markdown 视频显示播放器", () => {
    expect(hasPersistentNoteAttachmentReference(`[a](${android})`)).toBe(true);
    registerAttachmentAccessUrls({ [ID]: `/api/attachments/${ID}?exp=2&sig=s&scope=u` }, "https://notes.example/api/notes/n");
    expect(resolveAttachmentAccessUrl(android)).toBe(`https://notes.example/api/attachments/${ID}?exp=2&sig=s&scope=u`);
    expect(parseMarkdownVideoLine(`@[video](${android} "a.mp4")`)).toEqual({ src: `/api/attachments/${ID}?inline=1`, title: "a.mp4" });
  });
});
