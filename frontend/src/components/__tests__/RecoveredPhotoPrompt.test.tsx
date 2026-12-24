// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  photos: [] as Array<{ name: string; path: string; size: number }>, finish: vi.fn(async () => undefined), native: true, token: "",
  confirm: vi.fn(async () => true), info: vi.fn(), error: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => mocks.native, isPluginAvailable: () => true, convertFileSrc: (path: string) => `https://localhost/_capacitor_file_${path.replace("file://", "")}` },
  registerPlugin: () => ({ getPending: async () => ({ photos: mocks.photos }), finish: mocks.finish }),
}));
vi.mock("@/lib/authSession", () => ({ getAccessToken: () => mocks.token }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/components/ui/confirm", () => ({ confirm: mocks.confirm }));
vi.mock("@/lib/toast", () => ({ toast: { info: mocks.info, error: mocks.error } }));

import RecoveredPhotoPrompt from "../RecoveredPhotoPrompt";
import { emitMediaUploadLifecycle, type MediaUploadPhase } from "@/lib/mediaUploadLifecycle";
import { RECOVERED_PHOTO_EVENT, rememberCaptureOwner } from "@/lib/recoveredPhotos";

const jwt = (userId: string) => `h.${btoa(JSON.stringify({ userId }))}.s`;
const photo = { name: "JPEG_20261223_101010_1.jpg", path: "/data/JPEG_20261223_101010_1.jpg", size: 5 };
let host: HTMLElement, root: Root, inserted: File[];
const button = (label: string) => [...host.querySelectorAll("button")].find((item) => (item.textContent || "").includes(label) || item.getAttribute("aria-label") === label);
const click = (label: string) => act(async () => { button(label)!.click(); await new Promise((resolve) => setTimeout(resolve, 0)); });
const open = () => act(async () => { root.render(<RecoveredPhotoPrompt onInsert={(file) => inserted.push(file)} />); });
const openNote = () => { const editor = document.createElement("div"); editor.className = "ProseMirror"; editor.setAttribute("contenteditable", "true"); document.body.append(editor); };

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.assign(mocks, { photos: [photo], native: true, token: jwt("me") });
  for (const mock of [mocks.finish, mocks.confirm, mocks.info, mocks.error]) mock.mockClear();
  localStorage.clear(); rememberCaptureOwner();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("photo")));
  host = document.createElement("div"); document.body.append(host); root = createRoot(host); inserted = [];
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

describe("拍照时应用被关闭后的恢复入口", () => {
  it("DCC-003: 插入成功之前照片一直保留，成功后才清理", async () => {
    openNote(); await open();
    await click("mediaSheet.recoverInsert");
    expect(inserted).toHaveLength(1);
    expect([inserted[0].name, inserted[0].type, inserted[0].size]).toEqual([photo.name, "image/jpeg", 5]);
    const report = (phase: MediaUploadPhase) => act(async () => { emitMediaUploadLifecycle({ file: inserted[0], phase, filename: photo.name, mediaType: "image" }); });
    await report("start"); await report("error");
    expect(mocks.finish).not.toHaveBeenCalled();
    expect(button("mediaSheet.recoverInsert")).toBeTruthy();
    await report("success");
    expect(mocks.finish).toHaveBeenCalledWith({ name: photo.name });
    expect(host.textContent).toBe("");
  });

  it("没有打开笔记时提示先打开，不丢弃照片", async () => {
    await open(); await click("mediaSheet.recoverInsert");
    expect(mocks.info).toHaveBeenCalledWith("mediaSheet.recoverOpenNote");
    expect(inserted).toHaveLength(0);
    expect(mocks.finish).not.toHaveBeenCalled();
    expect(button("mediaSheet.recoverInsert")).toBeTruthy();
  });

  it("正在写说说时交给说说的输入框，不插进笔记", async () => {
    const received: File[] = [];
    const diary = (event: Event) => { event.preventDefault(); received.push((event as CustomEvent<File>).detail); };
    window.addEventListener(RECOVERED_PHOTO_EVENT, diary);
    openNote(); await open(); await click("mediaSheet.recoverInsert");
    window.removeEventListener(RECOVERED_PHOTO_EVENT, diary);
    expect([received.length, inserted.length]).toEqual([1, 0]);
    expect(mocks.finish).not.toHaveBeenCalled();
    await act(async () => { emitMediaUploadLifecycle({ phase: "success", file: received[0], filename: photo.name, mediaType: "image" }); });
    expect(mocks.finish).toHaveBeenCalledWith({ name: photo.name });
  });

  it("读到的照片不完整时报错并保留", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("pho")));
    openNote(); await open(); await click("mediaSheet.recoverInsert");
    expect(inserted).toHaveLength(0);
    expect(mocks.error).toHaveBeenCalledWith("mediaSheet.recoverFailed");
    expect(mocks.finish).not.toHaveBeenCalled();
  });

  it("删除前要确认；关闭提示只是这次不看，照片还在", async () => {
    mocks.confirm.mockResolvedValueOnce(false);
    await open(); await click("mediaSheet.recoverDelete");
    expect(mocks.finish).not.toHaveBeenCalled();
    await click("common.close");
    await act(async () => { window.dispatchEvent(new Event("nowen:token-changed")); }); // 登录续期不会又弹出来
    expect(host.textContent).toBe(""); expect(mocks.finish).not.toHaveBeenCalled();
    await act(async () => root.unmount()); root = createRoot(host);
    await open(); await click("mediaSheet.recoverDelete");
    expect(mocks.finish).toHaveBeenCalledWith({ name: photo.name });
  });

  it("DCC-006: 换了账号不显示上一个人拍的照片，换回来才显示；网页版不询问原生插件", async () => {
    const signIn = (user: string) => act(async () => { mocks.token = jwt(user); window.dispatchEvent(new Event("nowen:token-changed")); });
    mocks.token = jwt("other"); await open();
    expect(host.textContent).toBe("");
    await signIn("me"); expect(button("mediaSheet.recoverInsert")).toBeTruthy();
    await signIn("other"); expect(host.textContent).toBe("");
    mocks.token = jwt("me"); mocks.native = false;
    await act(async () => root.unmount()); root = createRoot(host); await open();
    expect(host.textContent).toBe("");
  });
});
