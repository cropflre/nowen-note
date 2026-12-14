import { normalizeDiaryFileAttachments } from "../lib/diary-file-attachments";

export interface DiaryReference {
  id: string;
  kind: "media" | "file";
}

function parseArray(value: string | null | undefined): unknown[] {
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** 一条说说引用的附件：images / media 是图片视频，attachments 是文件。坏数据按空处理。 */
export function diaryReferences(diary: { images?: string | null; media?: string | null; attachments?: string | null }): DiaryReference[] {
  const media = new Set<string>();
  for (const item of parseArray(diary.media)) {
    const id = (item as { id?: unknown } | null)?.id;
    if (typeof id === "string" && id) media.add(id);
  }
  for (const item of parseArray(diary.images)) {
    if (typeof item === "string" && item) media.add(item);
  }
  return [
    ...[...media].map((id) => ({ id, kind: "media" as const })),
    ...normalizeDiaryFileAttachments(diary.attachments).map((item) => ({ id: item.id, kind: "file" as const })),
  ];
}
