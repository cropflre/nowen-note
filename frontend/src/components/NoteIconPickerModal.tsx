import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ImageIcon, Search, SmilePlus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { toast } from "@/lib/toast";
import { isImageIcon } from "@/lib/iconValue";
import { getCachedNoteIcon, refreshNoteIcons, setNoteIcon } from "@/lib/noteIcons";
import { ALL_NOTE_ICONS, getVirtualIconRows, searchNoteIcons } from "@/lib/noteIconRegistry";
import "@/components/permission-dialog-playful.css";

const PRESET_ICONS = [
  "📝", "📌", "📚", "💡", "✅", "⭐", "🔥", "🎯",
  "🚀", "💻", "🧠", "📅", "💼", "🏠", "❤️", "🔖",
  "📖", "✍️", "🗂️", "🔒", "🌱", "🎨", "📊", "🧩",
  "🔬", "🛠️", "🎵", "🌍", "💬", "📎", "🧪", "☕",
] as const;
const MAX_ICON_CODE_POINTS = 32;

interface NoteIconPickerModalProps {
  noteId: string | null;
  locked?: boolean;
  onClose: () => void;
  onSaved?: () => void;
}

export default function NoteIconPickerModal({
  noteId,
  locked = false,
  onClose,
  onSaved,
}: NoteIconPickerModalProps) {
  const { t } = useTranslation();
  const copy = {
    title: t("editorExtra.iconTitle"),
    subtitle: t("editorExtra.iconSubtitle"),
    common: t("editorExtra.iconCommon"),
    allIcons: t("editorExtra.iconAll"),
    searchPlaceholder: t("editorExtra.iconSearch"),
    noIcons: t("editorExtra.iconNone"),
    custom: t("editorExtra.iconCustom"),
    importedImage: t("editorExtra.iconImported"),
    importedImageHint: t("editorExtra.iconImportedHint"),
    placeholder: t("editorExtra.iconExample"),
    remove: t("editorExtra.iconRemove"),
    saving: t("editorExtra.iconSaving"),
    success: t("editorExtra.iconSuccess"),
    failed: t("editorExtra.iconFailed"),
    locked: t("editorExtra.iconLocked"),
    cancel: t("common.cancel"),
    save: t("common.save"),
    invalid: t("editorExtra.iconInvalid", { count: MAX_ICON_CODE_POINTS }),
  };
  const inputRef = useRef<HTMLInputElement>(null);
  const iconScrollRef = useRef<HTMLDivElement>(null);
  const [iconQuery, setIconQuery] = useState("");
  const [iconScrollTop, setIconScrollTop] = useState(0);
  const [icon, setIcon] = useState("");
  const [originalIcon, setOriginalIcon] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!noteId) return;
    let cancelled = false;
    const cached = getCachedNoteIcon(noteId) || "";
    setIcon(cached);
    setOriginalIcon(cached);
    setError("");
    setLoading(true);
    void refreshNoteIcons([noteId]).finally(() => {
      if (cancelled) return;
      const fresh = getCachedNoteIcon(noteId) || "";
      setIcon(fresh);
      setOriginalIcon(fresh);
      setLoading(false);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    });
    return () => {
      cancelled = true;
    };
  }, [noteId]);

  useEffect(() => {
    if (!noteId) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [noteId, onClose, saving]);
  useMobileBackClose(!!noteId, () => { if (!saving) onClose(); });

  const filteredIcons = useMemo(() => searchNoteIcons(iconQuery), [iconQuery]);
  const iconWindow = getVirtualIconRows(filteredIcons.length, iconScrollTop, 224);


  if (!noteId) return null;

  const normalizedIcon = icon.trim();
  const imageIcon = isImageIcon(normalizedIcon);
  const invalid = !imageIcon && (/\r|\n|\t/.test(normalizedIcon)
    || Array.from(normalizedIcon).length > MAX_ICON_CODE_POINTS);
  const unchanged = normalizedIcon === originalIcon.trim();

  const persist = async (value: string) => {
    if (saving || locked) return;
    const normalized = value.trim();
    if (!isImageIcon(normalized)
      && (/\r|\n|\t/.test(normalized) || Array.from(normalized).length > MAX_ICON_CODE_POINTS)) {
      setError(copy.invalid);
      inputRef.current?.focus();
      return;
    }

    setSaving(true);
    setError("");
    try {
      await setNoteIcon(noteId, normalized || null);
      toast.success(copy.success);
      onSaved?.();
      onClose();
    } catch (requestError: any) {
      const message = requestError?.code === "NOTE_LOCKED"
        ? copy.locked
        : (requestError?.message || copy.failed);
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="nowen-perm-backdrop fixed inset-0 z-[110] flex items-end justify-center sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-black/45 backdrop-blur-sm" onClick={saving ? undefined : onClose} />
      <form
        role="dialog"
        aria-modal="true"
        onSubmit={(event) => {
          event.preventDefault();
          if (!loading && !saving && !locked && !invalid && !unchanged) {
            void persist(normalizedIcon);
          }
        }}
        className="nowen-perm-panel relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-app-border sm:max-h-[90vh] sm:max-w-[480px] sm:rounded-3xl"
      >
        <div className="nowen-perm-header flex shrink-0 items-center justify-between px-5 pb-3 pt-5">
          <div className="flex min-w-0 items-center gap-3">
            <span
              key={normalizedIcon || "empty"}
              className="nowen-perm-emblem nowen-perm-badge flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-accent-primary/10 text-xl text-accent-primary"
            >
              {imageIcon ? (
                <img src={normalizedIcon} alt="" className="h-6 w-6 object-contain" draggable={false} />
              ) : normalizedIcon ? (
                normalizedIcon
              ) : (
                <SmilePlus size={19} />
              )}
            </span>
            <div className="min-w-0">
              <div className="truncate text-base font-semibold text-tx-primary">{copy.title}</div>
              <div className="mt-0.5 truncate text-xs text-tx-tertiary">{copy.subtitle}</div>
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="nowen-perm-close rounded-full p-1.5 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary disabled:opacity-40"
            aria-label={copy.cancel}
          >
            <X size={17} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-4 pt-1">
          {imageIcon && (
            <div className="flex items-center gap-3 rounded-2xl border border-accent-primary/20 bg-accent-primary/[0.06] p-3">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-app-border bg-app-bg">
                <img src={normalizedIcon} alt="" className="h-8 w-8 object-contain" draggable={false} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-xs font-medium text-tx-primary">
                  <ImageIcon size={13} className="shrink-0 text-accent-primary" />
                  {copy.importedImage}
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-tx-tertiary">{copy.importedImageHint}</p>
              </div>
            </div>
          )}

          <div className="text-xs font-medium text-tx-tertiary">{copy.common}</div>
          <div className="grid grid-cols-8 gap-1.5 sm:grid-cols-10">
            {PRESET_ICONS.map((preset) => {
              const selected = normalizedIcon === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  disabled={loading || saving || locked}
                  onClick={() => {
                    setIcon(preset);
                    setError("");
                  }}
                  className={`nowen-emoji-cell flex aspect-square items-center justify-center rounded-xl border text-xl ${selected
                    ? "border-accent-primary bg-accent-primary/12 shadow-sm"
                    : "border-app-border/70 bg-app-bg/70 hover:border-accent-primary/40 hover:bg-app-hover"}`}
                  aria-pressed={selected}
                >
                  {preset}
                </button>
              );
            })}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-tx-tertiary">
                {copy.allIcons} · <span className="font-mono tabular-nums">{filteredIcons.length}/{ALL_NOTE_ICONS.length}</span>
              </span>
              <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-full border border-app-border bg-app-bg px-3 py-1.5 sm:max-w-[260px]">
                <Search size={13} className="shrink-0 text-tx-tertiary" />
                <input
                  type="search"
                  value={iconQuery}
                  disabled={loading || saving || locked}
                  onChange={(event) => {
                    setIconQuery(event.target.value);
                    setIconScrollTop(0);
                    if (iconScrollRef.current) iconScrollRef.current.scrollTop = 0;
                  }}
                  placeholder={copy.searchPlaceholder}
                  className="min-w-0 flex-1 bg-transparent text-xs text-tx-primary outline-none placeholder:text-tx-tertiary"
                />
              </div>
            </div>
            <div
              ref={iconScrollRef}
              className="h-52 overflow-y-auto overscroll-contain rounded-2xl border border-app-border bg-app-bg/70"
              onScroll={(event) => setIconScrollTop(event.currentTarget.scrollTop)}
              data-note-icon-browser=""
            >
              {filteredIcons.length === 0 ? (
                <div className="flex h-full items-center justify-center text-xs text-tx-tertiary">{copy.noIcons}</div>
              ) : (
                <div className="relative" style={{ height: iconWindow.totalRows * 44 }}>
                  {Array.from({ length: Math.max(0, iconWindow.endRow - iconWindow.startRow) }, (_, offset) => {
                    const rowIndex = iconWindow.startRow + offset;
                    const rowIcons = filteredIcons.slice(rowIndex * 8, rowIndex * 8 + 8);
                    return (
                      <div
                        key={rowIndex}
                        className="absolute left-0 right-0 grid grid-cols-8 gap-1 px-1.5"
                        style={{ top: rowIndex * 44, height: 44 }}
                      >
                        {rowIcons.map((preset) => {
                          const selected = normalizedIcon === preset;
                          return (
                            <button
                              key={preset}
                              type="button"
                              disabled={loading || saving || locked}
                              onClick={() => {
                                setIcon(preset);
                                setError("");
                              }}
                              className={`nowen-emoji-cell m-0.5 flex items-center justify-center rounded-xl border text-xl ${selected
                                ? "border-accent-primary bg-accent-primary/12"
                                : "border-transparent hover:border-app-border hover:bg-app-hover"}`}
                              aria-label={preset}
                              aria-pressed={selected}
                            >
                              {preset}
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-tx-tertiary">{copy.custom}</span>
            <input
              ref={inputRef}
              type="text"
              value={imageIcon ? "" : icon}
              disabled={loading || saving || locked}
              onChange={(event) => {
                setIcon(event.target.value);
                if (error) setError("");
              }}
              placeholder={copy.placeholder}
              className="w-full rounded-xl border border-app-border bg-app-bg px-3.5 py-2 text-lg text-tx-primary outline-none transition-colors placeholder:text-sm placeholder:text-tx-tertiary focus:border-accent-primary focus:ring-2 focus:ring-accent-primary/20 disabled:cursor-not-allowed disabled:opacity-60"
            />
          </label>

          {invalid && <p className="text-xs text-red-500">{copy.invalid}</p>}
          {locked && <p className="text-xs text-amber-500">{copy.locked}</p>}
          {error && <p className="text-xs text-red-500">{error}</p>}
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-app-border/75 bg-app-hover/20 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={loading || saving || locked || !originalIcon}
            onClick={() => void persist("")}
            className="nowen-perm-pill rounded-full text-red-500 hover:bg-red-500/10 hover:text-red-600"
          >
            <Trash2 size={14} className="mr-1.5" />
            {copy.remove}
          </Button>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" className="nowen-perm-pill rounded-full px-4" onClick={onClose} disabled={saving}>
              {copy.cancel}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={loading || saving || locked || invalid || unchanged}
              className="nowen-perm-pill rounded-full bg-accent-primary px-4 text-white hover:bg-accent-primary/90 disabled:opacity-40"
            >
              {saving ? copy.saving : copy.save}
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}
