import { useEffect, useState } from "react";
import { FileText, Loader2, Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api, getCurrentWorkspace } from "@/lib/api";
import { parseServerTime } from "@/lib/dateTime";
import { getLinkedNoteId, normalizeNodeLink } from "@/lib/diagram/nodeLink";
import { buildNoteAppPath } from "@/lib/noteDeepLink";
import { cn } from "@/lib/utils";

const NOTE_LIMIT = 20;

interface NoteOption {
  id: string;
  title: string;
}

/** 没有关键词时列最近的笔记。只在图所在的空间里找，团队成员点开才都有权限。 */
async function findNotes(query: string, workspaceId?: string | null): Promise<NoteOption[]> {
  if (query) return api.searchNotes(query, NOTE_LIMIT, workspaceId);
  // 个人空间的图在团队空间里打开时要写明 personal；平时省略，兼容旧服务端。
  const scope = workspaceId || (getCurrentWorkspace() === "personal" ? "" : "personal");
  const notes = await api.getNotes({ sortBy: "recent", limit: String(NOTE_LIMIT), ...(scope ? { workspaceId: scope } : {}) });
  // 离线时返回的是整份缓存，要自己排序和截断；已归档的不列，其中有文件管理存放上传文件的占位笔记。
  const time = (updatedAt: string) => parseServerTime(updatedAt)?.getTime() ?? 0;
  return notes.filter((note) => !note.isArchived).sort((a, b) => time(b.updatedAt) - time(a.updatedAt)).slice(0, NOTE_LIMIT);
}

/** 节点的链接：填网址，或者关联一篇笔记。改完立即交给 onSave，空字符串表示去掉链接。 */
export default function NodeLinkForm({ value, workspaceId, isMobile, onSave, onOpenNote }: {
  value: string;
  /** 图所在的空间。 */
  workspaceId?: string | null;
  isMobile: boolean;
  onSave: (link: string) => void;
  onOpenNote: (noteId: string) => void;
}) {
  const { t } = useTranslation();
  const linkedNoteId = getLinkedNoteId(value);
  /** undefined：读取中；null：笔记不存在或没有权限。 */
  const [linkedTitle, setLinkedTitle] = useState<string | null | undefined>(undefined);
  const [url, setUrl] = useState(linkedNoteId ? "" : value);
  const [query, setQuery] = useState("");
  const [notes, setNotes] = useState<NoteOption[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!linkedNoteId) return;
    let current = true;
    api.getNoteSlim(linkedNoteId).then(
      (note) => { if (current) setLinkedTitle(note.title); },
      () => { if (current) setLinkedTitle(null); },
    );
    return () => { current = false; };
  }, [linkedNoteId]);

  useEffect(() => {
    let current = true;
    const keyword = query.trim();
    const timer = window.setTimeout(() => {
      findNotes(keyword, workspaceId).then(
        (found) => { if (current) { setNotes(found); setFailed(false); } },
        () => { if (current) { setNotes([]); setFailed(true); } },
      );
    }, keyword ? 200 : 0);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [query, workspaceId]);

  const fieldClass = cn(
    "w-full rounded-md border border-app-border bg-app-bg px-2 text-tx-primary outline-none placeholder:text-tx-tertiary focus:border-accent-primary",
    isMobile ? "h-11 text-base" : "h-8 text-xs",
  );
  const buttonClass = cn("shrink-0 rounded-md px-3", isMobile ? "h-11 text-sm" : "h-8 text-xs");
  return (
    <div className="p-3">
      {linkedNoteId && (
        <div data-linked-note="true" className="mb-3 flex items-center rounded-md bg-app-hover pl-2 text-xs text-tx-primary">
          <FileText size={14} className="mr-2 shrink-0 text-accent-primary" />
          {typeof linkedTitle === "string" ? (
            <button
              type="button"
              title={t("diagram.link.openNote")}
              className={cn("min-w-0 flex-1 truncate text-left text-accent-primary hover:underline", isMobile ? "h-11 text-sm" : "h-8")}
              onClick={() => onOpenNote(linkedNoteId)}
            >
              {linkedTitle || t("diagram.link.untitled")}
            </button>
          ) : (
            <span className="min-w-0 flex-1 truncate">
              {t(linkedTitle === null ? "diagram.link.noteUnavailable" : "common.loading")}
            </span>
          )}
          <button type="button" className={cn(buttonClass, "text-red-500 hover:bg-app-active")} onClick={() => onSave("")}>
            {t("diagram.link.unlink")}
          </button>
        </div>
      )}
      <form onSubmit={(event) => { event.preventDefault(); if (url.trim()) onSave(normalizeNodeLink(url)); }}>
        <input
          type="text"
          inputMode="url"
          maxLength={2000}
          value={url}
          autoFocus={!isMobile}
          aria-label={t("diagram.link.url")}
          placeholder="https://"
          className={fieldClass}
          onChange={(event) => setUrl(event.target.value)}
        />
        <div className="mt-2 flex justify-end space-x-2">
          {value && !linkedNoteId && (
            <button type="button" className={cn(buttonClass, "text-red-500 hover:bg-app-hover")} onClick={() => onSave("")}>
              {t("common.delete")}
            </button>
          )}
          <button type="submit" disabled={!url.trim()} className={cn(buttonClass, "bg-accent-primary font-medium text-tx-inverse hover:opacity-90 disabled:opacity-50")}>
            {t("common.save")}
          </button>
        </div>
      </form>
      <div className="mt-3 border-t border-app-border pt-3">
        <p className="mb-2 text-[11px] text-tx-tertiary">{t("diagram.link.orNote")}</p>
        <div className="relative">
          <Search size={14} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-tx-tertiary" />
          <input
            type="text"
            value={query}
            aria-label={t("diagram.link.searchNotes")}
            placeholder={t("diagram.link.searchNotes")}
            className={cn(fieldClass, "pl-7")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        {/* 高度固定：弹层只在打开时定位一次，列表加载完不能再把它撑高。 */}
        <div className={cn("mt-2 overflow-y-auto", isMobile ? "h-56" : "h-40")}>
          {notes === null && <Loader2 size={16} className="mx-auto mt-6 animate-spin text-tx-tertiary" />}
          {failed && <p role="alert" className="py-6 text-center text-xs text-tx-tertiary">{t("diagram.link.notesFailed")}</p>}
          {notes?.length === 0 && !failed && <p className="py-6 text-center text-xs text-tx-tertiary">{t("diagram.link.noNotes")}</p>}
          <ul>
            {notes?.map((note) => (
              <li key={note.id}>
                <button
                  type="button"
                  aria-pressed={note.id === linkedNoteId}
                  className={cn(
                    "flex w-full items-center rounded-md px-2 text-left hover:bg-app-hover",
                    isMobile ? "h-11 text-sm" : "h-8 text-xs",
                    note.id === linkedNoteId ? "text-accent-primary" : "text-tx-primary",
                  )}
                  onClick={() => onSave(buildNoteAppPath(note.id))}
                >
                  <FileText size={14} className="mr-2 shrink-0 text-tx-tertiary" />
                  <span className="min-w-0 flex-1 truncate">{note.title || t("diagram.link.untitled")}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
