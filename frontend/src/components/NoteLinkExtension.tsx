import { useTranslation } from "react-i18next";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import {
  ArrowLeft,
  Code,
  FileText,
  Heading,
  Layers,
  Link2,
  List,
  Loader2,
  Plus,
  Quote,
  Search,
  SquareCheckBig,
  Type,
} from "lucide-react";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { parseNoteLinkQuery, type NoteTitleMode } from "@/lib/noteLinkSyntax";

export interface NoteSearchResult { id: string; title: string; notebookId: string; updatedAt: string; }
export interface NoteLinkBlockItem {
  blockId: string;
  blockType: "heading" | "paragraph" | "listItem" | "taskItem" | "blockquote" | "codeBlock" | string;
  parentBlockId: string | null;
  blockOrder: number;
  plainText: string;
  path: string;
}
export interface NoteLinkSelectionOptions {
  titleMode: NoteTitleMode;
  alias?: string;
  embed?: boolean;
}

interface NoteLinkMenuProps {
  editor?: Editor;
  position: { top: number; left: number };
  query: string;
  notebookId: string;
  initialEmbed?: boolean;
  onSelect: (note: NoteSearchResult, block?: NoteLinkBlockItem, options?: NoteLinkSelectionOptions) => void;
  onClose: () => void;
}

const blockIcons: Record<string, React.ComponentType<any>> = {
  heading: Heading,
  paragraph: Type,
  listItem: List,
  taskItem: SquareCheckBig,
  blockquote: Quote,
  codeBlock: Code,
};

const BLOCK_TYPE_LABELS: Record<string, string> = {
  heading: "标题",
  paragraph: "段落",
  listItem: "列表",
  taskItem: "待办",
  blockquote: "引用",
  codeBlock: "代码",
};

const BLOCK_TYPE_LABEL_KEYS: Record<string, string> = { heading: "heading", paragraph: "paragraph", listItem: "listItem", taskItem: "taskItem", blockquote: "quote", codeBlock: "code" };

export function NoteLinkMenu({
  position,
  query,
  notebookId,
  initialEmbed = false,
  onSelect,
  onClose,
}: NoteLinkMenuProps) {
  const { t } = useTranslation();
  const parsed = useMemo(() => parseNoteLinkQuery(query), [query]);
  const [results, setResults] = useState<NoteSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState<"search" | "blocks">("search");
  const [selectedNote, setSelectedNote] = useState<NoteSearchResult | null>(null);
  const [blocks, setBlocks] = useState<NoteLinkBlockItem[]>([]);
  const [blocksLoading, setBlocksLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [alias, setAlias] = useState(parsed.alias);
  const [embedMode, setEmbedMode] = useState(initialEmbed);
  const [blockSearch, setBlockSearch] = useState(parsed.blockFilter || "");
  const [blockCategory, setBlockCategory] = useState<"all" | "heading" | "content">("all");
  const [creating, setCreating] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const blockFilterInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => setAlias(parsed.alias), [parsed.alias]);
  useEffect(() => setEmbedMode(initialEmbed), [initialEmbed]);
  useEffect(() => {
    if (parsed.blockFilter !== undefined) setBlockSearch(parsed.blockFilter);
  }, [parsed.blockFilter]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const timer = setTimeout(() => {
      api.searchNotes(parsed.searchText, 12).then(
        (data) => alive && setResults(data || []),
        () => alive && setResults([]),
      ).finally(() => alive && setLoading(false));
    }, 180);
    return () => { alive = false; clearTimeout(timer); };
  }, [parsed.searchText]);

  const exact = results.some((item) => item.title.trim().toLowerCase() === parsed.searchText.toLowerCase());
  const canCreate = !!parsed.searchText && !exact;

  const filteredBlocks = useMemo(() => {
    const q = blockSearch.trim().toLowerCase();
    return blocks.filter((block) => {
      if (blockCategory === "heading" && block.blockType !== "heading") return false;
      if (blockCategory === "content" && block.blockType === "heading") return false;
      if (!q) return true;
      return (
        (block.plainText || "").toLowerCase().includes(q)
        || block.blockType.toLowerCase().includes(q)
        || (BLOCK_TYPE_LABELS[block.blockType] || "").includes(q)
        || (BLOCK_TYPE_LABELS[block.blockType] ? t(`editorExtra.${BLOCK_TYPE_LABEL_KEYS[block.blockType]}`).toLowerCase().includes(q) : false)
      );
    });
  }, [blocks, blockCategory, blockSearch, t]);

  useEffect(() => {
    setSelectedIndex((prev) => {
      const max = view === "search"
        ? Math.max(0, results.length + (canCreate ? 1 : 0) - 1)
        : Math.max(0, filteredBlocks.length);
      return Math.min(prev, max);
    });
  }, [canCreate, filteredBlocks.length, results.length, view]);

  const loadBlocks = useCallback(async (note: NoteSearchResult) => {
    setSelectedNote(note);
    setView("blocks");
    setBlocksLoading(true);
    setBlocks([]);
    setSelectedIndex(0);
    setBlockCategory("all");
    try {
      const data = await api.getNoteBlocks(note.id, 1000);
      setBlocks(data.blocks || []);
    } finally {
      setBlocksLoading(false);
    }
    queueMicrotask(() => blockFilterInputRef.current?.focus());
  }, []);

  const selectionOptions = useCallback((): NoteLinkSelectionOptions => ({
    titleMode: alias.trim() ? "alias" : "auto",
    ...(alias.trim() ? { alias: alias.trim() } : {}),
    ...(embedMode ? { embed: true } : {}),
  }), [alias, embedMode]);

  const createTarget = useCallback(async () => {
    if (!canCreate || creating) return;
    setCreating(true);
    try {
      const created = await api.createNote({
        notebookId,
        title: parsed.searchText,
        contentFormat: "tiptap-json",
        content: JSON.stringify({ type: "doc", content: [{ type: "paragraph" }] }),
        contentText: "",
      });
      onSelect(
        { id: created.id, title: created.title, notebookId: created.notebookId, updatedAt: created.updatedAt },
        undefined,
        selectionOptions(),
      );
    } finally { setCreating(false); }
  }, [canCreate, creating, notebookId, onSelect, parsed.searchText, selectionOptions]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (view === "blocks") setView("search");
        else onClose();
        return;
      }
      if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        setEmbedMode((v) => !v);
        return;
      }
      if (
        event.key === "Backspace"
        && view === "blocks"
        && !alias
        && !blockSearch
        && document.activeElement !== blockFilterInputRef.current
      ) {
        event.preventDefault();
        setView("search");
        return;
      }
      const count = view === "search" ? results.length + (canCreate ? 1 : 0) : filteredBlocks.length + 1;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        setSelectedIndex((value) => (value + delta + Math.max(1, count)) % Math.max(1, count));
      }
      if (event.key === "Enter") {
        event.preventDefault();
        if (view === "search") {
          if (loading) return; // 列表里还是上一次的结果：会链接到别的笔记，或给已有的笔记再建一篇同名的
          if (results[selectedIndex]) void loadBlocks(results[selectedIndex]);
          else if (canCreate && selectedIndex === results.length) void createTarget();
        } else if (selectedNote) {
          if (selectedIndex === 0) onSelect(selectedNote, undefined, selectionOptions());
          else if (filteredBlocks[selectedIndex - 1]) onSelect(selectedNote, filteredBlocks[selectedIndex - 1], selectionOptions());
        }
      }
    };
    document.addEventListener("keydown", handler, true);
    return () => document.removeEventListener("keydown", handler, true);
  }, [alias, blockSearch, canCreate, createTarget, filteredBlocks, loadBlocks, loading, onClose, onSelect, results, selectedIndex, selectedNote, selectionOptions, view]);

  useMobileBackClose(true, () => { if (view === "blocks") setView("search"); else onClose(); });

  useEffect(() => {
    const outside = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [onClose]);

  const modeSwitcher = (
    <div
      className="flex shrink-0 items-center rounded-md bg-app-hover/80 p-0.5 text-[10px]"
      title={t("editorExtra.switchLinkMode")}
    >
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setEmbedMode(false)}
        className={cn(
          "inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors",
          !embedMode ? "bg-app-surface text-accent-primary font-medium shadow-xs" : "text-tx-tertiary hover:text-tx-primary",
        )}
      >
        <Link2 size={11} />
        {t("editorExtra.link")}
      </button>
      <button
        type="button"
        data-note-link-embed-toggle=""
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setEmbedMode(true)}
        className={cn(
          "inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors",
          embedMode ? "bg-app-surface text-accent-primary font-medium shadow-xs" : "text-tx-tertiary hover:text-tx-primary",
        )}
      >
        <Layers size={11} />
        {t("editorExtra.embed")}
      </button>
    </div>
  );

  return (
    <div
      ref={rootRef}
      data-note-link-menu=""
      data-embed-mode={embedMode ? "true" : "false"}
      className="nowen-floating-pop fixed z-[110] w-[min(390px,calc(100vw-16px))] overflow-hidden rounded-xl border border-app-border bg-app-elevated shadow-2xl"
      style={{
        top: Math.min(position.top, window.innerHeight - 440),
        left: Math.max(8, Math.min(position.left, window.innerWidth - 398)),
      }}
    >
      {view === "search" ? (
        <>
          <div className="flex items-center gap-2 border-b border-app-border px-3 py-2">
            <Search size={14} className="shrink-0 text-tx-tertiary" />
            <span className="min-w-0 flex-1 truncate text-xs text-tx-primary">
              {parsed.searchText || (embedMode ? t("editorExtra.searchEmbed") : t("editorExtra.searchNote"))}
            </span>
            {parsed.alias && (
              <span className="rounded bg-app-hover px-1.5 py-0.5 text-[10px] text-tx-tertiary">
                {t("editorExtra.alias", { name: parsed.alias })}
              </span>
            )}
            {loading && <Loader2 size={13} className="shrink-0 animate-spin text-tx-tertiary" />}
            {modeSwitcher}
          </div>
          <div className="max-h-72 overflow-y-auto p-1">
            {results.map((note, index) => (
              <button
                key={note.id}
                type="button"
                onClick={() => void loadBlocks(note)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors",
                  index === selectedIndex ? "bg-accent-primary/10 text-accent-primary" : "text-tx-secondary hover:bg-app-hover",
                )}
              >
                <FileText size={14} className="shrink-0" />
                <span className="flex-1 truncate">{note.title || t("editorExtra.untitledNote")}</span>
                <span className="text-[10px] text-tx-tertiary">{t("editorExtra.chooseBlock")}</span>
              </button>
            ))}
            {canCreate && (
              <button
                type="button"
                onClick={() => void createTarget()}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors",
                  selectedIndex === results.length ? "bg-accent-primary/10 text-accent-primary" : "text-tx-secondary hover:bg-app-hover",
                )}
              >
                <Plus size={14} className="shrink-0" />
                <span className="flex-1 truncate">{t("editorExtra.createNamed", { name: parsed.searchText })}</span>
                {creating && <Loader2 size={13} className="animate-spin" />}
              </button>
            )}
            {!loading && results.length === 0 && !canCreate && (
              <div className="px-3 py-6 text-center text-xs text-tx-tertiary">
                {embedMode ? t("editorExtra.embedFindHint") : t("editorExtra.linkFindHint")}
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center gap-2 border-b border-app-border px-2 py-2">
            <button
              type="button"
              onClick={() => setView("search")}
              className="rounded p-1 hover:bg-app-hover"
              title={t("editorExtra.backSearch")}
            >
              <ArrowLeft size={14} />
            </button>
            <FileText size={14} className="shrink-0 text-tx-tertiary" />
            <span className="min-w-0 flex-1 truncate text-xs font-medium">{selectedNote?.title}</span>
            {blocksLoading && <Loader2 size={13} className="shrink-0 animate-spin text-tx-tertiary" />}
            {modeSwitcher}
          </div>

          <div className="space-y-1.5 border-b border-app-border px-3 py-2">
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1">
                <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-tx-tertiary" />
                <input
                  ref={blockFilterInputRef}
                  data-note-link-block-filter=""
                  value={blockSearch}
                  onChange={(event) => {
                    setBlockSearch(event.target.value);
                    setSelectedIndex(0);
                  }}
                  placeholder={t("editorExtra.filterBlocks")}
                  className="w-full rounded-md border border-app-border bg-app-surface py-1 pl-7 pr-2 text-xs outline-none focus:border-accent-primary"
                />
              </div>
              <div className="flex shrink-0 items-center rounded-md bg-app-hover/70 p-0.5 text-[10px]">
                {(["all", "heading", "content"] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => { setBlockCategory(cat); setSelectedIndex(0); }}
                    className={cn(
                      "rounded px-1.5 py-0.5 transition-colors",
                      blockCategory === cat ? "bg-app-surface text-accent-primary font-medium" : "text-tx-tertiary hover:text-tx-primary",
                    )}
                  >
                    {cat === "all" ? t("editorExtra.all") : cat === "heading" ? t("editorExtra.heading") : t("editorExtra.body")}
                  </button>
                ))}
              </div>
            </div>
            {!embedMode && (
              <input
                value={alias}
                onChange={(event) => setAlias(event.target.value)}
                placeholder={t("editorExtra.fixedAlias")}
                className="w-full rounded-md border border-app-border bg-app-surface px-2 py-1 text-xs outline-none focus:border-accent-primary"
              />
            )}
          </div>

          <div className="max-h-72 overflow-y-auto p-1">
            <button
              type="button"
              onClick={() => selectedNote && onSelect(selectedNote, undefined, selectionOptions())}
              className={cn(
                "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors",
                selectedIndex === 0 ? "bg-accent-primary/10 text-accent-primary" : "text-tx-secondary hover:bg-app-hover",
              )}
            >
              {embedMode ? <Layers size={14} className="shrink-0" /> : <FileText size={14} className="shrink-0" />}
              <span className="flex-1 truncate">
                {embedMode ? t("editorExtra.embedWhole") : t("editorExtra.linkWhole")}
              </span>
            </button>
            {filteredBlocks.map((block, index) => {
              const Icon = blockIcons[block.blockType] || Type;
              const isHeading = block.blockType === "heading";
              return (
                <button
                  key={block.blockId}
                  type="button"
                  onClick={() => selectedNote && onSelect(selectedNote, block, selectionOptions())}
                  className={cn(
                    "flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors",
                    selectedIndex === index + 1 ? "bg-accent-primary/10 text-accent-primary" : "text-tx-secondary hover:bg-app-hover",
                  )}
                >
                  <Icon size={13} className="mt-0.5 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate text-xs", isHeading && "font-medium")}>
                      {block.plainText || t("editorExtra.emptyBlock")}
                    </span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-[10px] text-tx-tertiary">
                      <span>{BLOCK_TYPE_LABEL_KEYS[block.blockType] ? t(`editorExtra.${BLOCK_TYPE_LABEL_KEYS[block.blockType]}`) : block.blockType}</span>
                      {embedMode && isHeading && (
                        <span className="rounded bg-accent-primary/10 px-1 py-0.2 text-[9px] text-accent-primary">
                          {t("editorExtra.embedSection")}
                        </span>
                      )}
                    </span>
                  </span>
                </button>
              );
            })}
            {!blocksLoading && filteredBlocks.length === 0 && blocks.length > 0 && (
              <div className="px-3 py-4 text-center text-xs text-tx-tertiary">{t("editorExtra.noBlocks")}</div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
