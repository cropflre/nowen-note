import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Monitor, RefreshCw } from "lucide-react";
import { getBaseUrl } from "@/lib/api";
import { fetchWithAuthRefresh, getAccessToken } from "@/lib/authSession";
import { bringToFrontForPairing, getAppInfo, isDesktop } from "@/lib/desktopBridge";
import { realtime } from "@/lib/realtime";
import { isDesktopServiceUrl } from "@/lib/serverUrl";
import { toast } from "@/lib/toast";

type PairRequest = { requestId: string; code: string; origin: string; expiresAt: number };
type Grant = { id: string; label: string; createdAt: string; lastUsedAt: string | null };
const changed = "nowen:clipper-grants-changed";

function useLocalAddress() {
  const [address, setAddress] = useState("");
  useEffect(() => {
    let active = true;
    if (isDesktop())
      void getAppInfo()
        .then((info) => {
          const url = info?.localServerUrl;
          if (
            active &&
            info?.runtime === "local" &&
            url &&
            /^http:\/\/127\.0\.0\.1:\d+$/.test(url) &&
            getBaseUrl() === url + "/api"
          )
            setAddress(url);
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  return address;
}

async function manage(address: string, path: string, method = "GET", approve?: boolean) {
  const base = address + "/api";
  const token = getAccessToken();
  if (!token || getBaseUrl() !== base) throw new Error("No local session");
  const res = await fetchWithAuthRefresh(
    base + "/local/clipper/" + path,
    {
      method,
      redirect: "error",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: approve === undefined ? undefined : JSON.stringify({ approve }),
    },
    base,
  );
  if (!res.ok) throw new Error("Request failed");
  return res.json();
}

const secondsLeft = (expiresAt: number) => Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));

export function ClipperPairDialog() {
  const address = useLocalAddress();
  const [request, setRequest] = useState<PairRequest | null>(null);
  const shownId = useRef("");
  const close = useCallback(() => setRequest(null), []);
  useEffect(() => {
    if (!address) return;
    let active = true;
    const receive = (message?: PairRequest | null) => {
      if (
        active &&
        message &&
        message.requestId !== shownId.current &&
        message.expiresAt > Date.now() &&
        /^\d{6}$/.test(message.code) &&
        /^[0-9a-f-]{36}$/.test(message.requestId)
      ) {
        shownId.current = message.requestId;
        setRequest(message);
      }
    };
    // 请求只推送一次：桌面端刚启动、休眠恢复或断线期间发来的会错过，每次连上后补查还在等待的那个
    const catchUp = () => {
      void manage(address, "pair")
        .then((data) => receive(data.request))
        .catch(() => {});
    };
    const stopPair = realtime.on("clipper:pair", receive);
    const stopConnected = realtime.on("connected", catchUp);
    realtime.connect();
    catchUp();
    return () => {
      active = false;
      stopPair();
      stopConnected();
    };
  }, [address]);
  if (!request) return null;
  // 上一个弹窗没关时可能又来一个请求，换 key 重新打开，避免对已打开的 dialog 再次 showModal
  return <PairRequestDialog key={request.requestId} address={address} request={request} onClose={close} />;
}

function PairRequestDialog(props: { address: string; request: PairRequest; onClose: () => void }) {
  const { address, request, onClose } = props;
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [seconds, setSeconds] = useState(() => secondsLeft(request.expiresAt));
  useEffect(() => {
    // 窗口可能在托盘、最小化或被浏览器挡住；唤起失败不影响在窗口内确认
    void bringToFrontForPairing().catch(() => {});
    dialog.current?.showModal();
    const timer = window.setInterval(() => {
      const left = secondsLeft(request.expiresAt);
      setSeconds(left);
      if (!left) onClose();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [request.expiresAt, onClose]);
  const decide = async (approve: boolean) => {
    onClose();
    try {
      await manage(address, "pair/" + request.requestId, "POST", approve);
      if (approve) window.dispatchEvent(new Event(changed));
    } catch {
      toast.error(t("clipper.failed"));
    }
  };
  const browser = request.origin.startsWith("moz-extension:") ? "Firefox" : t("clipper.browserChromium");
  return (
    <dialog
      ref={dialog}
      aria-labelledby="clipper-pair-title"
      aria-describedby="clipper-pair-verify"
      onCancel={() => void decide(false)}
      className="m-auto w-[min(92vw,420px)] rounded-2xl bg-white p-6 text-sm text-tx-primary shadow-xl backdrop:bg-black/40 dark:bg-zinc-900"
    >
      <h2 id="clipper-pair-title" className="text-base font-semibold">
        {t("clipper.confirm")}
      </h2>
      <p className="mt-2 font-medium">{t("clipper.source", { browser })}</p>
      <p className="mt-1 break-all font-mono text-[11px] text-tx-tertiary">{request.origin}</p>
      <div className="my-4 rounded-xl bg-accent-primary/10 px-3 py-3 text-center">
        <p className="text-xs text-tx-secondary">{t("clipper.code")}</p>
        <p className="mt-1 pl-[.24em] font-mono text-3xl tracking-[.24em]">{request.code}</p>
        <p role="timer" className="mt-1 text-xs tabular-nums text-tx-secondary">
          {t("clipper.remaining", { seconds })}
        </p>
      </div>
      <p id="clipper-pair-verify" className="text-xs text-tx-secondary">
        {t("clipper.verify")}
      </p>
      <p className="mt-2 text-xs text-tx-secondary">{t("clipper.scope")}</p>
      <div className="mt-5 flex justify-end gap-3">
        <button
          type="button"
          autoFocus
          className="rounded-lg border border-zinc-300 px-4 py-2 dark:border-zinc-600"
          onClick={() => void decide(false)}
        >
          {t("clipper.deny")}
        </button>
        <button
          type="button"
          className="rounded-lg bg-accent-primary px-4 py-2 font-medium text-white"
          onClick={() => void decide(true)}
        >
          {t("clipper.allow")}
        </button>
      </div>
    </dialog>
  );
}

export function DesktopClipperSettings() {
  const { t } = useTranslation();
  const address = useLocalAddress();
  const [items, setItems] = useState<Grant[]>([]);
  const [status, setStatus] = useState<"checking" | "running" | "failed">("checking");
  const refresh = useCallback(async () => {
    if (!address) return;
    try {
      const data = await manage(address, "credentials");
      setItems(data.items);
      setStatus("running");
    } catch {
      setStatus("failed");
    }
  }, [address]);
  useEffect(() => {
    void refresh();
    window.addEventListener(changed, refresh);
    return () => window.removeEventListener(changed, refresh);
  }, [refresh]);
  if (!address) return null;
  const discoverable = isDesktopServiceUrl(address);
  const revoke = async (item: Grant) => {
    if (!window.confirm(t("clipper.revokePrompt", { label: item.label }))) return;
    try {
      await manage(address, "credentials/" + encodeURIComponent(item.id), "DELETE");
      await refresh();
    } catch {
      toast.error(t("clipper.failed"));
    }
  };
  return (
    <section className="space-y-3 rounded-2xl border border-zinc-200/70 p-4 text-sm text-tx-primary dark:border-zinc-700">
      <h3 className="flex items-center gap-2 font-semibold">
        <Monitor size={16} />
        {t("clipper.title")}
      </h3>
      {status === "failed" ? (
        <p role="alert" className="flex items-start gap-2 text-accent-danger">
          <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent-danger" aria-hidden="true" />
          {t("clipper.unavailable")}
        </p>
      ) : (
        <p role="status" className="flex items-start gap-2">
          <span
            className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
              status === "checking" ? "bg-zinc-400" : discoverable ? "bg-emerald-500" : "bg-amber-500"
            }`}
            aria-hidden="true"
          />
          {t(status === "checking" ? "clipper.checking" : discoverable ? "clipper.running" : "clipper.runningManual")}
        </p>
      )}
      <p className="text-xs text-tx-secondary">{t("clipper.help")}</p>
      <details open={!discoverable} className="text-xs text-tx-secondary">
        <summary className="w-fit cursor-pointer rounded hover:text-tx-primary">{t("clipper.address")}</summary>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <code className="select-all rounded bg-zinc-500/10 px-2 py-1 text-tx-primary">{address}</code>
          <button
            className="flex items-center gap-1 text-accent-primary"
            type="button"
            onClick={() =>
              void navigator.clipboard
                .writeText(address)
                .then(() => toast.success(t("clipper.copied")))
                .catch(() => toast.error(t("clipper.failed")))
            }
          >
            <Copy size={14} />
            {t("clipper.copy")}
          </button>
        </div>
        <p className="mt-1.5 text-tx-tertiary">{t("clipper.addressHint")}</p>
      </details>
      <div className="flex items-center justify-between font-medium">
        {t("clipper.grants")}
        <button
          type="button"
          aria-label={t("clipper.refresh")}
          className="rounded p-1 hover:bg-zinc-500/10"
          onClick={() => void refresh()}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      {status === "running" && !items.length && <p className="text-xs text-tx-tertiary">{t("clipper.empty")}</p>}
      {status === "running" &&
        items.map((item) => (
          <div key={item.id} className="flex items-center justify-between gap-3 border-t border-zinc-500/15 pt-2">
            <div>
              {item.label}
              <p className="text-xs text-tx-tertiary">
                {t(item.lastUsedAt ? "clipper.used" : "clipper.created")}{" "}
                {new Date((item.lastUsedAt || item.createdAt).replace(" ", "T") + "Z").toLocaleString()}
              </p>
            </div>
            <button type="button" className="text-xs text-red-500" onClick={() => void revoke(item)}>
              {t("clipper.revoke")}
            </button>
          </div>
        ))}
    </section>
  );
}
