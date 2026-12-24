import { api } from "./api";
import { keepFailedUpload, type InsertionSpot, type UploadedContent } from "./failedUploads";
import { uploadAndInsertImage, uploadImage, type ImageUploadOptions } from "./imageUploadService";
import { isVideoFile, uploadMediaAttachment } from "./mediaUploadService";
import { getOfflineQueueStorageKey } from "./offlineQueue";
import { isImageFile } from "./photoUploadMime";

type Uploaded = Awaited<ReturnType<typeof api.attachments.upload>>;
type UploadSource = NonNullable<ImageUploadOptions["source"]>;
type Upload = (signal?: AbortSignal) => Promise<UploadedContent[]>;

/** 正文里放这次上传的地方。 */
export interface UploadPlace {
  noteId: string;
  /** 编辑器还开着这篇笔记。 */
  current: () => boolean;
  /** 刚传好时放进正文，光标跟到后面；已经换了笔记等原因放不进去时返回 false。 */
  insert: (contents: UploadedContent[]) => boolean;
  /** 留住这个位置，等重传好再放。没有重传列表的地方（访客、手机的媒体面板）不给。 */
  hold?: () => InsertionSpot;
}

/** 编辑器里打开的是哪篇笔记；每换一次笔记都是一个新对象。 */
export interface NoteScope {
  id: string;
  revision: number;
}

export function attachmentContent({ category, url, filename, size }: Uploaded): UploadedContent {
  return category === "image" ? { kind: "image", url, filename } : { kind: "file", url, filename, size };
}

export function photoContents(photos: Array<{ url: string; filename: string }>): UploadedContent[] {
  return photos.map(({ url, filename }) => ({ kind: "image", url, filename, alt: filename }));
}

/** 剪贴板里的文件。有的浏览器只在 `items` 里给出截图和复制的视频。 */
export function clipboardFiles({ files, items }: DataTransfer): File[] {
  if (files?.length) return Array.from(files);
  return Array.from(items || []).flatMap((item) => {
    const file = /^(?:image|video)\//.test(item.type) ? item.getAsFile() : null;
    return file ? [file] : [];
  });
}

/** 打开系统的文件选择器；处理完或取消后调用 `done`。 */
export function chooseFiles(
  { accept, multiple = false }: { accept?: string; multiple?: boolean },
  onFiles: (files: File[]) => Promise<unknown>,
  done: () => void,
): void {
  const input = document.createElement("input");
  input.type = "file";
  if (accept) input.accept = accept;
  input.multiple = multiple;
  input.addEventListener("cancel", done, { once: true });
  input.onchange = () => {
    const files = Array.from(input.files || []);
    void (files.length ? onFiles(files) : Promise.resolve()).finally(done);
  };
  input.click();
}

function keep(place: UploadPlace, files: File[], upload: Upload, outcome: { error?: unknown; contents?: UploadedContent[] }): void {
  if (place.hold) keepFailedUpload({ noteId: place.noteId, files, ...outcome, upload, spot: place.hold() });
}

/**
 * 上传并放进正文，放进去了返回 true。
 *
 * 没传上去、或传好时已经换了笔记的，留在正文下方重传，不用重新选文件。
 * `first` 是第一次上传的做法，和之后的重传不同时才需要给。
 */
export async function uploadInto(place: UploadPlace, files: File[], upload: Upload, first: Upload = upload): Promise<boolean> {
  let contents: UploadedContent[];
  try {
    contents = await first();
  } catch (error) {
    keep(place, files, upload, { error });
    throw error;
  }
  if (place.insert(contents)) return true;
  keep(place, files, upload, { contents });
  return false;
}

/** 编辑器里的一个文件：图片按图床设置上传，视频和其他文件存为附件。 */
async function uploadFile(noteId: string, file: File, source: UploadSource, signal?: AbortSignal): Promise<UploadedContent> {
  if (await isImageFile(file)) {
    const { url, failure } = await uploadImage({ file, filename: file.name || "image.png", noteId, source, signal });
    if (!url) throw failure;
    return { kind: "image", url, filename: file.name };
  }
  if (isVideoFile(file)) return { kind: "video", video: await uploadMediaAttachment({ noteId, file, source, signal }) };
  return attachmentContent(await api.attachments.upload(noteId, file, ...(signal ? [{ signal }] : [])));
}

/**
 * 粘贴和拖进来的文件：依次上传，按顺序放进正文。
 *
 * 返回最后一个失败原因；`announced` 表示已经另外提示过结果
 * （图片失败时立即提示，视频等正文保存后再提示）。
 */
export async function uploadFilesInto(place: UploadPlace, files: File[], source: UploadSource): Promise<{ failure?: unknown; announced: boolean }> {
  const account = getOfflineQueueStorageKey();
  let failure: unknown;
  let announced = false;
  for (const file of files) {
    // 换了笔记也继续传完，文件留给原来的笔记；换了账号就停下。
    if (getOfflineQueueStorageKey() !== account || (!place.hold && !place.current())) break;
    const upload = async (signal?: AbortSignal) => [await uploadFile(place.noteId, file, source, signal)];
    if (await isImageFile(file)) {
      const image = (url: string): UploadedContent[] => [{ kind: "image", url, filename: file.name }];
      const { success, url, inserted, failure: error } = await uploadAndInsertImage(
        file, file.name || "image.png", place.noteId, (url) => place.insert(image(url)), source,
      );
      if (!success) announced = true;
      if (!inserted) keep(place, [file], upload, url ? { contents: image(url) } : { error });
      continue;
    }
    if (isVideoFile(file)) announced = true;
    try {
      await uploadInto(place, [file], upload);
    } catch (error) {
      console.error("Attachment upload failed:", error);
      failure = error;
    }
  }
  return { failure, announced };
}
