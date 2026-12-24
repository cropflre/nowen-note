import { useTranslation } from "react-i18next";
import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { BrainCircuit, Loader2, Plus, Search, X } from "lucide-react";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import type { MindMapListItem } from "@/types";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

interface Props {
  open: boolean;
  workspaceId: string | null;
  onClose: () => void;
  onInsert: (id: string) => boolean;
}

export default function MindMapEmbedInsertDialog({ open, workspaceId, onClose, onInsert }: Props) {
  const { t } = useTranslation();
  const [items, setItems] = useState<MindMapListItem[]>([]);
  const [query, setQuery] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setError("");
    setQuery("");
    setItems([]);
    setBusy(true);
    api.getMindMaps(workspaceId).then((maps) => {
      if (alive) setItems(maps);
    }).catch(() => {
      if (alive) setError(t("editorTaskAudit.mindMapEmbedInsertDialog12"));
    }).finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, [open, workspaceId, t]);

  useEffect(() => {
    if (!open) return;
    const onEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [open, onClose]);

  const filtered = useMemo(() => items.filter((item) => item.workspaceId === workspaceId && item.title.toLowerCase().includes(query.trim().toLowerCase())), [items, query, workspaceId]);
  const insert = (id: string) => {
    if (onInsert(id)) { onClose(); return; }
    toast.error(t("editorTaskAudit.mindMapEmbedInsertDialog4"));
  };

  const create = async () => {
    const name = title.trim() || t("mindMap.untitled");
    setBusy(true);
    setError("");
    try {
      const created = await api.createMindMap({ title: name }, workspaceId);
      // If the editor became read-only while awaiting creation, the new map remains in the
      // library and is never silently deleted; the user can insert it later.
      insert(created.id);
    } catch {
      setError(t("editorTaskAudit.mindMapEmbedInsertDialog2"));
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[10001] flex items-center justify-center bg-black/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <MobileBackClose onBack={onClose} />
      <section role="dialog" aria-modal="true" aria-label={t("editorTaskAudit.mindMapEmbedInsertDialog6")} className="flex max-h-[min(80dvh,600px)] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-app-border bg-app-surface shadow-2xl">
        <header className="flex items-center justify-between border-b border-app-border px-4 py-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-semibold text-tx-primary"><BrainCircuit size={18} />{t("editorTaskAudit.mindMapEmbedInsertDialog6")}</h2>
            <p className="mt-0.5 text-xs text-tx-tertiary">{t("editorTaskAudit.mindMapEmbedInsertDialog14")}</p>
          </div>
          <button type="button" onClick={onClose} aria-label={t("taskTransfer.close")} className="rounded p-2 hover:bg-app-hover"><X size={17} /></button>
        </header>
        <div className="space-y-3 p-4">
          <label className="flex items-center gap-2 rounded-lg border border-app-border px-3 py-2">
            <Search size={16} className="text-tx-tertiary" />
            <input aria-label={t("editorTaskAudit.mindMapEmbedInsertDialog7")} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("editorTaskAudit.mindMapEmbedInsertDialog8")} className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
          </label>
          {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
        </div>
        <div className="min-h-24 flex-1 overflow-auto px-4 pb-4">
          {busy && !items.length ? <p className="flex items-center gap-2 text-sm text-tx-tertiary"><Loader2 size={14} className="animate-spin" />{t("mindMapCardI18n.loading")}</p>
            : filtered.length ? filtered.map((item) => (
              <button type="button" key={item.id} disabled={busy} onClick={() => insert(item.id)} className="flex w-full min-w-0 items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-tx-primary hover:bg-app-hover disabled:opacity-50">
                <BrainCircuit size={16} className="shrink-0 text-accent-primary" />
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                <span className="shrink-0 rounded-md bg-accent-primary/10 px-2 py-1 text-xs font-medium text-accent-primary">{t("tiptap.insertMenu")}</span>
              </button>
            )) : <p className="text-sm text-tx-tertiary">{t("editorTaskAudit.mindMapEmbedInsertDialog13")}</p>}
        </div>
        <footer className="flex flex-col gap-2 border-t border-app-border p-4 sm:flex-row">
          <input aria-label={t("editorTaskAudit.mindMapEmbedInsertDialog10")} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={100} placeholder={t("editorTaskAudit.mindMapEmbedInsertDialog10")} className="min-w-0 flex-1 rounded-lg border border-app-border bg-transparent px-3 py-2 text-sm outline-none" />
          <button type="button" disabled={busy} onClick={() => void create()} className="inline-flex items-center justify-center gap-2 rounded-lg bg-accent-primary px-4 py-2 text-sm text-white disabled:opacity-50">
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}{t("editorTaskAudit.mindMapEmbedInsertDialog9")}
          </button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
