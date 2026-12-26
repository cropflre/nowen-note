import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import douyinBrand from "@/assets/community/brand-icons/douyin.png";
import douyinCode from "@/assets/community/nowen-lab-douyin.png";

export default function DouyinCommunityEntry({ className }: { className?: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0, width: 208, ready: false });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const trigger = buttonRef.current?.getBoundingClientRect();
      const card = cardRef.current;
      if (!trigger || !card) return;
      const width = Math.min(208, window.innerWidth - 24);
      const height = card.getBoundingClientRect().height;
      const left = Math.max(12, Math.min(trigger.left + trigger.width / 2 - width / 2, window.innerWidth - width - 12));
      const above = trigger.top - height - 8;
      const below = trigger.bottom + 8;
      const top = Math.max(12, Math.min(above >= 12 ? above : below, window.innerHeight - height - 12));
      setPosition({ left, top, width, ready: true });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  useMobileBackClose(open, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!buttonRef.current?.contains(target) && !cardRef.current?.contains(target)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    };
    const closeOnScroll = (event: Event) => {
      if (!cardRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("keydown", closeOnEscape, true);
    document.addEventListener("scroll", closeOnScroll, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("keydown", closeOnEscape, true);
      document.removeEventListener("scroll", closeOnScroll, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          if (!open) setPosition((previous) => ({ ...previous, ready: false }));
          setOpen((previous) => !previous);
        }}
        className={className}
      >
        <img src={douyinBrand} alt="" aria-hidden="true" width={16} height={16} className="h-4 w-4 shrink-0 object-contain" />
        {t("about.officialDouyin")}
      </button>
      {open && createPortal(
        <div
          ref={cardRef}
          id={id}
          role="dialog"
          aria-label={t("about.douyinQrLabel")}
          style={{ left: position.left, top: position.top, width: position.width, visibility: position.ready ? "visible" : "hidden" }}
          className="fixed z-[1000] rounded-2xl border border-app-border bg-app-elevated p-2.5 text-center text-tx-primary shadow-xl"
        >
          {/* Crop only the surrounding poster in the UI; the original scan pattern stays byte-for-byte intact. */}
          <svg viewBox="160 200 805 805" className="block w-full aspect-square overflow-hidden rounded-xl" role="img" aria-label={t("about.douyinQrLabel")}>
            <image href={douyinCode} x="0" y="0" width="1125" height="1680" />
          </svg>
          <p className="mt-2 text-xs font-semibold">NowenLabs</p>
          <p className="mt-0.5 text-[11px] leading-4 text-tx-secondary">{t("about.douyinScanHint")}</p>
        </div>,
        document.body,
      )}
    </>
  );
}
