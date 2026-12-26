import React, { useState, useRef, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { X, Hash, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useApp, useAppActions } from "@/store/AppContext";
import { api } from "@/lib/api";
import { Tag } from "@/types";
import TagColorPicker from "@/components/TagColorPicker";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

/** 标签名称最大长度 */
export const MAX_TAG_NAME_LENGTH = 30;

interface TagInputProps {
  noteId: string;
  noteTags: Tag[];
  onTagsChange?: (tags: Tag[]) => void;
  /** Mobile note metadata keeps at most three chips until the user enters tag editing. */
  mobileCompact?: boolean;
}

export default function TagInput({ noteId, noteTags, onTagsChange, mobileCompact = false }: TagInputProps) {
  const { t } = useTranslation();
  const { state } = useApp("tags");
  const actions = useAppActions();
  const [inputValue, setInputValue] = useState("");
  const [suggestions, setSuggestions] = useState<Tag[]>([]);
  const [isFocused, setIsFocused] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [isAdding, setIsAdding] = useState(false);
  const [isCompactViewport, setIsCompactViewport] = useState(() => (
    mobileCompact
    && typeof window !== "undefined"
    && window.matchMedia("(max-width: 639px)").matches
  ));
  const inputRef = useRef<HTMLInputElement>(null);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    if (!mobileCompact || typeof window === "undefined") {
      setIsCompactViewport(false);
      return;
    }
    const media = window.matchMedia("(max-width: 639px)");
    const sync = () => setIsCompactViewport(media.matches);
    sync();
    media.addEventListener?.("change", sync);
    return () => media.removeEventListener?.("change", sync);
  }, [mobileCompact]);

  // 过滤联想词
  useEffect(() => {
    if (inputValue.trim()) {
      const filtered = state.tags.filter(
        (t) =>
          t.name.toLowerCase().includes(inputValue.toLowerCase()) &&
          !noteTags.some((existing) => existing.id === t.id)
      );
      setSuggestions(filtered);
      setHighlightedIndex(-1);
    } else {
      setSuggestions([]);
      setHighlightedIndex(-1);
    }
  }, [inputValue, state.tags, noteTags]);

  // 添加标签到笔记
  const addTag = useCallback(async (tagName: string) => {
    const trimmed = tagName.trim();
    if (!trimmed || isAdding) return;

    // 长度校验
    if (trimmed.length > MAX_TAG_NAME_LENGTH) {
      toast.error(t("tags.nameTooLong", { defaultValue: "标签最多 {{count}} 个字符", count: MAX_TAG_NAME_LENGTH }));
      return;
    }

    // 防止重复
    if (noteTags.some((t) => t.name.toLowerCase() === trimmed.toLowerCase())) {
      setInputValue("");
      return;
    }

    setIsAdding(true);
    try {
      // 查找已存在的全局标签
      let tag = state.tags.find((t) => t.name.toLowerCase() === trimmed.toLowerCase());

      if (!tag) {
        // 创建新标签
        tag = await api.createTag({ name: trimmed });
        // 刷新全局标签列表
        const allTags = await api.getTags();
        actions.setTags(allTags);
      }

      // 关联到笔记
      await api.addTagToNote(noteId, tag.id);

      const newTags = [...noteTags, tag];
      onTagsChange?.(newTags);
      setInputValue("");
      setSuggestions([]);
    } catch (err) {
      console.error("Failed to add tag:", err);
      // 打好的名字留在输入框里，稍后可以直接再按一次
      toast.error(err instanceof Error && err.message ? err.message : t("common.operationFailed"));
    } finally {
      setIsAdding(false);
    }
  }, [noteId, noteTags, state.tags, isAdding, actions, onTagsChange, t]);

  // 移除标签
  const removeTag = useCallback(async (tagId: string) => {
    try {
      await api.removeTagFromNote(noteId, tagId);
      const newTags = noteTags.filter((t) => t.id !== tagId);
      onTagsChange?.(newTags);
      // 刷新全局标签计数
      const allTags = await api.getTags();
      actions.setTags(allTags);
    } catch (err) {
      console.error("Failed to remove tag:", err);
      toast.error(err instanceof Error && err.message ? err.message : t("common.operationFailed"));
    }
  }, [noteId, noteTags, actions, onTagsChange, t]);

  // 键盘事件
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (highlightedIndex >= 0 && highlightedIndex < suggestions.length) {
        addTag(suggestions[highlightedIndex].name);
      } else if (inputValue.trim()) {
        addTag(inputValue);
      }
    } else if (e.key === "Backspace" && inputValue === "" && noteTags.length > 0) {
      removeTag(noteTags[noteTags.length - 1].id);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      const maxIndex = inputValue.trim() && suggestions.length === 0 ? 0 : suggestions.length - 1;
      setHighlightedIndex((prev) => Math.min(prev + 1, maxIndex));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightedIndex((prev) => Math.max(prev - 1, -1));
    } else if (e.key === "Escape") {
      setInputValue("");
      setSuggestions([]);
      inputRef.current?.blur();
    }
  };

  const handleBlur = () => {
    blurTimerRef.current = setTimeout(() => setIsFocused(false), 200);
  };

  const handleFocus = () => {
    if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
    setIsFocused(true);
  };

  const compactCollapsed = mobileCompact && isCompactViewport && !isFocused;
  const visibleTags = compactCollapsed ? noteTags.slice(0, 3) : noteTags;
  const hiddenTagCount = compactCollapsed ? Math.max(0, noteTags.length - visibleTags.length) : 0;

  const expandCompactEditor = () => {
    if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
    setIsFocused(true);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const showDropdown = isFocused && inputValue.trim().length > 0;
  const hasExactMatch = suggestions.some((s) => s.name.toLowerCase() === inputValue.trim().toLowerCase());

  return (
    <div className="relative w-full tag-input-area">
      <div
        className={cn(
          "flex flex-wrap items-center gap-1 sm:gap-1.5",
          mobileCompact ? "px-0 py-1 sm:px-3 sm:py-1.5" : "px-2 py-1 sm:px-3 sm:py-1.5",
        )}
        onClick={() => {
          if (compactCollapsed && noteTags.length > 0) {
            expandCompactEditor();
            return;
          }
          inputRef.current?.focus();
        }}
      >
        <Hash className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-tx-tertiary shrink-0" />

        {/* 已有标签列表 */}
        <AnimatePresence mode="popLayout">
          {visibleTags.map((tag) => (
            <motion.span
              key={tag.id}
              layout
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.8 }}
              transition={{ type: "spring", stiffness: 500, damping: 30 }}
              className="inline-flex items-center gap-0.5 sm:gap-1 pl-1 sm:pl-2 pr-0.5 sm:pr-1 py-0 sm:py-0.5 rounded sm:rounded-md text-[10px] sm:text-[11px] leading-[1.4] font-medium group/tag cursor-default border transition-colors"
              style={{
                backgroundColor: tag.color + "15",
                borderColor: tag.color + "30",
                color: tag.color,
              }}
            >
              {compactCollapsed ? (
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: tag.color }}
                  aria-hidden="true"
                />
              ) : (
                <TagColorPicker
                  currentColor={tag.color}
                  size="sm"
                  onColorChange={async (color) => {
                    try {
                      const updated = await api.updateTag(tag.id, { color });
                      const newTags = noteTags.map((t) => t.id === tag.id ? { ...t, color } : t);
                      onTagsChange?.(newTags);
                      const allTags = await api.getTags();
                      actions.setTags(allTags);
                    } catch (err) {
                      console.error("Failed to update tag color:", err);
                      toast.error(err instanceof Error && err.message ? err.message : t("common.operationFailed"));
                    }
                  }}
                />
              )}
              <span className="max-w-[100px] truncate" title={tag.name}>{tag.name}</span>
              {!compactCollapsed && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    removeTag(tag.id);
                  }}
                  className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 opacity-100 sm:opacity-0 sm:group-hover/tag:opacity-100 transition-opacity"
                  aria-label={t("tags.removeTag", { defaultValue: "移除标签 {{name}}", name: tag.name })}
                >
                  <X size={9} />
                </button>
              )}
            </motion.span>
          ))}
        </AnimatePresence>

        {hiddenTagCount > 0 && (
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              expandCompactEditor();
            }}
            className="inline-flex h-5 shrink-0 items-center rounded-full bg-app-hover px-1.5 text-[10px] font-medium text-tx-tertiary active:bg-app-border sm:hidden"
            aria-label={t("tags.showMore", { defaultValue: "显示其余 {{count}} 个标签", count: hiddenTagCount })}
          >
            +{hiddenTagCount}
          </button>
        )}

        {/* 输入框：移动端已有标签时默认折叠为一个 +，点击后再进入完整编辑。 */}
        {compactCollapsed && noteTags.length > 0 ? (
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              expandCompactEditor();
            }}
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-tx-tertiary active:bg-app-hover sm:hidden"
            aria-label={t("tags.addTagPlaceholder")}
          >
            <Plus size={11} />
          </button>
        ) : (
          <input
            ref={inputRef}
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyDown}
            onFocus={handleFocus}
            onBlur={handleBlur}
            disabled={isAdding}
            maxLength={MAX_TAG_NAME_LENGTH}
            className="flex-1 min-w-[60px] sm:min-w-[80px] bg-transparent text-[10px] sm:text-[11px] text-tx-primary outline-none border-none focus:ring-0 focus:shadow-none placeholder:text-tx-tertiary no-focus-ring"
            placeholder={noteTags.length === 0 ? t('tags.addTagPlaceholder') : ""}
          />
        )}
      </div>

      {/* 联想下拉菜单 */}
      <AnimatePresence>
        {showDropdown && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.12 }}
            className="absolute z-50 top-full left-0 mt-1 w-56 max-h-44 overflow-y-auto bg-app-elevated border border-app-border rounded-lg shadow-xl"
          >
            {suggestions.map((tag, i) => (
              <button
                key={tag.id}
                onClick={() => addTag(tag.name)}
                className={`w-full text-left px-3 py-1.5 text-xs transition-colors flex items-center gap-2 ${
                  i === highlightedIndex
                    ? "bg-accent-primary/10 text-accent-primary"
                    : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
                }`}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: tag.color }}
                />
                <span className="flex-1 truncate">{tag.name}</span>
                {tag.noteCount !== undefined && (
                  <span className="text-[10px] text-tx-tertiary">{tag.noteCount}</span>
                )}
              </button>
            ))}

            {/* 如果没有精确匹配，显示"创建新标签"选项 */}
            {!hasExactMatch && inputValue.trim() && (
              <button
                onClick={() => addTag(inputValue)}
                className={`w-full text-left px-3 py-1.5 text-xs transition-colors flex items-center gap-2 border-t border-app-border ${
                  suggestions.length === 0 || highlightedIndex === suggestions.length
                    ? "bg-accent-primary/10 text-accent-primary"
                    : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
                }`}
              >
                <Plus size={12} className="shrink-0" />
                <span>
                  {t('tags.createTag', { name: inputValue.trim() })}
                </span>
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
