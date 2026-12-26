import { useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import { useNarrowEditor } from "@/components/editors/useNarrowEditor";
import SlideCanvasView from "@/components/SlideCanvasView";
import { parsePptDeckJson } from "@/office/ir/presentation";

/** 只读显示整份演示文稿，一页接一页往下看。没有内容时不拿默认模板充数。 */
export default function DeckPreview({ content }: { content: string }) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const narrow = useNarrowEditor(rootRef, 820);
  const deck = useMemo(() => (content.trim() ? parsePptDeckJson(content) : null), [content]);
  if (!deck) return <p className="py-10 text-center text-sm text-tx-tertiary">{t("sharedReader.deckUnavailable")}</p>;
  const total = deck.slides.length;
  return (
    <div ref={rootRef} className="ppt-editor-root ppt-deck-preview" data-narrow={narrow}>
      {deck.slides.map((slide, index) => (
        <section
          key={slide.id}
          className="flex w-full justify-center"
          aria-label={t("pptEditor.slideAnnouncement", { index: index + 1, total, title: slide.title })}
        >
          <SlideCanvasView slide={slide} slideIndex={index} totalSlides={total} themeId={deck.theme} editable={false} />
        </section>
      ))}
    </div>
  );
}
