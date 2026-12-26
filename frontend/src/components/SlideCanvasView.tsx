import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Image as ImageIcon, Plus, X } from "lucide-react";

import { PPT_THEMES, type PptSlide, type PptThemeId } from "@/office/ir/presentation";
import "./PptDocumentEditor.css";

/** 一页幻灯片：编辑、放映和只读显示共用。 */
export default function SlideCanvasView({
  slide,
  slideIndex,
  totalSlides,
  themeId,
  editable,
  presenting = false,
  onPatchSlide,
  onPickImage,
}: {
  slide: PptSlide;
  slideIndex: number;
  totalSlides: number;
  themeId: PptThemeId;
  editable: boolean;
  presenting?: boolean;
  onPatchSlide?: (patch: Partial<PptSlide>) => void;
  onPickImage?: () => void;
}) {
  const { t } = useTranslation();
  const theme = PPT_THEMES[themeId] || PPT_THEMES["classic-light"];
  const styleVars = {
    "--ppt-bg": theme.bg,
    "--ppt-surface": theme.surface,
    "--ppt-text": theme.text,
    "--ppt-muted": theme.muted,
    "--ppt-accent": theme.accent,
    "--ppt-accent-soft": theme.accentSoft,
    "--ppt-border": theme.border,
  } as CSSProperties;

  const canEdit = editable && !presenting && Boolean(onPatchSlide);

  const updateBullet = (listKey: "bullets" | "rightBullets", idx: number, value: string) => {
    if (!onPatchSlide) return;
    const list = [...(slide[listKey] || [])];
    list[idx] = value;
    onPatchSlide({ [listKey]: list });
  };

  const addBullet = (listKey: "bullets" | "rightBullets", afterIdx?: number) => {
    if (!onPatchSlide) return;
    const list = [...(slide[listKey] || [])];
    const insertAt = afterIdx === undefined ? list.length : afterIdx + 1;
    list.splice(insertAt, 0, "");
    onPatchSlide({ [listKey]: list });
  };

  const removeBullet = (listKey: "bullets" | "rightBullets", idx: number) => {
    if (!onPatchSlide) return;
    const list = [...(slide[listKey] || [])];
    list.splice(idx, 1);
    onPatchSlide({ [listKey]: list });
  };

  const renderBulletList = (listKey: "bullets" | "rightBullets", labelPrefix: string) => {
    const items = slide[listKey] || [];
    return (
      <div className="flex flex-col gap-2 min-h-0 flex-1 overflow-y-auto pr-1">
        {items.length === 0 && !canEdit && (
          <p className="text-sm opacity-60">{t("pptEditor.emptyBullets")}</p>
        )}
        {items.map((item, idx) => (
          <div key={`${listKey}-${idx}`} className="flex items-start gap-2">
            <span
              aria-hidden="true"
              className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
              style={{ background: theme.accent }}
            />
            {canEdit ? (
              <>
                <input
                  type="text"
                  value={item}
                  aria-label={t("pptEditor.bulletLabel", { prefix: labelPrefix, index: idx + 1 })}
                  placeholder={t("pptEditor.bulletPlaceholder")}
                  onChange={(e) => updateBullet(listKey, idx, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      addBullet(listKey, idx);
                    } else if (e.key === "Backspace" && !item && items.length > 1) {
                      e.preventDefault();
                      removeBullet(listKey, idx);
                    }
                  }}
                  className="ppt-slide-input px-1.5 py-0.5 text-sm sm:text-base leading-relaxed"
                />
                <button
                  type="button"
                  onClick={() => removeBullet(listKey, idx)}
                  aria-label={t("pptEditor.deleteBullet", { prefix: labelPrefix, index: idx + 1 })}
                  className="mt-0.5 rounded p-1 opacity-55 hover:opacity-100 focus-visible:opacity-100"
                  style={{ color: theme.muted }}
                >
                  <X size={13} />
                </button>
              </>
            ) : (
              <span className={presenting ? "text-xl sm:text-2xl leading-relaxed" : "text-sm sm:text-base leading-relaxed"}>
                {item}
              </span>
            )}
          </div>
        ))}
        {canEdit && (
          <button
            type="button"
            onClick={() => addBullet(listKey)}
            className="mt-1 inline-flex w-fit items-center gap-1 rounded-md px-2 py-1 text-xs font-medium"
            style={{ background: theme.accentSoft, color: theme.accent }}
          >
            <Plus size={13} />
            {t("pptEditor.addBullet")}
          </button>
        )}
      </div>
    );
  };

  return (
    <div
      className={presenting ? "ppt-present-slide" : "ppt-slide-canvas"}
      style={styleVars}
      data-ppt-layout={slide.layout}
      data-ppt-theme={theme.id}
    >
      <div className="ppt-slide-top-bar" aria-hidden="true" />

      {slide.layout === "cover" ? (
        <div className="flex flex-1 flex-col items-center justify-center text-center gap-4 px-4">
          {canEdit ? (
            <input
              type="text"
              value={slide.title}
              aria-label={t("pptEditor.coverTitle")}
              placeholder={t("pptEditor.coverTitlePlaceholder")}
              onChange={(e) => onPatchSlide?.({ title: e.target.value })}
              className="ppt-slide-input text-center text-2xl sm:text-4xl font-bold px-2 py-1"
            />
          ) : (
            <h1 className={presenting ? "text-4xl sm:text-5xl font-bold leading-tight" : "text-2xl sm:text-4xl font-bold leading-tight"}>
              {slide.title || t("pptEditor.presentationTitle")}
            </h1>
          )}
          <div className="h-1 w-24 rounded-full" style={{ background: theme.accent }} aria-hidden="true" />
          {canEdit ? (
            <input
              type="text"
              value={slide.subtitle || ""}
              aria-label={t("pptEditor.coverSubtitle")}
              placeholder={t("pptEditor.coverSubtitlePlaceholder")}
              onChange={(e) => onPatchSlide?.({ subtitle: e.target.value })}
              className="ppt-slide-input text-center text-sm sm:text-lg px-2 py-1"
              style={{ color: theme.muted }}
            />
          ) : slide.subtitle ? (
            <p className={presenting ? "text-xl sm:text-2xl" : "text-sm sm:text-lg"} style={{ color: theme.muted }}>
              {slide.subtitle}
            </p>
          ) : null}
        </div>
      ) : slide.layout === "section" ? (
        <div className="flex flex-1 items-center gap-5 px-4">
          <div className="w-2 self-stretch my-8 rounded-full shrink-0" style={{ background: theme.accent }} aria-hidden="true" />
          <div className="flex-1 flex flex-col gap-3">
            {canEdit ? (
              <>
                <input
                  type="text"
                  value={slide.title}
                  aria-label={t("pptEditor.sectionTitle")}
                  placeholder={t("pptEditor.sectionTitlePlaceholder")}
                  onChange={(e) => onPatchSlide?.({ title: e.target.value })}
                  className="ppt-slide-input text-2xl sm:text-4xl font-bold px-2 py-1"
                />
                <input
                  type="text"
                  value={slide.subtitle || ""}
                  aria-label={t("pptEditor.sectionSubtitle")}
                  placeholder={t("pptEditor.sectionSubtitlePlaceholder")}
                  onChange={(e) => onPatchSlide?.({ subtitle: e.target.value })}
                  className="ppt-slide-input text-sm sm:text-lg px-2 py-1"
                  style={{ color: theme.muted }}
                />
              </>
            ) : (
              <>
                <h2 className={presenting ? "text-4xl sm:text-5xl font-bold" : "text-2xl sm:text-4xl font-bold"}>
                  {slide.title}
                </h2>
                {slide.subtitle && (
                  <p className={presenting ? "text-xl" : "text-base"} style={{ color: theme.muted }}>
                    {slide.subtitle}
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      ) : slide.layout === "quote" ? (
        <div className="flex flex-1 flex-col gap-4">
          {canEdit ? (
            <input
              type="text"
              value={slide.title}
              aria-label={t("pptEditor.slideTitle")}
              placeholder={t("pptEditor.quoteTitlePlaceholder")}
              onChange={(e) => onPatchSlide?.({ title: e.target.value })}
              className="ppt-slide-input text-lg sm:text-xl font-bold px-1.5 py-0.5"
              style={{ color: theme.accent }}
            />
          ) : (
            <h2 className={presenting ? "text-2xl font-bold" : "text-lg font-bold"} style={{ color: theme.accent }}>
              {slide.title}
            </h2>
          )}
          <div
            className="flex-1 rounded-xl p-6 flex flex-col justify-center gap-4 border"
            style={{ background: theme.surface, borderColor: theme.accent }}
          >
            {canEdit ? (
              <>
                <textarea
                  value={slide.quote || ""}
                  aria-label={t("pptEditor.quoteBody")}
                  placeholder={t("pptEditor.quotePlaceholder")}
                  rows={3}
                  onChange={(e) => onPatchSlide?.({ quote: e.target.value })}
                  className="ppt-slide-textarea text-center text-lg sm:text-2xl italic leading-relaxed px-2 py-1 resize-none"
                />
                <input
                  type="text"
                  value={slide.quoteAuthor || ""}
                  aria-label={t("pptEditor.quoteSource")}
                  placeholder={t("pptEditor.quoteSourcePlaceholder")}
                  onChange={(e) => onPatchSlide?.({ quoteAuthor: e.target.value })}
                  className="ppt-slide-input text-right text-sm sm:text-base px-2 py-0.5"
                  style={{ color: theme.muted }}
                />
              </>
            ) : (
              <>
                <blockquote className={presenting ? "text-center text-3xl italic leading-relaxed" : "text-center text-xl italic leading-relaxed"}>
                  {slide.quote}
                </blockquote>
                {slide.quoteAuthor && (
                  <p className="text-right text-base" style={{ color: theme.muted }}>
                    {slide.quoteAuthor}
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      ) : slide.layout === "two-column" ? (
        <div className="flex flex-1 flex-col gap-4 min-h-0">
          {canEdit ? (
            <input
              type="text"
              value={slide.title}
              aria-label={t("pptEditor.slideTitle")}
              placeholder={t("pptEditor.pageTitlePlaceholder")}
              onChange={(e) => onPatchSlide?.({ title: e.target.value })}
              className="ppt-slide-input text-xl sm:text-2xl font-bold px-1.5 py-0.5 shrink-0"
            />
          ) : (
            <h2 className={presenting ? "text-3xl font-bold shrink-0" : "text-xl sm:text-2xl font-bold shrink-0"}>
              {slide.title}
            </h2>
          )}
          <div className="grid grid-cols-2 gap-4 flex-1 min-h-0">
            <div
              className="rounded-lg p-3.5 border flex flex-col gap-2 min-h-0"
              style={{ background: theme.surface, borderColor: theme.border }}
            >
              {renderBulletList("bullets", t("pptEditor.leftBullets"))}
            </div>
            <div
              className="rounded-lg p-3.5 border flex flex-col gap-2 min-h-0"
              style={{ background: theme.surface, borderColor: theme.border }}
            >
              {canEdit ? (
                <input
                  type="text"
                  value={slide.rightTitle || ""}
                  aria-label={t("pptEditor.rightTitle")}
                  placeholder={t("pptEditor.rightTitlePlaceholder")}
                  onChange={(e) => onPatchSlide?.({ rightTitle: e.target.value })}
                  className="ppt-slide-input text-sm sm:text-base font-semibold px-1.5 py-0.5 shrink-0"
                  style={{ color: theme.accent }}
                />
              ) : slide.rightTitle ? (
                <h3 className={presenting ? "text-xl font-semibold shrink-0" : "text-base font-semibold shrink-0"} style={{ color: theme.accent }}>
                  {slide.rightTitle}
                </h3>
              ) : null}
              {renderBulletList("rightBullets", t("pptEditor.rightBullets"))}
            </div>
          </div>
        </div>
      ) : slide.layout === "text-image" ? (
        <div className="flex flex-1 flex-col gap-4 min-h-0">
          {canEdit ? (
            <input
              type="text"
              value={slide.title}
              aria-label={t("pptEditor.slideTitle")}
              placeholder={t("pptEditor.textImageTitlePlaceholder")}
              onChange={(e) => onPatchSlide?.({ title: e.target.value })}
              className="ppt-slide-input text-xl sm:text-2xl font-bold px-1.5 py-0.5 shrink-0"
            />
          ) : (
            <h2 className={presenting ? "text-3xl font-bold shrink-0" : "text-xl sm:text-2xl font-bold shrink-0"}>
              {slide.title}
            </h2>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 flex-1 min-h-0">
            <div className="flex flex-col min-h-0">
              {renderBulletList("bullets", t("pptEditor.bullets"))}
            </div>
            <div
              className="rounded-lg border flex flex-col items-center justify-center p-2 gap-2 overflow-hidden min-h-0"
              style={{ background: theme.surface, borderColor: theme.border }}
            >
              {slide.imageUrl ? (
                <>
                  <img
                    src={slide.imageUrl}
                    alt={slide.imageAlt || slide.title || t("pptEditor.imageAltDefault")}
                    className="max-h-full max-w-full object-contain rounded flex-1 min-h-0"
                  />
                  {canEdit && (
                    <div className="flex w-full items-center gap-1.5 shrink-0">
                      <input
                        type="text"
                        value={slide.imageAlt || ""}
                        aria-label={t("pptEditor.imageAlt")}
                        placeholder={t("pptEditor.imageAltPlaceholder")}
                        onChange={(e) => onPatchSlide?.({ imageAlt: e.target.value })}
                        className="ppt-slide-input text-xs px-1.5 py-0.5 flex-1"
                        style={{ color: theme.muted }}
                      />
                      <button
                        type="button"
                        onClick={onPickImage}
                        className="rounded px-2 py-0.5 text-xs shrink-0"
                        style={{ background: theme.accentSoft, color: theme.accent }}
                      >
                        {t("pptEditor.replaceImage")}
                      </button>
                      <button
                        type="button"
                        onClick={() => onPatchSlide?.({ imageUrl: "", imageAlt: "" })}
                        aria-label={t("pptEditor.removeImage")}
                        className="rounded p-1 shrink-0"
                        style={{ color: theme.muted }}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  )}
                </>
              ) : canEdit ? (
                <button
                  type="button"
                  onClick={onPickImage}
                  className="flex flex-col items-center gap-2 rounded-lg px-4 py-6 text-xs font-medium"
                  style={{ color: theme.accent }}
                >
                  <ImageIcon size={28} />
                  <span>{t("pptEditor.uploadImage")}</span>
                </button>
              ) : (
                <span className="text-xs opacity-60">{t("pptEditor.emptyImage")}</span>
              )}
            </div>
          </div>
        </div>
      ) : (
        /* title-body & summary */
        <div className="flex flex-1 flex-col gap-3 min-h-0">
          {canEdit ? (
            <>
              <input
                type="text"
                value={slide.title}
                aria-label={t("pptEditor.slideTitle")}
                placeholder={t("pptEditor.pageTitlePlaceholder")}
                onChange={(e) => onPatchSlide?.({ title: e.target.value })}
                className="ppt-slide-input text-xl sm:text-2xl font-bold px-1.5 py-0.5 shrink-0"
              />
              <input
                type="text"
                value={slide.subtitle || ""}
                aria-label={t("pptEditor.pageSubtitle")}
                placeholder={t("pptEditor.pageSubtitlePlaceholder")}
                onChange={(e) => onPatchSlide?.({ subtitle: e.target.value })}
                className="ppt-slide-input text-xs sm:text-sm px-1.5 py-0.5 shrink-0"
                style={{ color: theme.muted }}
              />
            </>
          ) : (
            <>
              <h2 className={presenting ? "text-3xl font-bold shrink-0" : "text-xl sm:text-2xl font-bold shrink-0"}>
                {slide.title}
              </h2>
              {slide.subtitle && (
                <p className={presenting ? "text-lg shrink-0" : "text-sm shrink-0"} style={{ color: theme.muted }}>
                  {slide.subtitle}
                </p>
              )}
            </>
          )}
          <div
            className="flex-1 min-h-0 flex flex-col rounded-lg"
            style={
              slide.layout === "summary"
                ? {
                    background: theme.surface,
                    border: `1px solid ${theme.accent}`,
                    padding: "14px 16px",
                  }
                : undefined
            }
          >
            {renderBulletList("bullets", t("pptEditor.bullets"))}
          </div>
        </div>
      )}

      <div className="ppt-slide-footer">
        <span>{t(`pptEditor.layouts.${slide.layout}`)}</span>
        <span>
          {slideIndex + 1} / {totalSlides}
        </span>
      </div>
    </div>
  );
}
