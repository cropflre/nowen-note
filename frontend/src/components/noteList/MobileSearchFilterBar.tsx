import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Folder, Star, Tag as TagIcon, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Tag } from "@/types";
import { countSearchFilters, EMPTY_SEARCH_FILTERS, type MobileSearchFilters, type MobileSearchResource } from "./mobileSearchFilters";

const RESOURCES: MobileSearchResource[] = ["all", "note", "diagram"];

export function MobileSearchFilterBar({ filters, onChange, tags, folderAvailable }: {
  filters: MobileSearchFilters;
  onChange: (filters: MobileSearchFilters) => void;
  tags: Tag[];
  folderAvailable: boolean;
}) {
  const { t } = useTranslation();
  const [tagsOpen, setTagsOpen] = useState(filters.tagIds.length > 0);
  const chip = (active: boolean) => cn(
    "inline-flex min-h-9 shrink-0 items-center gap-1 rounded-full border px-3 text-xs transition-colors",
    active ? "border-accent-primary/40 bg-accent-primary/10 text-accent-primary" : "border-app-border text-tx-secondary active:bg-app-hover",
  );
  const toggleTag = (id: string) => onChange({
    ...filters,
    tagIds: filters.tagIds.includes(id) ? filters.tagIds.filter((value) => value !== id) : [...filters.tagIds, id],
  });

  return (
    <div data-mobile-search-filters="" className="shrink-0 border-b border-app-border bg-app-surface md:hidden">
      <div className="hide-scrollbar flex items-center gap-1.5 overflow-x-auto px-3 py-2 touch-pan-x" role="group" aria-label={t("noteList.filters")}>
        {countSearchFilters(filters) > 0 && (
          <button type="button" className={chip(false)} onClick={() => { setTagsOpen(false); onChange(EMPTY_SEARCH_FILTERS); }}>
            <X size={13} />{t("mobileSearch.clearFilters")}
          </button>
        )}
        {folderAvailable && (
          <button type="button" aria-pressed={filters.currentFolder} className={chip(filters.currentFolder)} onClick={() => onChange({ ...filters, currentFolder: !filters.currentFolder })}>
            <Folder size={13} />{t("mobileSearch.currentFolder")}
          </button>
        )}
        <button type="button" aria-pressed={filters.favorite} className={chip(filters.favorite)} onClick={() => onChange({ ...filters, favorite: !filters.favorite })}>
          <Star size={13} />{t("noteList.favorite")}
        </button>
        {tags.length > 0 && (
          <button type="button" aria-expanded={tagsOpen} className={chip(filters.tagIds.length > 0)} onClick={() => setTagsOpen((open) => !open)}>
            <TagIcon size={13} />{t("noteList.tag")}{filters.tagIds.length > 0 && ` ${filters.tagIds.length}`}
          </button>
        )}
        <span className="h-5 w-px shrink-0 bg-app-border" aria-hidden="true" />
        {RESOURCES.map((resource) => (
          <button key={resource} type="button" aria-pressed={filters.resource === resource} className={chip(filters.resource === resource)} onClick={() => onChange({ ...filters, resource })}>
            {t(`mobileSearch.${resource}`)}
          </button>
        ))}
      </div>
      {tagsOpen && tags.length > 0 && (
        <div data-mobile-search-tags="" className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto px-3 pb-2">
          {tags.map((tag) => (
            <button key={tag.id} type="button" aria-pressed={filters.tagIds.includes(tag.id)} className={cn(chip(filters.tagIds.includes(tag.id)), "max-w-full")} onClick={() => toggleTag(tag.id)}>
              <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: tag.color }} />
              <span className="truncate">{tag.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
