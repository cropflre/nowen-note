import React, { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, FileCode, FileText, Loader2, X } from "lucide-react";

import { api } from "@/lib/api";
import { openInternalNoteLink } from "@/lib/blockNavigation";
import { findHtmlAttachmentLinks } from "@/lib/htmlAttachmentNote";
import {
  loadHtmlAttachmentAsNote,
  submitHtmlAttachmentConversion,
  type HtmlAttachmentConvertItem,
  type HtmlAttachmentCreatedNote,
  type HtmlAttachmentPlacement,
  type HtmlAttachmentReplaceMode,
} from "@/lib/htmlAttachmentNotesApi";
import { knowledgeTreeApi, type KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { canWriteNote } from "@/lib/notePermissions";
import { cn } from "@/lib/utils";
import { useApp, useAppActions } from "@/store/AppContext";
import type { Note } from "@/types";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

export interface HtmlAttachmentConvertDialogProps {
  noteId: string;
  /** 从附件抽屉进入时只预选这一个附件。 */
  initialAttachmentId?: string;
  initialFilename?: string;
  onClose: () => void;
}

interface AttachmentRow {
  attachmentId: string;
  filename: string;
}

interface FolderOption {
  id: string;
  title: string;
  depth: number;
}

type Phase = "loading" | "load-error" | "ready" | "converting" | "done";

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

/** 读取错误上的字符串字段：接口错误带 code，普通异常只有 message。 */
function errorText(caught: unknown, field: "code" | "message"): string {
  const value = caught && typeof caught === "object" ? (caught as Record<string, unknown>)[field] : undefined;
  return typeof value === "string" ? value : "";
}

function isSourceEditable(note: Note): boolean {
  return canWriteNote(note)
    && note.isLocked !== 1
    && (note.contentFormat === "markdown" || note.contentFormat === "tiptap-json")
    && !/nowen-encrypted/i.test(note.content || "");
}

/** 可创建笔记的目录（与源笔记同一空间），按树的显示顺序展开并带缩进层级。 */
function writableFolders(nodes: KnowledgeTreeNode[], sourceNode: KnowledgeTreeNode | undefined): FolderOption[] {
  const children = new Map<string | null, KnowledgeTreeNode[]>();
  for (const node of nodes) {
    if (node.resourceType !== "notebook") continue;
    if (sourceNode && node.scopeKey !== sourceNode.scopeKey) continue;
    const parent = node.parentId && nodes.some((item) => item.id === node.parentId) ? node.parentId : null;
    children.set(parent, [...(children.get(parent) || []), node]);
  }
  const out: FolderOption[] = [];
  const visit = (parentId: string | null, depth: number) => {
    for (const node of children.get(parentId) || []) {
      if (node.access?.capabilities?.canCreate) out.push({ id: node.id, title: node.title, depth });
      if (depth < 32) visit(node.id, depth + 1);
    }
  };
  visit(null, 0);
  return out;
}

export default function HtmlAttachmentConvertDialog({
  noteId,
  initialAttachmentId,
  initialFilename,
  onClose,
}: HtmlAttachmentConvertDialogProps) {
  const { t } = useTranslation();
  const { state } = useApp();
  const actions = useAppActions();
  const [phase, setPhase] = useState<Phase>("loading");
  const [note, setNote] = useState<Note | null>(null);
  const [rows, setRows] = useState<AttachmentRow[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [placement, setPlacement] = useState<HtmlAttachmentPlacement>("child");
  const [folders, setFolders] = useState<FolderOption[] | null>(null);
  const [folderId, setFolderId] = useState("");
  const [childAllowed, setChildAllowed] = useState(true);
  const [replaceMode, setReplaceMode] = useState<HtmlAttachmentReplaceMode>("card");
  const [sourceEditable, setSourceEditable] = useState(true);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<HtmlAttachmentCreatedNote[]>([]);

  useEffect(() => {
    let cancelled = false;
    // 先让编辑器立即保存，再读取服务端最新正文与版本。
    window.dispatchEvent(new CustomEvent("nowen:before-note-switch"));
    void wait(180)
      .then(() => api.getNote(noteId))
      .then((latest) => {
        if (cancelled) return;
        const found: AttachmentRow[] = findHtmlAttachmentLinks(latest.content || "", latest.contentFormat || "tiptap-json")
          .map((link) => ({ attachmentId: link.attachmentId, filename: link.filename }));
        const initialId = initialAttachmentId?.toLowerCase();
        if (initialId && !found.some((row) => row.attachmentId === initialId)) {
          found.push({ attachmentId: initialId, filename: initialFilename || initialId });
        }
        const editable = isSourceEditable(latest);
        setNote(latest);
        setRows(found);
        setSelected(new Set(initialId ? [initialId] : found.map((row) => row.attachmentId)));
        setSourceEditable(editable);
        if (!editable) setReplaceMode("keep");
        setPhase("ready");
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setError(errorText(caught, "message") || String(caught));
        setPhase("load-error");
      });

    knowledgeTreeApi.list()
      .then(({ nodes }) => {
        if (cancelled) return;
        const sourceNode = nodes.find((node) => node.resourceType === "note" && node.resourceId === noteId);
        setChildAllowed(sourceNode?.access?.capabilities?.canCreate !== false);
        if (sourceNode?.access?.capabilities?.canCreate === false) setPlacement("notebook-root");
        setFolders(writableFolders(nodes, sourceNode));
      })
      .catch(() => { if (!cancelled) setFolders([]); });
    return () => { cancelled = true; };
  }, [noteId, initialAttachmentId, initialFilename]);

  const busy = phase === "converting";
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  const selectedRows = useMemo(() => rows.filter((row) => selected.has(row.attachmentId)), [rows, selected]);
  const canSubmit = phase === "ready"
    && !!note
    && selectedRows.length > 0
    && (placement !== "folder" || !!folderId);

  const describeError = (caught: unknown): string => {
    const code = errorText(caught, "code");
    const fallback = errorText(caught, "message") || String(caught);
    return code ? t(`htmlAttachmentNotes.errors.${code}`, { defaultValue: fallback }) : fallback;
  };

  const refreshAfterConvert = async (sourceChanged: boolean) => {
    window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", { detail: { reason: "html-attachment-convert" } }));
    if (sourceChanged) {
      try {
        const latest = await api.getNote(noteId);
        if (state.activeNote?.id === noteId) actions.setActiveNote(latest);
        actions.updateNoteInList({
          id: latest.id,
          title: latest.title,
          contentText: latest.contentText,
          updatedAt: latest.updatedAt,
          version: latest.version,
          notebookId: latest.notebookId,
          workspaceId: latest.workspaceId,
        });
        actions.updateNoteTab({ id: latest.id, title: latest.title, updatedAt: latest.updatedAt });
      } catch {
        // 列表刷新兜底；正文会在下次打开时读取服务端版本。
      }
    }
    actions.refreshNotes();
    actions.refreshNotebooks();
  };

  const handleConvert = async () => {
    if (!canSubmit || !note) return;
    setPhase("converting");
    setError(null);
    const items: HtmlAttachmentConvertItem[] = [];
    for (const row of selectedRows) {
      setProgress(t("htmlAttachmentNotes.reading", { name: row.filename }));
      try {
        const converted = await loadHtmlAttachmentAsNote(row.attachmentId, row.filename);
        items.push({
          attachmentId: row.attachmentId,
          title: (titles[row.attachmentId] || "").trim() || converted.title,
          content: converted.content,
          contentText: converted.contentText,
        });
      } catch (caught) {
        const key = errorText(caught, "message") === "HTML_CONVERT_FAILED" ? "htmlAttachmentNotes.parseFailed" : "htmlAttachmentNotes.readFailed";
        setError(t(key, { name: row.filename }));
        setPhase("ready");
        return;
      }
    }

    setProgress(t("htmlAttachmentNotes.converting", { done: 0, total: items.length }));
    const outcome = await submitHtmlAttachmentConversion(
      {
        sourceNoteId: note.id,
        sourceVersion: replaceMode === "keep" ? undefined : note.version,
        placement,
        targetParentId: placement === "folder" ? folderId : null,
        replaceMode,
      },
      items,
      (done) => setProgress(t("htmlAttachmentNotes.converting", { done, total: items.length })),
    );

    if (outcome.created.length > 0) await refreshAfterConvert(!!outcome.source?.changed);
    setCreated(outcome.created);
    if (outcome.error) {
      const message = describeError(outcome.error);
      setError(outcome.created.length > 0
        ? t("htmlAttachmentNotes.partial", { done: outcome.created.length, message })
        : message);
    }
    setPhase(outcome.created.length > 0 ? "done" : "ready");
  };

  const toggle = (attachmentId: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(attachmentId)) next.delete(attachmentId);
      else next.add(attachmentId);
      return next;
    });
  };

  const openCreated = (item: HtmlAttachmentCreatedNote) => {
    openInternalNoteLink(`note:${item.noteId}`);
    onClose();
  };

  const radioClass = (active: boolean, disabled = false) => cn(
    "flex items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors",
    active ? "border-accent-primary/50 bg-accent-primary/5 text-tx-primary" : "border-app-border text-tx-secondary",
    disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-app-hover",
  );

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/45 p-3 backdrop-blur-sm">
      <MobileBackClose onBack={() => { if (!busy) onClose(); }} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="html-attachment-convert-title"
        data-testid="html-attachment-convert-dialog"
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-app-border bg-app-elevated shadow-2xl"
      >
        <div className="flex items-center gap-3 border-b border-app-border px-5 py-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent-primary/10 text-accent-primary">
            <FileCode size={18} />
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="html-attachment-convert-title" className="truncate text-base font-semibold text-tx-primary">
              {t("htmlAttachmentNotes.title")}
            </h2>
            <p className="mt-0.5 text-xs text-tx-tertiary">{t("htmlAttachmentNotes.description")}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-lg p-2 text-tx-tertiary hover:bg-app-hover disabled:opacity-40"
            aria-label={t("htmlAttachmentNotes.cancel")}
          >
            <X size={17} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {phase === "loading" ? (
            <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-tx-tertiary">
              <Loader2 size={17} className="animate-spin" />{t("htmlAttachmentNotes.loading")}
            </div>
          ) : phase === "done" ? (
            <div className="space-y-3">
              <div className="flex items-start gap-2 rounded-xl border border-emerald-400/30 bg-emerald-500/10 p-4 text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
                <div>
                  <div className="font-semibold">{t("htmlAttachmentNotes.done", { count: created.length })}</div>
                  <div className="mt-1 text-xs">{t("htmlAttachmentNotes.doneHint")}</div>
                </div>
              </div>
              <div className="max-h-72 space-y-1.5 overflow-y-auto rounded-xl border border-app-border bg-app-bg/40 p-2">
                {created.map((item, index) => (
                  <div key={item.noteId} className="flex items-center gap-2 rounded-lg bg-app-surface px-3 py-2 text-sm">
                    <span className="w-6 shrink-0 text-right text-xs text-tx-tertiary">{index + 1}</span>
                    <FileText size={14} className="shrink-0 text-accent-primary" />
                    <span className="min-w-0 flex-1 truncate text-tx-secondary">{item.title}</span>
                    <button
                      type="button"
                      onClick={() => openCreated(item)}
                      className="shrink-0 rounded-md px-2 py-1 text-xs text-accent-primary hover:bg-accent-primary/10"
                    >
                      {t("htmlAttachmentNotes.openNote")}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : phase === "load-error" ? null : rows.length === 0 ? (
            <div className="flex min-h-32 items-center justify-center text-sm text-tx-tertiary">{t("htmlAttachmentNotes.empty")}</div>
          ) : (
            <div className="space-y-5">
              <section>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-tx-secondary">
                    {t("htmlAttachmentNotes.attachments", { selected: selectedRows.length, total: rows.length })}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setSelected(selectedRows.length === rows.length
                      ? new Set()
                      : new Set(rows.map((row) => row.attachmentId)))}
                    className="rounded-md px-2 py-1 text-xs text-accent-primary hover:bg-accent-primary/10 disabled:opacity-50"
                  >
                    {selectedRows.length === rows.length ? t("htmlAttachmentNotes.selectNone") : t("htmlAttachmentNotes.selectAll")}
                  </button>
                </div>
                <div className="max-h-64 space-y-1 overflow-y-auto rounded-xl border border-app-border bg-app-bg/40 p-2">
                  {rows.map((row) => {
                    const checked = selected.has(row.attachmentId);
                    return (
                      <div key={row.attachmentId} className={cn("flex flex-col gap-1.5 rounded-lg px-2.5 py-2 sm:flex-row sm:items-center", checked && "bg-accent-primary/5")}>
                        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={busy}
                            onChange={() => toggle(row.attachmentId)}
                            data-testid={`html-attachment-row-${row.attachmentId}`}
                            className="shrink-0"
                          />
                          <FileCode size={14} className="shrink-0 text-amber-500" />
                          <span className="min-w-0 truncate text-sm text-tx-secondary" title={row.filename}>{row.filename}</span>
                        </label>
                        <input
                          type="text"
                          value={titles[row.attachmentId] || ""}
                          disabled={busy || !checked}
                          maxLength={300}
                          onChange={(event) => setTitles((current) => ({ ...current, [row.attachmentId]: event.target.value }))}
                          placeholder={t("htmlAttachmentNotes.titlePlaceholder")}
                          aria-label={t("htmlAttachmentNotes.titlePlaceholder")}
                          className="w-full rounded-md border border-app-border bg-app-surface px-2 py-1 text-xs text-tx-primary placeholder:text-tx-tertiary disabled:opacity-50 sm:w-56"
                        />
                      </div>
                    );
                  })}
                </div>
              </section>

              <section>
                <div className="mb-2 text-xs font-medium text-tx-secondary">{t("htmlAttachmentNotes.placement")}</div>
                <div className="grid gap-2 sm:grid-cols-3">
                  {([
                    ["child", t("htmlAttachmentNotes.placementChild"), !childAllowed],
                    ["notebook-root", t("htmlAttachmentNotes.placementNotebookRoot"), false],
                    ["folder", t("htmlAttachmentNotes.placementFolder"), folders !== null && folders.length === 0],
                  ] as Array<[HtmlAttachmentPlacement, string, boolean]>).map(([value, label, disabled]) => (
                    <label key={value} className={radioClass(placement === value, disabled)}>
                      <input
                        type="radio"
                        name="html-attachment-placement"
                        value={value}
                        checked={placement === value}
                        disabled={busy || disabled}
                        onChange={() => setPlacement(value)}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
                {placement === "folder" && (
                  <select
                    value={folderId}
                    disabled={busy || !folders?.length}
                    onChange={(event) => setFolderId(event.target.value)}
                    aria-label={t("htmlAttachmentNotes.placementFolder")}
                    className="mt-2 w-full rounded-lg border border-app-border bg-app-surface px-3 py-2 text-sm text-tx-primary"
                  >
                    <option value="">
                      {folders === null ? t("htmlAttachmentNotes.folderLoading") : folders.length ? t("htmlAttachmentNotes.folderPlaceholder") : t("htmlAttachmentNotes.noFolders")}
                    </option>
                    {(folders || []).map((folder) => (
                      <option key={folder.id} value={folder.id}>{`${"\u3000".repeat(folder.depth)}${folder.title}`}</option>
                    ))}
                  </select>
                )}
              </section>

              <section>
                <div className="mb-2 text-xs font-medium text-tx-secondary">{t("htmlAttachmentNotes.replaceMode")}</div>
                <div className="grid gap-2 sm:grid-cols-3">
                  {([
                    ["card", t("htmlAttachmentNotes.replaceCard"), !sourceEditable],
                    ["link", t("htmlAttachmentNotes.replaceLink"), !sourceEditable],
                    ["keep", t("htmlAttachmentNotes.replaceKeep"), false],
                  ] as Array<[HtmlAttachmentReplaceMode, string, boolean]>).map(([value, label, disabled]) => (
                    <label key={value} className={radioClass(replaceMode === value, disabled)}>
                      <input
                        type="radio"
                        name="html-attachment-replace-mode"
                        value={value}
                        checked={replaceMode === value}
                        disabled={busy || disabled}
                        onChange={() => setReplaceMode(value)}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
                {!sourceEditable && (
                  <p className="mt-2 text-xs text-tx-tertiary">{t("htmlAttachmentNotes.sourceReadOnly")}</p>
                )}
              </section>
            </div>
          )}

          {error && (
            <div role="alert" className="mt-4 flex items-start gap-2 rounded-xl border border-red-400/30 bg-red-500/10 p-3 text-sm text-red-600 dark:text-red-300">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-app-border px-5 py-3">
          {busy && <span className="mr-auto truncate text-xs text-tx-tertiary">{progress}</span>}
          {phase === "done" ? (
            <button type="button" onClick={onClose} className="rounded-lg bg-accent-primary px-4 py-2 text-sm font-medium text-white hover:opacity-90">
              {t("htmlAttachmentNotes.close")}
            </button>
          ) : (
            <>
              <button type="button" onClick={onClose} disabled={busy} className="rounded-lg px-4 py-2 text-sm text-tx-secondary hover:bg-app-hover disabled:opacity-50">
                {t("htmlAttachmentNotes.cancel")}
              </button>
              <button
                type="button"
                onClick={() => { void handleConvert(); }}
                disabled={!canSubmit}
                className="inline-flex items-center gap-2 rounded-lg bg-accent-primary px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {busy && <Loader2 size={15} className="animate-spin" />}
                {t("htmlAttachmentNotes.convert")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
