import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  BrainCircuit,
  ChevronRight,
  Copy,
  FileArchive,
  FileCode,
  FileSpreadsheet,
  FileText,
  FileType2,
  Folder,
  Globe,
  LayoutTemplate,
  Link2,
  Lock,
  MoreHorizontal,
  Presentation,
  Upload,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { KnowledgeTreeImportKind } from "@/components/knowledgeTreeImport";
import type { KnowledgeTreeInlineCreateKind } from "@/lib/knowledgeTreeInlineCreate";
import { duplicateKnowledgeTreeNoteAsChild, resolveDuplicableKnowledgeTreeNote } from "@/lib/knowledgeTreeDuplicateAsChild";
import { revealCreatedKnowledgeTreeNote } from "@/lib/knowledgeTreeCreateVisibility";
import { toast } from "@/lib/toast";
import { isExcelCreationEnabled } from "@/lib/excelApi";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { swallowTapClick } from "@/lib/swallowTapClick";

const KNOWLEDGE_TREE_CHANGED_EVENT = "nowen:knowledge-tree-changed";

const CREATE_MENU_WIDTH = 224;

/** 高频核心新建项：一级直接展示，一次点击即达 */
const PRIMARY_CREATE_ITEMS = [
  { kind: "note", label: "knowledgeTreeUi.richTextDocument", icon: FileText },
  { kind: "word", label: "note.contextMenu.wordDocument", icon: FileType2 },
  { kind: "markdown", label: "note.contextMenu.markdownDocument", icon: FileCode },
] as const;

const FOLDER_CREATE_ITEM = { kind: "folder", label: "note.contextMenu.folder", icon: Folder } as const;

/** 低频扩展新建项：收纳入“更多类型”手风琴，减少视觉噪声 */
const MORE_CREATE_ITEMS = [
  { kind: "ppt", label: "note.contextMenu.pptDocument", icon: Presentation },
  { kind: "plaintext", label: "note.format.plainTextDocument", icon: FileText },
  { kind: "mindmap", label: "note.contextMenu.mindmap", icon: BrainCircuit },
] as const;

const EXCEL_CREATE_ITEM = { kind: "excel", label: "note.contextMenu.excelDocument", icon: FileSpreadsheet } as const;

/** 导入类入口：统一收纳入“导入内容”手风琴 */
const IMPORT_ITEMS = [
  { kind: "markdown", label: "knowledgeTreeUi.importMarkdown", icon: FileCode },
  { kind: "markdown-zip", label: "knowledgeTreeUi.importZip", icon: FileArchive },
  { kind: "word", label: "knowledgeTreeUi.importWord", icon: FileType2 },
  { kind: "ppt", label: "knowledgeTreeUi.importPpt", icon: Presentation },
  { kind: "sheet", label: "knowledgeTreeUi.importSheet", icon: FileSpreadsheet },
  { kind: "html", label: "htmlNoteFormat.import.menu", icon: Globe },
  { kind: "wechat", label: "knowledgeTreeUi.importWechat", icon: Link2 },
] as const;

export interface KnowledgeTreeCreateMenuState {
  parentId: string | null;
  anchor: DOMRect;
}

interface KnowledgeTreeCreateDropdownProps {
  menu: KnowledgeTreeCreateMenuState | null;
  align?: "left" | "right";
  ignoreTriggerRef?: React.RefObject<HTMLElement | null>;
  ariaLabel?: string;
  onClose: () => void;
  onCreate: (parentId: string | null, kind: KnowledgeTreeInlineCreateKind) => void;
  onCreateFromTemplate: (parentId: string | null) => void;
  onCreateEncrypted?: (parentId: string | null) => void;
  onImport: (parentId: string | null, kind: KnowledgeTreeImportKind) => void;
}

type ExpandedSection = "more" | "import" | null;

function menuPosition(
  anchor: DOMRect,
  menuHeight: number,
  align: "left" | "right" = "right",
): React.CSSProperties {
  const viewportWidth = typeof window === "undefined" ? 1024 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 768 : window.innerHeight;
  const maxHeight = Math.max(0, viewportHeight - 16);
  const measuredHeight = Math.min(menuHeight, maxHeight);
  const below = anchor.bottom + 6;
  const top = below + measuredHeight <= viewportHeight - 8
    ? below
    : Math.max(8, anchor.top - measuredHeight - 6);
  const preferredLeft = align === "left" ? anchor.left : anchor.right - CREATE_MENU_WIDTH;
  const left = Math.min(
    Math.max(8, preferredLeft),
    Math.max(8, viewportWidth - CREATE_MENU_WIDTH - 8),
  );
  return { top, left, width: CREATE_MENU_WIDTH, maxHeight };
}

function itemIconClass(kind: string): string {
  if (kind === "markdown") return "text-emerald-500";
  if (kind === "word") return "text-blue-500";
  if (kind === "ppt") return "text-orange-500";
  if (kind === "excel") return "text-emerald-600";
  if (kind === "folder") return "text-amber-500";
  return "text-accent-primary";
}

export function KnowledgeTreeCreateDropdown({
  menu,
  align = "right",
  ignoreTriggerRef,
  ariaLabel,
  onClose,
  onCreate,
  onCreateFromTemplate,
  onCreateEncrypted,
  onImport,
}: KnowledgeTreeCreateDropdownProps) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<React.CSSProperties | null>(null);
  const [canDuplicateAsChild, setCanDuplicateAsChild] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [excelEnabled, setExcelEnabled] = useState(false);
  const [expandedSection, setExpandedSection] = useState<ExpandedSection>(null);

  useEffect(() => {
    setExpandedSection(null);
    if (!menu) return;
    let cancelled = false;
    void isExcelCreationEnabled().then((enabled) => { if (!cancelled) setExcelEnabled(enabled); });
    return () => { cancelled = true; };
  }, [menu]);

  useEffect(() => {
    let cancelled = false;
    setCanDuplicateAsChild(false);
    const sourceNodeId = menu?.parentId;
    if (!sourceNodeId) return () => { cancelled = true; };

    void resolveDuplicableKnowledgeTreeNote(sourceNodeId)
      .then((source) => {
        if (!cancelled) setCanDuplicateAsChild(Boolean(source));
      })
      .catch(() => {
        if (!cancelled) setCanDuplicateAsChild(false);
      });

    return () => { cancelled = true; };
  }, [menu?.parentId]);

  useLayoutEffect(() => {
    if (!menu || !menuRef.current) {
      setPosition(null);
      return;
    }
    const next = menuPosition(menu.anchor, menuRef.current.scrollHeight, align);
    setPosition((current) => (
      current
      && current.top === next.top
      && current.left === next.left
      && current.width === next.width
      && current.maxHeight === next.maxHeight
        ? current
        : next
    ));
  }, [align, menu, canDuplicateAsChild, expandedSection, excelEnabled, t]);

  useEffect(() => {
    if (!menu) return;
    const closeFromPointer = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target)) return;
      if (target instanceof Node && ignoreTriggerRef?.current?.contains(target)) return;
      if (event.pointerType !== "mouse") swallowTapClick();
      onClose();
    };
    const closeFromKeyboard = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    const closeFromScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target)) return;
      onClose();
    };
    window.addEventListener("pointerdown", closeFromPointer, true);
    window.addEventListener("keydown", closeFromKeyboard, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("scroll", closeFromScroll, true);
    return () => {
      window.removeEventListener("pointerdown", closeFromPointer, true);
      window.removeEventListener("keydown", closeFromKeyboard, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("scroll", closeFromScroll, true);
    };
  }, [ignoreTriggerRef, menu, onClose]);

  useMobileBackClose(!!menu, onClose);

  const duplicateAsChild = useCallback(async () => {
    const sourceNodeId = menu?.parentId;
    if (!sourceNodeId || duplicating) return;
    setDuplicating(true);
    onClose();
    try {
      const duplicated = await duplicateKnowledgeTreeNoteAsChild(sourceNodeId);
      revealCreatedKnowledgeTreeNote(sourceNodeId, duplicated.treeNodeId);
      window.dispatchEvent(new CustomEvent(KNOWLEDGE_TREE_CHANGED_EVENT, {
        detail: { reason: "note-duplicated-as-child", parentId: sourceNodeId },
      }));
      toast.success(t("knowledgeTreeUi.copyCreated"));
    } catch (caughtError: unknown) {
      const error = caughtError as Error & { code?: string };
      toast.error(error?.message || t("knowledgeTreeUi.copyFailed"));
    } finally {
      setDuplicating(false);
    }
  }, [duplicating, menu?.parentId, onClose, t]);

  const toggleSection = (section: Exclude<ExpandedSection, null>) => {
    setExpandedSection((current) => (current === section ? null : section));
  };

  if (!menu || typeof document === "undefined") return null;

  const moreItems = [...MORE_CREATE_ITEMS, ...(excelEnabled ? [EXCEL_CREATE_ITEM] : [])];
  const itemButtonClass =
    "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-tx-secondary transition-colors hover:bg-app-hover hover:text-tx-primary focus-visible:bg-app-hover focus-visible:text-tx-primary focus-visible:outline-2 focus-visible:outline-accent-primary focus:outline-none";

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel || (menu.parentId ? t("knowledgeTreeUi.createOrCopy") : t("knowledgeTreeUi.createRoot"))}
      className="fixed z-[420] overflow-y-auto overscroll-contain rounded-lg border border-app-border bg-app-bg p-1.5 shadow-xl"
      style={position || { left: 8, top: 8, width: CREATE_MENU_WIDTH, visibility: "hidden" }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {/* 1. 高频核心创建（4 项直出） */}
      {PRIMARY_CREATE_ITEMS.map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.kind}
            type="button"
            role="menuitem"
            className={itemButtonClass}
            onClick={() => onCreate(menu.parentId, item.kind)}
          >
            <Icon size={15} className={itemIconClass(item.kind)} />
            <span>{t(item.label)}</span>
          </button>
        );
      })}
      <button
        type="button"
        role="menuitem"
        className={itemButtonClass}
        onClick={() => onCreate(menu.parentId, FOLDER_CREATE_ITEM.kind)}
      >
        <Folder size={15} className="text-amber-500" />
        <span>{t(FOLDER_CREATE_ITEM.label)}</span>
      </button>

      <div className="my-1 border-t border-app-border" />

      {/* 2. 模板与副本 */}
      <button
        type="button"
        role="menuitem"
        className={itemButtonClass}
        onClick={() => onCreateFromTemplate(menu.parentId)}
      >
        <LayoutTemplate size={15} className="text-violet-500" />
        <span>{t("note.contextMenu.fromTemplate")}</span>
      </button>

      {canDuplicateAsChild && menu.parentId && (
        <button
          type="button"
          role="menuitem"
          disabled={duplicating}
          className={`${itemButtonClass} disabled:cursor-wait disabled:opacity-50`}
          onClick={() => { void duplicateAsChild(); }}
        >
          <Copy size={15} className="text-sky-500" />
          <span>{t("note.contextMenu.duplicate")}</span>
        </button>
      )}

      <div className="my-1 border-t border-app-border" />

      {/* 3. 低频扩展类型（手风琴折叠） */}
      <button
        type="button"
        aria-expanded={expandedSection === "more"}
        aria-controls="nowen-create-menu-more"
        className={`${itemButtonClass} justify-between`}
        onClick={() => toggleSection("more")}
      >
        <span className="inline-flex items-center gap-2">
          <MoreHorizontal size={15} className="text-tx-tertiary" />
          <span>{t("knowledgeTreeUi.moreTypes")}</span>
        </span>
        <ChevronRight
          size={14}
          aria-hidden="true"
          className={`text-tx-tertiary transition-transform duration-150 ${expandedSection === "more" ? "rotate-90" : ""}`}
        />
      </button>
      {expandedSection === "more" && (
        <div
          id="nowen-create-menu-more"
          role="group"
          aria-label={t("knowledgeTreeUi.moreCreateTypes")}
          className="mt-0.5 space-y-0.5 rounded-md bg-app-surface/70 p-1 pl-2"
        >
          {moreItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.kind}
                type="button"
                role="menuitem"
                className={itemButtonClass}
                onClick={() => onCreate(menu.parentId, item.kind)}
              >
                <Icon size={14} className={itemIconClass(item.kind)} />
                <span>{t(item.label)}</span>
              </button>
            );
          })}
          {onCreateEncrypted && (
            <button
              type="button"
              role="menuitem"
              className={itemButtonClass}
              onClick={() => onCreateEncrypted(menu.parentId)}
            >
              <Lock size={14} className="text-amber-500" />
              <span>{t("note.contextMenu.encryptedNote")}</span>
            </button>
          )}
        </div>
      )}

      {/* 4. 导入外部内容（手风琴折叠） */}
      <button
        type="button"
        aria-expanded={expandedSection === "import"}
        aria-controls="nowen-create-menu-import"
        className={`${itemButtonClass} justify-between`}
        onClick={() => toggleSection("import")}
      >
        <span className="inline-flex items-center gap-2">
          <Upload size={15} className="text-sky-500" />
          <span>{t("knowledgeTreeUi.importContent")}</span>
        </span>
        <ChevronRight
          size={14}
          aria-hidden="true"
          className={`text-tx-tertiary transition-transform duration-150 ${expandedSection === "import" ? "rotate-90" : ""}`}
        />
      </button>
      {expandedSection === "import" && (
        <div
          id="nowen-create-menu-import"
          role="group"
          aria-label={t("knowledgeTreeUi.importExternal")}
          className="mt-0.5 space-y-0.5 rounded-md bg-app-surface/70 p-1 pl-2"
        >
          {IMPORT_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.kind}
                type="button"
                role="menuitem"
                className={itemButtonClass}
                onClick={() => onImport(menu.parentId, item.kind)}
              >
                <Icon
                  size={14}
                  className={item.kind === "markdown"
                    ? "text-emerald-500"
                    : item.kind === "markdown-zip"
                      ? "text-amber-500"
                      : item.kind === "word"
                        ? "text-violet-500"
                        : item.kind === "ppt"
                          ? "text-orange-500"
                          : item.kind === "sheet"
                            ? "text-emerald-600"
                            : item.kind === "html"
                              ? "text-rose-500"
                              : "text-sky-500"}
                />
                <span>{t(item.label)}</span>
              </button>
            );
          })}
          <p className="px-2 pb-0.5 pt-1 text-[10px] leading-snug text-tx-tertiary">
            {t("knowledgeTreeUi.dropHint")}
          </p>
        </div>
      )}
    </div>,
    document.body,
  );
}
