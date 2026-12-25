import { useEffect, useState } from "react";
import { Download, FilePlus2, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { confirm } from "@/components/ui/confirm";
import { useOfflineQueue, useWaitingCollabNotes } from "@/hooks/useOfflineQueue";
import { discardUnsentEdit, saveUnsentEditAsNote } from "@/lib/conflictResolution";
import { formatAppDateTime } from "@/lib/dateTime";
import { saveGeneratedFile } from "@/lib/generatedFileDownload";
import { getNote as getCachedNote } from "@/lib/localStore";
import { exportQueueDiagnostics, type OfflineQueueItem } from "@/lib/offlineQueue";
import { getOfflineUserId } from "@/lib/offlineScope";
import { retryUnsentEdits, syncNow } from "@/lib/syncEngine";
import { toast } from "@/lib/toast";
import { canSaveAsNote, describeUnsentEdit, needsAttention, unsentEditKind } from "@/lib/unsentEdits";
import { cn } from "@/lib/utils";
import { waitingCollabNotes, type UnsentCollabNote } from "@/lib/yjsUnsentNotes";
import { useAppActions, useAppStateRef } from "@/store/AppContext";
import type { Note } from "@/types";
import { SettingsBentoCard } from "./shell/SettingsVisualKit";

const buttonClass = cn(
  "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg border border-app-border px-3 text-xs font-medium text-tx-primary transition-colors",
  "hover:bg-app-hover disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/50",
);

/** 网页和直连服务器的桌面端：还没送到服务器的修改，说明原因并就地处理。没有时不显示。 */
export default function UnsentEdits({ onChanged }: { onChanged?: () => void }) {
  const items = useOfflineQueue();
  const collabNotes = useWaitingCollabNotes();
  return items.length + collabNotes.length > 0
    ? <UnsentEditList items={items} collabNotes={collabNotes} onChanged={onChanged} />
    : null;
}

interface UnsentEditListProps {
  items: OfflineQueueItem[];
  collabNotes: UnsentCollabNote[];
  onChanged?: () => void;
}

function UnsentEditList({ items, collabNotes, onChanged }: UnsentEditListProps) {
  const { t, i18n } = useTranslation();
  const actions = useAppActions();
  const stateRef = useAppStateRef();
  const [cachedTitles, setCachedTitles] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  // 移动、置顶这类修改和协同的正文不带标题，从本机缓存里找。
  const untitledIds = [...items.filter((item) => !bodyTitle(item)), ...collabNotes].map((item) => item.noteId).join("|");
  useEffect(() => {
    if (!untitledIds) return;
    let current = true;
    void Promise.all(untitledIds.split("|").map(async (id) => [id, (await getCachedNote(id))?.title ?? ""] as const))
      .then((entries) => { if (current) setCachedTitles(Object.fromEntries(entries)); });
    return () => { current = false; };
  }, [untitledIds]);

  const titleOf = (item: OfflineQueueItem) => bodyTitle(item) || cachedTitles[item.noteId] || t("unsentEdits.untitled");

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    try {
      await action();
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : t("unsentEdits.saveAsFailed"));
    } finally {
      setBusy(null);
      onChanged?.();
    }
  };

  const deliverCollab = async () => {
    const { deliverUnsentCollab } = await import("@/lib/yjsUnsentDelivery");
    await deliverUnsentCollab({ userId: getOfflineUserId(), username: "" }, actions.updateNoteInList);
  };

  const retry = (itemId?: string) => run(itemId ? `retry:${itemId}` : "retry", async () => {
    if (!itemId && collabNotes.length) await deliverCollab();
    const { pending } = await retryUnsentEdits(itemId);
    if (pending + waitingCollabNotes().length === 0) toast.success(t("unsentEdits.allSent"));
    else if (!itemId) toast.info(t("unsentEdits.stillFailing"));
  });

  const retryCollab = (note: UnsentCollabNote) => run(`retry:${note.name}`, async () => {
    await deliverCollab();
    if (waitingCollabNotes().some(({ name }) => name === note.name)) toast.info(t("unsentEdits.stillFailing"));
    else if (items.length + waitingCollabNotes().length === 0) toast.success(t("unsentEdits.allSent"));
  });

  /** 没有建成的笔记从页面上撤下；正开着的换成另存出来的那一篇。 */
  const withdrawCreated = (item: OfflineQueueItem, replacement: Note | null) => {
    if (item.type !== "createNote") return;
    actions.removeNoteFromList(item.noteId);
    actions.removeNoteTab(item.noteId);
    if (stateRef.current.activeNote?.id === item.noteId) actions.setActiveNote(replacement);
  };

  const saveAsNote = (item: OfflineQueueItem) => run(`save:${item.id}`, async () => {
    const note = await saveUnsentEditAsNote(item);
    withdrawCreated(item, note);
    toast.success(t("unsentEdits.savedAsNote", { title: note.title }));
    void syncNow();
  });

  const discard = async (item: OfflineQueueItem) => {
    const confirmed = await confirm({
      title: t("unsentEdits.discardTitle"),
      description: t("unsentEdits.discardHint", { title: titleOf(item) }),
      confirmText: t("unsentEdits.discard"),
      danger: true,
    });
    if (!confirmed) return;
    await run(`discard:${item.id}`, async () => {
      await discardUnsentEdit(item);
      withdrawCreated(item, null);
      void syncNow();
    });
  };

  const exportCopy = () => run("export", async () => {
    const readText = collabNotes.length ? (await import("@/lib/yjsUnsentDelivery")).readUnsentText : null;
    const collaborative = await Promise.all(collabNotes.map(async ({ name, noteId, since }) => ({
      noteId, title: cachedTitles[noteId] ?? "", since, content: await readText?.(name),
    })));
    await saveGeneratedFile(
      new Blob([exportQueueDiagnostics(collaborative.length ? { collaborative } : {})], { type: "application/json" }),
      `nowen-unsent-changes-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`,
    );
  });

  const icon = (key: string, Icon: typeof RefreshCw) => busy === key
    ? <Loader2 size={13} className="animate-spin" aria-hidden="true" />
    : <Icon size={13} aria-hidden="true" />;

  return (
    <section className="space-y-2" data-unsent-edits="">
      <div className="flex flex-wrap items-end justify-between gap-3 px-1">
        <div className="min-w-0 flex-1 basis-64">
          <h4 className="text-sm font-semibold text-tx-primary">{t("unsentEdits.title")}</h4>
          <p className="mt-0.5 text-xs leading-5 text-tx-secondary">{t("unsentEdits.hint")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" data-unsent-retry-all="" disabled={busy !== null} onClick={() => void retry()} className={buttonClass}>
            {icon("retry", RefreshCw)}{t("unsentEdits.retryAll")}
          </button>
          <button type="button" data-unsent-export="" disabled={busy !== null} onClick={() => void exportCopy()} className={buttonClass}>
            {icon("export", Download)}{t("unsentEdits.export")}
          </button>
        </div>
      </div>
      <SettingsBentoCard as="div" spotlight={false} className="overflow-hidden">
        <ul className="max-h-96 divide-y divide-app-border/60 overflow-y-auto">
          {items.map((item) => (
            <li key={item.id} data-unsent-edit={item.noteId} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1 basis-56">
                <p className="truncate text-sm font-medium text-tx-primary">{titleOf(item)}</p>
                <p className="mt-0.5 text-xs text-tx-secondary">
                  {t(`unsentEdits.kinds.${unsentEditKind(item)}`)} · {formatAppDateTime(item.enqueuedAt, undefined, undefined, i18n.language)}
                </p>
                <p className={cn("mt-0.5 break-words text-xs leading-5", needsAttention(item) ? "text-rose-700 dark:text-rose-300" : "text-amber-700 dark:text-amber-300")}>
                  {describeUnsentEdit(item)}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" data-unsent-retry="" disabled={busy !== null} onClick={() => void retry(item.id)} className={buttonClass}>
                  {icon(`retry:${item.id}`, RefreshCw)}{t("unsentEdits.retry")}
                </button>
                {canSaveAsNote(item) && (
                  <button type="button" data-unsent-save-as="" disabled={busy !== null} onClick={() => void saveAsNote(item)} className={buttonClass}>
                    {icon(`save:${item.id}`, FilePlus2)}{t("unsentEdits.saveAsNote")}
                  </button>
                )}
                {needsAttention(item) && (
                  <button type="button" data-unsent-discard="" disabled={busy !== null} onClick={() => void discard(item)} className={buttonClass}>
                    {icon(`discard:${item.id}`, Trash2)}{t("unsentEdits.discard")}
                  </button>
                )}
              </div>
            </li>
          ))}
          {collabNotes.map((note) => (
            <li key={note.name} data-unsent-edit={note.noteId} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1 basis-56">
                <p className="truncate text-sm font-medium text-tx-primary">{cachedTitles[note.noteId] || t("unsentEdits.untitled")}</p>
                <p className="mt-0.5 text-xs text-tx-secondary">
                  {t("unsentEdits.kinds.update")} · {formatAppDateTime(note.since, undefined, undefined, i18n.language)}
                </p>
                <p className="mt-0.5 text-xs leading-5 text-amber-700 dark:text-amber-300">{t("unsentEdits.queued")}</p>
              </div>
              <button type="button" data-unsent-retry="" disabled={busy !== null} onClick={() => void retryCollab(note)} className={buttonClass}>
                {icon(`retry:${note.name}`, RefreshCw)}{t("unsentEdits.retry")}
              </button>
            </li>
          ))}
        </ul>
      </SettingsBentoCard>
    </section>
  );
}

function bodyTitle(item: OfflineQueueItem): string {
  const title = (item.localPayload ?? item.body)?.title ?? item.note?.title;
  return typeof title === "string" ? title.trim() : "";
}
