import React, { useEffect, useRef, useState } from "react";
import { Pencil, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { useApp, useAppActions } from "@/store/AppContext";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import { useTranslation } from "react-i18next";
import "@/components/permission-dialog-playful.css";
import type { Note } from "@/types";

interface RenameContextNoteModalProps {
  noteId: string | null;
  initialTitle?: string;
  onClose: () => void;
}

export function buildRenameNoteMutation(
  note: Pick<Note, "version">,
  title: string,
): Pick<Note, "title" | "version"> {
  return { title, version: note.version };
}

export default function RenameContextNoteModal({
  noteId,
  initialTitle = "",
  onClose,
}: RenameContextNoteModalProps) {
  const { state } = useApp("activeNote");
  const actions = useAppActions();
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [title, setTitle] = useState(initialTitle);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [shakeTick, setShakeTick] = useState(0);

  const copy = {
    title: t("editorExtra.renameTitle"),
    placeholder: t("editorExtra.renamePlaceholder"),
    empty: t("editorExtra.renameEmpty"),
    locked: t("editorExtra.renameLocked"),
    success: t("editorExtra.renameSuccess"),
    failed: t("editorExtra.renameError"),
    save: t("editorExtra.save"),
  };

  useEffect(() => {
    if (!noteId) {
      setNote(null);
      setTitle("");
      setError("");
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError("");
    setTitle(initialTitle);

    api.getNote(noteId)
      .then((fresh) => {
        if (cancelled) return;
        setNote(fresh);
        setTitle(fresh.title || initialTitle || "");
      })
      .catch((err: any) => {
        if (cancelled) return;
        console.error("Failed to load note before rename:", err);
        toast.error(err?.message || copy.failed);
        onClose();
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [noteId, initialTitle]);

  useEffect(() => {
    if (!noteId || loading) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [noteId, loading]);

  useEffect(() => {
    if (!noteId) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [noteId, saving, onClose]);
  useMobileBackClose(!!noteId, () => { if (!saving) onClose(); });

  if (!noteId) return null;

  const normalizedTitle = title.trim();
  const unchanged = !!note && normalizedTitle === String(note.title || "").trim();
  const canSave = !!note && !!normalizedTitle && !loading && !saving && !unchanged;

  const handleSubmit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!note || loading || saving) return;

    if (!normalizedTitle) {
      setError(copy.empty);
      setShakeTick((n) => n + 1);
      inputRef.current?.focus();
      return;
    }
    if (note.isLocked === 1) {
      toast.warning(copy.locked);
      return;
    }
    if (unchanged) {
      onClose();
      return;
    }

    setSaving(true);
    setError("");
    try {
      const updated = await api.updateNote(
        note.id,
        buildRenameNoteMutation(note, normalizedTitle),
      );
      const nextTitle = updated?.title || normalizedTitle;
      const listPatch = {
        id: note.id,
        title: nextTitle,
        ...(typeof updated?.version === "number" ? { version: updated.version } : {}),
        ...(updated?.updatedAt ? { updatedAt: updated.updatedAt } : {}),
      };

      actions.updateNoteInList(listPatch);
      actions.updateNoteTab({
        id: note.id,
        title: nextTitle,
        ...(updated?.updatedAt ? { updatedAt: updated.updatedAt } : {}),
      });

      const currentActiveNote = state.activeNote;
      if (currentActiveNote && currentActiveNote.id === note.id) {
        actions.setActiveNote({
          ...currentActiveNote,
          title: nextTitle,
          ...(typeof updated?.version === "number" ? { version: updated.version } : {}),
          ...(updated?.updatedAt ? { updatedAt: updated.updatedAt } : {}),
        });
      }

      actions.refreshNotes();
      toast.success(copy.success);
      onClose();
    } catch (err: any) {
      console.error("Failed to rename note:", err);
      const message = err?.message || copy.failed;
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="nowen-perm-backdrop fixed inset-0 z-[110] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/45 backdrop-blur-sm"
        onClick={saving ? undefined : onClose}
      />
      <form
        role="dialog"
        aria-modal="true"
        onSubmit={handleSubmit}
        className="nowen-perm-panel relative w-full max-w-[430px] overflow-hidden rounded-3xl border border-app-border"
      >
        <div className="nowen-perm-header flex items-center justify-between px-5 pb-3 pt-5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="nowen-perm-emblem flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-accent-primary/10 text-accent-primary">
              <Pencil size={16} />
            </span>
            <span className="truncate text-base font-semibold text-tx-primary">{copy.title}</span>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="nowen-perm-close rounded-full p-1.5 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary disabled:opacity-40"
            aria-label={t("common.close")}
          >
            <X size={16} />
          </button>
        </div>

        <div key={shakeTick} className={`space-y-2 px-5 pb-5 pt-1 ${shakeTick > 0 && error ? "nowen-perm-shake" : ""}`}>
          <input
            ref={inputRef}
            type="text"
            value={title}
            disabled={loading || saving || note?.isLocked === 1}
            onChange={(event) => {
              setTitle(event.target.value);
              if (error) setError("");
            }}
            placeholder={copy.placeholder}
            className="w-full rounded-xl border border-app-border bg-app-bg px-3.5 py-2.5 text-sm text-tx-primary outline-none transition-colors placeholder:text-tx-tertiary focus:border-accent-primary focus:ring-2 focus:ring-accent-primary/20 disabled:cursor-not-allowed disabled:opacity-60"
          />
          {error && <p className="text-xs text-red-500">{error}</p>}
          {note?.isLocked === 1 && <p className="text-xs text-amber-500">{copy.locked}</p>}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-app-border/75 bg-app-hover/20 px-5 py-3">
          <Button type="button" variant="outline" size="sm" className="nowen-perm-pill rounded-full px-4" onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={!canSave || note?.isLocked === 1}
            className="nowen-perm-pill rounded-full bg-accent-primary px-4 text-white hover:bg-accent-primary/90 disabled:opacity-40"
          >
            {saving ? t("common.loading") : copy.save}
          </Button>
        </div>
      </form>
    </div>
  );
}
