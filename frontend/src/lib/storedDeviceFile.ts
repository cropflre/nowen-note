/** 应用私有目录里已经有的文件，例如系统分享进来的；path 相对该目录。 */
export interface StoredDeviceFile {
  path: string;
  filename: string;
  mimeType: string;
  size: number;
  sha256: string;
}

export interface SavedDeviceFile {
  id: string;
  url: string;
  filename: string;
  mimeType: string;
  size: number;
  category: "image" | "file";
}

type StoredFileSaver = (file: StoredDeviceFile, noteId: string | null) => Promise<SavedDeviceFile | null>;

let saver: StoredFileSaver | null = null;

/** 手机的本机库装好后登记，卸下时清掉。 */
export function setStoredFileSaver(next: StoredFileSaver | null): void {
  saver = next;
}

/**
 * 把文件存成本机附件，之后由附件队列上传。noteId 为空时放进文件库。
 * 本机接不住（没有本机库，或笔记还没同步到手机）时返回 null，由调用方直接交给服务器。
 */
export async function saveStoredDeviceFile(file: StoredDeviceFile, noteId: string | null): Promise<SavedDeviceFile | null> {
  return saver ? saver(file, noteId) : null;
}
