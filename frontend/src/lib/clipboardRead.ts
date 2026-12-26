import { Capacitor, registerPlugin } from "@capacitor/core";

export interface ClipboardContents { text: string; html: string; files: File[] }

const NowenClipboard = registerPlugin<{ read(): Promise<{ text: string; html: string }> }>("NowenClipboard");

/** 安卓的网页组件一律不许页面读剪贴板，由应用代读；旧安装包、iOS 和鸿蒙没有这个插件。 */
const appReads = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("NowenClipboard");

/** 只在用户点了“粘贴”时调用。读不到时抛错。 */
export async function readClipboard(): Promise<ClipboardContents> {
  const contents: ClipboardContents = { text: "", html: "", files: [] };
  if (appReads()) return { ...contents, ...await NowenClipboard.read() };
  for (const item of navigator.clipboard.read ? await navigator.clipboard.read() : []) {
    for (const type of item.types) {
      if (type === "text/html") contents.html = await (await item.getType(type)).text();
      else if (type === "text/plain") contents.text = await (await item.getType(type)).text();
      else if (type.startsWith("image/")) contents.files.push(new File([await item.getType(type)], `image.${type.slice(6)}`, { type }));
    }
  }
  if (!contents.html && !contents.text && !contents.files.length && navigator.clipboard.readText) contents.text = await navigator.clipboard.readText();
  return contents;
}

export async function readClipboardText(): Promise<string> {
  return appReads() ? (await NowenClipboard.read()).text : navigator.clipboard.readText();
}

/** 把剪贴板内容当作一次粘贴交给编辑器，效果与按快捷键相同。剪贴板读不到或是空的时返回 false。 */
export async function pasteFromClipboard(target: HTMLElement): Promise<boolean> {
  const contents = await readClipboard().catch(() => null);
  if (!contents || !(contents.text || contents.html || contents.files.length)) return false;
  const clipboardData = new DataTransfer();
  if (contents.text) clipboardData.setData("text/plain", contents.text);
  if (contents.html) clipboardData.setData("text/html", contents.html);
  for (const file of contents.files) clipboardData.items.add(file);
  target.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  return true;
}
