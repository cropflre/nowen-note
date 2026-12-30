import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Maximize, Minimize, Play, RotateCcw, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { decodeHtmlLesson } from "@/lib/htmlLesson";
import previewUrl from "/html-preview-v1.html?url";

const permissions = "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; fullscreen 'none'; display-capture 'none'; payment 'none'; usb 'none'; serial 'none'";

// srcdoc would inherit the production SPA's ban on inline scripts. A fixed,
// sandboxed resource gets its own CSP. Never put the source in the URL, pass
// credentials, or listen for commands from the running page.
function InteractiveFrame({ source }: { source: string }) {
  const { t } = useTranslation();
  const port = useRef<MessagePort | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    if (status !== "loading") return;
    const timeout = window.setTimeout(() => setStatus("failed"), 10000);
    return () => {
      window.clearTimeout(timeout);
      port.current?.close();
    };
  }, [status]);

  if (status === "failed") return <p role="alert" className="p-4">{t("htmlPlayground.unavailable")}</p>;
  return (
    <>
      {status === "loading" && <p role="status" className="p-3 text-sm">{t("common.loading")}</p>}
      <iframe
        className="min-h-0 w-full flex-1 border-0 bg-white"
        title={t("htmlPlayground.title")}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        allow={permissions}
        src={previewUrl}
        onLoad={(event) => {
          const frame = event.currentTarget;
          if (port.current || !frame.contentWindow || typeof MessageChannel === "undefined" || !("sandbox" in frame)) {
            setStatus("failed");
            return;
          }
          const { port1, port2 } = new MessageChannel();
          port.current = port1;
          port1.onmessage = ({ data }) => {
            if (data === "ready" && frame.isConnected) {
              port1.postMessage(source);
              setStatus("ready");
            } else {
              setStatus("failed");
            }
            port1.close();
          };
          frame.contentWindow.postMessage("nowen-html-preview-v1", "*", [port2]);
        }}
      />
    </>
  );
}

type PresentationProps = {
  source: string | null;
  runId: number;
  onClose: () => void;
  onRun: () => void;
  staticOnly?: boolean;
  startFull?: boolean;
};

export function HtmlPresentation({ source, runId, onClose, onRun, staticOnly, startFull }: PresentationProps) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [full, setFull] = useState(!!startFull);

  // The dialog itself cannot enter native fullscreen. Expand its child instead.
  // Keeping the iframe mounted preserves the current slide and quiz answers.
  function enterFull() {
    setFull(true);
    const panel = panelRef.current;
    if (panel?.requestFullscreen && document.fullscreenEnabled && !document.fullscreenElement) {
      void panel.requestFullscreen().catch(() => { /* remain viewport-sized in WebViews */ });
    }
  }
  function exitFull() {
    setFull(false);
    if (document.fullscreenElement === panelRef.current) void document.exitFullscreen().catch(() => {});
  }

  const back = full && !staticOnly ? exitFull : onClose;
  useMobileBackClose(true, back);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const panel = panelRef.current!;
    const previousOverflow = document.body.style.overflow;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    document.body.style.overflow = "hidden";
    const syncFull = () => setFull(document.fullscreenElement === panel);
    document.addEventListener("fullscreenchange", syncFull);
    if (startFull) enterFull();
    return () => {
      document.removeEventListener("fullscreenchange", syncFull);
      if (document.fullscreenElement === panel) void document.exitFullscreen().catch(() => {});
      dialog.close?.();
      document.body.style.overflow = previousOverflow;
    };
  }, [startFull]);

  const label = full ? t("htmlPlayground.exitFull") : t("htmlPlayground.full");
  const button = "inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center gap-1 rounded-lg px-2 text-xs hover:bg-app-hover";
  return createPortal(
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className={`fixed inset-0 z-[9999] m-auto max-h-none max-w-none overflow-hidden border-0 bg-app-surface p-0 text-tx-primary shadow-xl backdrop:bg-black/60 ${full ? "h-screen h-[100dvh] w-screen" : "h-[88vh] supports-[height:100dvh]:h-[88dvh] w-[min(96vw,72rem)] rounded-xl"}`}
      onCancel={(event) => { event.preventDefault(); back(); }}
      onClick={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div ref={panelRef} className="flex h-full w-full flex-col bg-app-surface pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
        <div className="flex items-center gap-1 border-b border-app-border px-2 py-1">
          <h2 id={titleId} className="min-w-0 flex-1 truncate px-1 text-sm font-medium">{t("htmlPlayground.title", "HTML 运行预览")}</h2>
          {!staticOnly && <button type="button" className={button} onClick={onRun} aria-label={t("htmlPlayground.rerun", "重新运行")} title={t("htmlPlayground.rerun")}>
            <RotateCcw size={16} /><span className="hidden sm:inline">{t("htmlPlayground.rerun", "重新运行")}</span>
          </button>}
          <button type="button" className={button} onClick={full ? exitFull : enterFull} aria-label={label} title={label}>
            {full ? <Minimize size={17} /> : <Maximize size={17} />}<span className="hidden sm:inline">{label}</span>
          </button>
          <button type="button" className={button} onClick={onClose} autoFocus aria-label={t("htmlPlayground.close", "关闭预览")} title={t("htmlPlayground.close")}>
            <X size={19} />
          </button>
        </div>
        {!full && !staticOnly && <p className="border-b border-app-border px-3 py-2 text-xs text-tx-secondary">{t("htmlPlayground.description")}</p>}
        {!source ? <p role="alert" className="p-4">{t("htmlPlayground.unavailable")}</p>
          : staticOnly ? <iframe className="min-h-0 w-full flex-1 border-0 bg-white" sandbox="" allow={permissions} referrerPolicy="no-referrer" title={t("htmlPlayground.title")} srcDoc={source} />
          : <InteractiveFrame key={runId} source={source} />}
      </div>
    </dialog>,
    document.body,
  );
}

/** Each run belongs to one exact version. Never switch to new code inside a live preview. */
export function HtmlPresentationActions({ page, payload, original }: {
  page: string; payload?: string; original?: string;
}) {
  const { t } = useTranslation();
  const interactive = !!(payload || original);
  const input = payload || original || page;
  const [run, setRun] = useState<{ input: string; source: string | null; id: number } | null>(null);
  useEffect(() => { setRun(null); }, [input]);
  const start = () => {
    const source = payload ? decodeHtmlLesson(payload) : original || page;
    setRun((previous) => ({ input, source, id: (previous?.id ?? 0) + 1 }));
  };
  return (
    <>
      {interactive && <span className="min-w-0 flex-1">{t("htmlPlayground.trust")}</span>}
      <button type="button" onClick={start} className="ml-auto inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700">
        {interactive ? <Play size={14} /> : <Maximize size={14} />}
        {interactive ? t("htmlPlayground.interactive") : t("htmlPlayground.full")}
      </button>
      {run && run.input === input && <HtmlPresentation runId={run.id} source={run.source} staticOnly={!interactive} startFull={!interactive} onRun={start} onClose={() => setRun(null)} />}
    </>
  );
}
