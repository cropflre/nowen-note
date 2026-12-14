import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";
import { isolatePointerEvents } from "@/components/diagram/isolateEvents";
import { FLOW_FONT_SIZE, FLOW_LINE_HEIGHT } from "@/lib/diagram/flowNode";
import { registerMobileBackHandler } from "@/lib/mobileBackNavigation";

/**
 * 编辑节点文字。桌面直接盖在节点上；手机固定在画布顶部，不会被键盘挡住。
 * 按屏幕像素排版，缩小画布后文字仍然看得清。
 */
export default function FlowTextEditor({ value, frame, zoom, isMobile, onSubmit, onCancel }: {
  value: string;
  /** 节点在画布容器里的中心和宽度，单位是屏幕像素。 */
  frame: { x: number; y: number; width: number };
  zoom: number;
  isMobile: boolean;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(value);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // 关闭时输入框失焦会再触发一次提交，只认第一次。
  const finishedRef = useRef(false);
  const finish = (action: () => void) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    action();
  };
  const submit = () => finish(() => onSubmit(draft.replace(/\s+$/, "")));
  const submitRef = useRef(submit);
  submitRef.current = submit;

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, []);
  useEffect(() => {
    if (isMobile) return registerMobileBackHandler("sheet", () => submitRef.current());
  }, [isMobile]);
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight + 4}px`;
  }, [draft, zoom, frame.width]);

  const textarea = (
    <textarea
      ref={inputRef}
      value={draft}
      rows={1}
      maxLength={2000}
      aria-label={t("diagram.flow.nodeText")}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={submit}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          finish(onCancel);
        } else if (event.key === "Enter" && !event.shiftKey && !isMobile) {
          event.preventDefault();
          submit();
        }
      }}
      className={isMobile
        ? "max-h-40 min-w-0 flex-1 resize-none rounded-lg border border-accent-primary bg-app-bg px-2 py-1.5 text-base text-tx-primary outline-none"
        : "block max-h-80 w-full resize-none overflow-y-auto rounded-md border-2 border-accent-primary bg-app-elevated px-1.5 py-1 text-center text-tx-primary shadow-lg outline-none"}
      style={isMobile ? undefined : {
        fontSize: Math.max(FLOW_FONT_SIZE, FLOW_FONT_SIZE * zoom),
        lineHeight: FLOW_LINE_HEIGHT / FLOW_FONT_SIZE,
      }}
    />
  );
  if (isMobile) {
    return (
      <div {...isolatePointerEvents} className="absolute left-2 right-2 top-2 z-40 flex items-end rounded-xl border border-app-border bg-app-elevated p-1.5 shadow-lg" data-flow-text-editor="true">
        {textarea}
        <button type="button" aria-label={t("common.confirm")} onClick={submit} className="ml-1.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent-primary text-tx-inverse">
          <Check size={18} />
        </button>
      </div>
    );
  }
  return (
    <div
      {...isolatePointerEvents}
      className="absolute z-40"
      data-flow-text-editor="true"
      style={{ left: frame.x, top: frame.y, width: Math.max(frame.width, 140), transform: "translate(-50%, -50%)" }}
    >
      {textarea}
    </div>
  );
}
