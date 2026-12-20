import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Monitor, RefreshCw } from "lucide-react";
import { getBaseUrl } from "@/lib/api";
import { fetchWithAuthRefresh, getAccessToken } from "@/lib/authSession";
import { getAppInfo, isDesktop } from "@/lib/desktopBridge";
import { realtime } from "@/lib/realtime";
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

export function ClipperPairDialog() {
  const { t } = useTranslation();
  const address = useLocalAddress();
  const [request, setRequest] = useState<PairRequest | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!address) return;
    realtime.connect();
    return realtime.on("clipper:pair", (message: PairRequest) => {
      if (
        message.expiresAt > Date.now() &&
        /^\d{6}$/.test(message.code) &&
        /^[0-9a-f-]{36}$/.test(message.requestId)
      )
        setRequest(message);
    });
  }, [address]);
  useEffect(() => {
    if (!request) return;
    dialog.current?.showModal();
    const timer = window.setTimeout(() => setRequest(null), request.expiresAt - Date.now());
    return () => window.clearTimeout(timer);
  }, [request]);
  if (!request) return null;
  const decide = async (approve: boolean) => {
    setRequest(null);
    try {
      await manage(address, "pair/" + request.requestId, "POST", approve);
      if (approve) window.dispatchEvent(new Event(changed));
    } catch {
      toast.error(t("clipper.failed"));
    }
  };
  return (
    <dialog
      ref={dialog}
      aria-labelledby="clipper-pair-title"
      onCancel={() => void decide(false)}
      className="m-auto w-[min(92vw,420px)] rounded-2xl bg-white p-6 text-sm text-tx-primary shadow-xl backdrop:bg-black/40 dark:bg-zinc-900"
    >
      <h2 id="clipper-pair-title" className="text-base font-semibold">
        {t("clipper.confirm")}
      </h2>
      <p className="mt-3 text-tx-secondary">{t("clipper.scope")}</p>
      <p className="mt-2 break-all font-mono text-xs text-tx-tertiary">{request.origin}</p>
      <p className="my-4 rounded-xl bg-blue-500/10 py-3 text-center font-mono text-3xl tracking-[.24em]">
        {request.code}
      </p>
      <p className="text-xs text-tx-secondary">{t("clipper.verify")}</p>
      <div className="mt-5 flex justify-end gap-3">
        <button type="button" autoFocus className="rounded-lg border px-4 py-2" onClick={() => void decide(false)}>
          {t("clipper.deny")}
        </button>
        <button
          type="button"
          className="rounded-lg bg-blue-600 px-4 py-2 text-white"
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
  const [failed, setFailed] = useState(false);
  const refresh = useCallback(async () => {
    if (!address) return;
    try {
      const data = await manage(address, "credentials");
      setItems(data.items);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [address]);
  useEffect(() => {
    void refresh();
    window.addEventListener(changed, refresh);
    return () => window.removeEventListener(changed, refresh);
  }, [refresh]);
  if (!address) return null;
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
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <code>desktop</code>
        <code className="select-all rounded bg-zinc-500/10 px-2 py-1">{address}</code>
        <button
          className="flex items-center gap-1 text-blue-500"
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
      <p className="text-xs text-tx-secondary">{t("clipper.help")}</p>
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
      {failed ? (
        <p role="alert">{t("clipper.failed")}</p>
      ) : !items.length ? (
        <p className="text-xs text-tx-tertiary">{t("clipper.empty")}</p>
      ) : (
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
        ))
      )}
    </section>
  );
}
