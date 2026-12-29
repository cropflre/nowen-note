import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ID = "11111111-2222-4333-8444-555555555555";
const LOCAL = `https://localhost/_capacitor_file_/data/user/0/com.nowen.note/files/attachments/0123456789abcdef/${ID}`;
const mocks = vi.hoisted(() => ({
  android: true, writes: [] as Array<{ path: string; data: string }>, deleted: [] as string[], writeError: null as Error | null,
  save: vi.fn(), open: vi.fn(), share: vi.fn(), openUri: vi.fn(), legacySave: vi.fn(), prepare: vi.fn(), staged: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }, getFile: vi.fn(),
}));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Cache: "CACHE" },
  Filesystem: {
    writeFile: async (options: { path: string; data: string }) => {
      if (mocks.writeError) throw mocks.writeError;
      mocks.writes.push(options);
      return { uri: "" };
    },
    appendFile: async (options: { path: string; data: string }) => { mocks.writes.push(options); },
    getUri: async ({ path }: { path: string }) => ({ uri: `file:///data/user/0/com.nowen.note/cache/${path}` }),
    deleteFile: async ({ path }: { path: string }) => { mocks.deleted.push(path); },
  },
}));
vi.mock("../nativeImageSave", () => ({
  isAndroidNative: () => mocks.android, isHarmonyNative: () => false, saveBlobToSystemFile: mocks.legacySave,
  MediaStoreSave: { saveToDownloads: mocks.save, openPath: mocks.open, sharePath: mocks.share, openUri: mocks.openUri },
}));
vi.mock("../attachmentMediaPlugin", () => ({ attachmentMediaPlugin: { prepare: mocks.prepare } }));
vi.mock("../toast", () => ({ toast: mocks.toast }));
vi.mock("i18next", () => ({ default: { t: (key: string) => key } }));
vi.mock("../api.impl", () => ({ getServerUrl: () => "https://nas.example.test" }));
vi.mock("../api", () => ({ getBaseUrl: () => "https://nas.example.test/api", api: { files: { get: mocks.getFile }, stageGeneratedExport: mocks.staged, downloadMarkdownExport: vi.fn() } }));

const originalClick = HTMLAnchorElement.prototype.click;
const originalFetch = window.fetch;
const originalUrls = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
const localReads = vi.fn();
let addresses = 0;
const flush = () => vi.waitFor(() => expect(mocks.toast.success.mock.calls.length + mocks.toast.error.mock.calls.length).toBeGreaterThan(0));
const link = (href: string, download?: string, attached = true) => {
  const anchor = document.createElement("a");
  anchor.href = href;
  if (download !== undefined) anchor.download = download;
  if (attached) document.body.appendChild(anchor);
  return anchor;
};

// jsdom 没有这两个方法。每次安装都在上一次的基础上再包一层，所以只在这里设一次。
URL.createObjectURL = () => `blob:https://localhost/${++addresses}`;
URL.revokeObjectURL = () => undefined;

beforeEach(async () => {
  vi.resetModules();
  HTMLAnchorElement.prototype.click = originalClick;
  delete (HTMLAnchorElement.prototype as Partial<HTMLAnchorElement>).dispatchEvent;
  document.body.innerHTML = "";
  mocks.android = true; mocks.writes.length = 0; mocks.deleted.length = 0; mocks.writeError = null;
  for (const mock of [mocks.save, mocks.open, mocks.share, mocks.openUri, mocks.legacySave, mocks.prepare, mocks.staged, mocks.getFile, localReads, ...Object.values(mocks.toast)]) mock.mockReset();
  mocks.save.mockResolvedValue({ success: true, canceled: false, uri: "content://downloads/1", mimeType: "application/zip" });
  mocks.openUri.mockResolvedValue({ success: true });
  // 应用页面的安全策略里 connect-src 不含 blob: 和 data:，真实环境里读取它们一定失败。
  window.fetch = (async (input: RequestInfo | URL) => { localReads(String(input)); throw new TypeError("Failed to fetch"); }) as typeof fetch;
  const access = await import("../noteAttachmentAccessBridge");
  access.registerNativeAttachmentUrl(ID, LOCAL);
});
afterAll(() => {
  HTMLAnchorElement.prototype.click = originalClick; window.fetch = originalFetch;
  URL.createObjectURL = originalUrls.create; URL.revokeObjectURL = originalUrls.revoke;
});

const install = async () => (await import("../androidDownloadBridge")).installAndroidDownloadBridge();
const savedText = () => new TextDecoder().decode(Uint8Array.from(mocks.writes.map((part) => atob(part.data)).join(""), (char) => char.charCodeAt(0)));

// 每次安装都会往 document 加监听；旧实例的监听会先接管，所以下面的断言只看原生调用，不看实例。
describe("安卓下载接管", () => {
  it("非安卓环境不接管", async () => {
    mocks.android = false;
    await install();
    expect(HTMLAnchorElement.prototype.click).toBe(originalClick);
  });

  it("DCC-007: 本机附件按路径交给原生复制，不把内容读进页面", async () => {
    await install();
    link(`/api/attachments/${ID}?download=1`, "报告.zip").click();
    await flush();
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.save).toHaveBeenCalledWith({ path: new URL(LOCAL).pathname.replace("/_capacitor_file_", ""), displayName: "报告.zip", mimeType: "" });
    expect(localReads).not.toHaveBeenCalled();
    expect(mocks.writes).toEqual([]);
    const [message, , action] = mocks.toast.success.mock.calls[0];
    expect(message).toBe("androidFiles.saved");
    action.onClick();
    expect(mocks.openUri).toHaveBeenCalledWith({ uri: "content://downloads/1", mimeType: "application/zip" });
  });

  it("没挂到页面上的 blob 链接也接管，每次写 1MB，用完删除临时文件", async () => {
    await install();
    link(URL.createObjectURL(new Blob([new Uint8Array(2.5 * 1024 * 1024)])), "笔记.pdf", false).click();
    await flush();
    expect(mocks.writes.map((part) => atob(part.data).length)).toEqual([1024 * 1024, 1024 * 1024, 0.5 * 1024 * 1024]);
    expect(mocks.save.mock.calls[0][0]).toMatchObject({ displayName: "笔记.pdf", path: expect.stringContaining("/cache/downloads/") });
    expect(mocks.deleted).toEqual([mocks.writes[0].path]);
  });

  it("页面里生成的文件不靠读取地址取内容，点击后马上释放地址也能存下来", async () => {
    await install();
    const url = URL.createObjectURL(new Blob(["姓名,金额\n小明,3"], { type: "text/csv" }));
    link(url, "流水.csv").click();
    URL.revokeObjectURL(url);
    await flush();
    expect(mocks.toast.error).not.toHaveBeenCalled();
    expect(mocks.save.mock.calls[0][0]).toMatchObject({ displayName: "流水.csv", mimeType: "text/csv" });
    expect(savedText()).toBe("姓名,金额\n小明,3");
    expect(localReads).not.toHaveBeenCalled();
  });

  it("file-saver 直接给没挂到页面的链接派发点击，也能存下来", async () => {
    await install();
    const { saveAs } = await import("file-saver");
    saveAs(new Blob(["# 标题"], { type: "text/markdown;charset=utf-8" }), "笔记.md");
    await flush();
    expect(mocks.save.mock.calls[0][0]).toMatchObject({ displayName: "笔记.md" });
    expect(savedText()).toBe("# 标题");
  });

  it("data: 地址直接解码保存", async () => {
    await install();
    link(`data:text/plain;charset=utf-8,${encodeURIComponent("恢复码 100%")}`, "恢复码.txt").click();
    await flush();
    expect(savedText()).toBe("恢复码 100%");
    expect(mocks.save.mock.calls[0][0]).toMatchObject({ displayName: "恢复码.txt" });
  });

  it("地址对应的内容已经释放时说明失败，不当成保存成功", async () => {
    await install();
    const url = URL.createObjectURL(new Blob(["x"]));
    URL.revokeObjectURL(url);
    link(url, "a.txt").click();
    await flush();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.toast.error.mock.calls[0][0]).toBe("androidFiles.FAILED");
  });

  it("同一个文件正在保存时，重复点击只存一次", async () => {
    let finish!: (value: unknown) => void;
    mocks.save.mockReturnValue(new Promise((done) => { finish = done; }));
    await install();
    const anchor = link(`/api/attachments/${ID}`, "a.zip");
    anchor.click(); anchor.click(); anchor.click();
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalled());
    finish({ success: true, uri: "content://1" });
    await flush();
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it("接管后不会再触发导出文件的服务器中转", async () => {
    await install();
    (await import("../reliableExportDownloadBridge")).installReliableExportDownloadBridge();
    link(URL.createObjectURL(new Blob(["# 标题"])), "笔记.md").click();
    await flush();
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.staged).not.toHaveBeenCalled();
  });

  it("用户取消另存为时不提示，空间不足时说明原因并删掉临时文件", async () => {
    const { saveAndroidFile } = await import("../androidFileActions");
    mocks.save.mockResolvedValueOnce({ success: false, canceled: true, uri: "" });
    await saveAndroidFile({ url: `/api/attachments/${ID}`, filename: "a.zip" });
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.toast.error).not.toHaveBeenCalled();
    mocks.save.mockRejectedValueOnce(Object.assign(new Error("full"), { code: "NO_SPACE" }));
    await saveAndroidFile({ url: "blob:x", filename: "a.txt" }, Promise.resolve(new Blob(["x"])));
    expect(mocks.toast.error.mock.calls[0][0]).toBe("androidFiles.NO_SPACE");
    expect(mocks.deleted).toHaveLength(1);
  });

  it("页面里生成的文档分块写到手机再保存，失败时抛出可以直接显示的原因", async () => {
    const { saveGeneratedAndroidFile } = await import("../androidFileActions");
    const document = new Blob([new Uint8Array(1024 * 1024 + 5)], { type: "application/pdf" });
    await expect(saveGeneratedAndroidFile(document, "笔记.pdf", "application/pdf")).resolves.toBe(true);
    expect(mocks.writes).toHaveLength(2);
    expect(mocks.save.mock.calls[0][0]).toMatchObject({ displayName: "笔记.pdf", mimeType: "application/pdf" });
    expect(mocks.toast.success).toHaveBeenCalledTimes(1);
    mocks.save.mockResolvedValueOnce({ success: false, canceled: true, uri: "" });
    await expect(saveGeneratedAndroidFile(document, "笔记.pdf", "application/pdf")).resolves.toBe(false);
    mocks.save.mockRejectedValueOnce(Object.assign(new Error("full"), { code: "NO_SPACE" }));
    await expect(saveGeneratedAndroidFile(document, "笔记.pdf", "application/pdf")).rejects.toThrow("androidFiles.NO_SPACE");
    expect(mocks.toast.error).not.toHaveBeenCalled();
    expect(mocks.deleted).toHaveLength(3);
  });

  it("DCC-006: 旧安装包读取本机文件失败时不能把错误页交给系统保存", async () => {
    const { saveAndroidFile } = await import("../androidFileActions");
    mocks.save.mockRejectedValueOnce(Object.assign(new Error("unsupported"), { code: "UNIMPLEMENTED" }));
    mocks.legacySave.mockResolvedValueOnce({ success: true, uri: "content://wrong" });
    window.fetch = async () => new Response("file missing", { status: 404 });
    await saveAndroidFile({ url: LOCAL, filename: "lost.txt" });
    expect(mocks.legacySave).not.toHaveBeenCalled();
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.toast.error).toHaveBeenCalled();
  });

  it("DCC-006: 系统未返回保存位置时不报告导出成功", async () => {
    const { saveGeneratedAndroidFile } = await import("../androidFileActions");
    mocks.save.mockResolvedValueOnce({ success: false, canceled: false, uri: "" });
    await expect(saveGeneratedAndroidFile(new Blob(["data"]), "logs.json", "application/json")).rejects.toThrow("androidFiles.FAILED");
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("旧安装包没有新方法时，小文件走原来的保存，大文件提示更新", async () => {
    const { saveAndroidFile } = await import("../androidFileActions");
    mocks.save.mockRejectedValue(Object.assign(new Error("not implemented on android"), { code: "UNIMPLEMENTED" }));
    mocks.legacySave.mockResolvedValue({ success: true, uri: "content://2" });
    window.fetch = (async () => ({ ok: true, blob: async () => new Blob(["small"]) })) as unknown as typeof fetch;
    await saveAndroidFile({ url: "blob:small", filename: "a.txt" }, Promise.resolve(new Blob(["small"])));
    expect(mocks.legacySave).toHaveBeenCalledTimes(1);
    const big = new Blob([new Uint8Array(11 * 1024 * 1024)]);
    await saveAndroidFile({ url: "blob:big", filename: "b.zip" }, Promise.resolve(big));
    expect(mocks.legacySave).toHaveBeenCalledTimes(1);
    expect(mocks.toast.error.mock.calls[0][0]).toBe("androidFiles.UPDATE_REQUIRED");
  });

  it("DCC-006: 断网且文件还没下载到手机时说明原因，不当成保存成功", async () => {
    const other = "99999999-2222-4333-8444-555555555555";
    const { handOverAndroidFile } = await import("../androidFileActions");
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await handOverAndroidFile("open", { url: `/api/attachments/${other}`, filename: "a.pdf" });
    online.mockRestore();
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.toast.error.mock.calls[0][0]).toBe("androidFiles.NOT_DOWNLOADED");
  });

  it("没有应用能打开时提供保存", async () => {
    const { handOverAndroidFile } = await import("../androidFileActions");
    mocks.open.mockRejectedValue(Object.assign(new Error("none"), { code: "NO_APP" }));
    await handOverAndroidFile("open", { url: `/api/attachments/${ID}`, filename: "a.xyz" });
    const [message, , action] = mocks.toast.error.mock.calls[0];
    expect(message).toBe("androidFiles.NO_APP");
    action.onClick();
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  });

  it("下载目录写入被系统拒绝或缓存写入异常时，小文件直接用内存内容退回系统保存面板", async () => {
    const { saveGeneratedAndroidFile } = await import("../androidFileActions");
    const logBlob = new Blob(['{"format":"nowen-diagnostic-bundle"}'], { type: "application/json;charset=utf-8" });

    // 1. MediaStore.Downloads 抛出非空间不足异常（如定制 ROM 拒绝写入），直接复用内存 Blob 走 SAF，不回读 WebView fetch
    mocks.save.mockRejectedValueOnce(Object.assign(new Error("File operation failed: SecurityException"), { code: "FILE_FAILED" }));
    mocks.legacySave.mockResolvedValueOnce({ success: true, canceled: false, uri: "content://documents/logs-1" });
    await expect(saveGeneratedAndroidFile(logBlob, "nowen-logs.json", "application/json")).resolves.toBe(true);
    expect(mocks.legacySave).toHaveBeenCalledWith({ blob: logBlob, fileName: "nowen-logs.json", mimeType: "application/json" });
    expect(localReads).not.toHaveBeenCalled();

    // 2. 回退到系统保存面板后用户取消：返回 false，不误报成功
    mocks.save.mockRejectedValueOnce(Object.assign(new Error("File operation failed: IOException"), { code: "FILE_FAILED" }));
    mocks.legacySave.mockResolvedValueOnce({ success: false, canceled: true, uri: "" });
    mocks.toast.success.mockClear();
    await expect(saveGeneratedAndroidFile(logBlob, "nowen-logs.json", "application/json")).resolves.toBe(false);
    expect(mocks.toast.success).not.toHaveBeenCalled();

    // 3. 临时缓存文件写入异常时，同样直接用内存 Blob 退回系统保存面板
    mocks.writeError = new Error("Cache write failed");
    mocks.legacySave.mockResolvedValueOnce({ success: true, canceled: false, uri: "content://documents/logs-2" });
    await expect(saveGeneratedAndroidFile(logBlob, "nowen-logs.json", "application/json")).resolves.toBe(true);
    expect(mocks.legacySave).toHaveBeenCalledTimes(3);

    // 4. 若系统保存面板也失败，抛出本地化失败原因
    mocks.writeError = null;
    mocks.save.mockRejectedValueOnce(Object.assign(new Error("File operation failed: IOException"), { code: "FILE_FAILED" }));
    mocks.legacySave.mockRejectedValueOnce(new Error("picker unavailable"));
    await expect(saveGeneratedAndroidFile(logBlob, "nowen-logs.json", "application/json")).rejects.toThrow("androidFiles.FAILED");
  });
});

describe("安卓原生代码约定", () => {
  const read = (path: string) => readFileSync(resolve(process.cwd(), "android/app/src/main", path), "utf8");
  const plugin = read("java/com/nowen/note/MediaStoreSavePlugin.java");

  it("只接受应用自己目录里的文件，并走不需要权限的下载目录；下载目录被拒时可回退系统保存面板", () => {
    expect(plugin).toContain("getCanonicalFile()");
    expect(plugin).toMatch(/startsWith\(files\)[^;]*startsWith\(cache\)/);
    for (const method of ["saveToDownloads", "openPath", "sharePath"]) expect(plugin).toMatch(new RegExp(`@PluginMethod\\s+public void ${method}\\(`));
    expect(plugin).toContain("MediaStore.Downloads.EXTERNAL_CONTENT_URI");
    expect(plugin).toContain("IS_PENDING, 1");
    expect(plugin).toContain("AttachmentFileName.sanitize");
    expect(plugin).toContain("launchCreateDocumentForDownload");
  });

  it("声明了要调用相机应用，但没有声明相机权限", () => {
    const manifest = read("AndroidManifest.xml");
    expect(manifest).toMatch(/<queries>[\s\S]*media\.action\.IMAGE_CAPTURE[\s\S]*media\.action\.VIDEO_CAPTURE[\s\S]*<\/queries>/);
    expect(manifest).not.toContain("android.permission.CAMERA");
  });

  it("FileProvider 没有开放附件目录", () => {
    expect(read("res/xml/file_paths.xml")).not.toMatch(/files-path|root-path|attachments/);
  });
});
