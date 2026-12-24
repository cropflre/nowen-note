import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BookOpen, ShieldCheck } from "lucide-react";
import { getBaseUrl } from "@/lib/api";
import { createMcpConnectionSession, groupMcpNotebookOptions, type McpNotebookOption } from "@/lib/mcpConnections";

export default function McpOAuthConsent({ userId, username }: { userId: string; username: string }) {
  const { t } = useTranslation();
  const session = useMemo(() => createMcpConnectionSession(), []);
  const [request] = useState(() => window.location.hash.slice(1));
  const provider = new URLSearchParams(request).get("redirect_uri")?.startsWith("https://oauth-redirect.googleusercontent.com/")
    ? "Gemini" : "ChatGPT";
  const [books, setBooks] = useState<McpNotebookOption[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [allowWrite, setAllowWrite] = useState(false);
  const [write, setWrite] = useState(false);
  const [extendedRead, setExtendedRead] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const spaces = useMemo(() => groupMcpNotebookOptions(books || []), [books]);
  const canWrite = allowWrite && books?.some(book => selected.includes(book.id) && book.canWrite);
  const operation = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    if (!userId || !request || window.top !== window.self ||
        new URL(getBaseUrl(), window.location.href).origin !== window.location.origin) {
      setFailed(true);
      return;
    }
    void Promise.all([session.status(signal), session.notebooks(signal)]).then(([service, result]) => {
      if (signal.aborted) return;
      if (!service.enabled || !service.available || new URL(service.publicUrl).href !== window.location.origin + "/mcp") {
        setFailed(true);
        return;
      }
      setAllowWrite(service.allowWrite);
      setBooks(result.notebooks);
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    return () => { controller.abort(); operation.current?.abort(); };
  }, [session, userId, request]);

  async function decide(approved: boolean) {
    if (operation.current || busy || failed || !books || (approved && !selected.length)) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    try {
      const result = await session.consent({ request, approved, userId, notebookIds: approved ? selected : [], extendedRead: approved && extendedRead,
        writableIds: approved && canWrite && write
          ? books.filter(book => book.canWrite && selected.includes(book.id)).map(book => book.id) : [] }, controller.signal);
      if (controller.signal.aborted) return;
      const url = new URL(result.redirect);
      const redirect = url.origin + url.pathname;
      const requested = new URLSearchParams(request).get("redirect_uri");
      const knownProvider = redirect === "https://chatgpt.com/connector_platform_oauth_redirect"
        || /^https:\/\/oauth-redirect\.googleusercontent\.com\/[ra]\/[A-Za-z0-9_-]+$/.test(redirect);
      if (!session.current() || !knownProvider || redirect !== requested || url.username || url.password || url.hash) {
        throw new Error("Invalid callback");
      }
      window.location.replace(url.href);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  return <main className="flex h-dvh items-start justify-center overflow-y-auto bg-app-bg p-4 text-tx-primary sm:py-12">
    <section className="w-full max-w-lg rounded-2xl border border-app-border bg-app-surface p-6 shadow-sm">
      <div className="flex items-center gap-2 text-sm font-semibold text-teal-700 dark:text-teal-400"><ShieldCheck size={20}/>Nowen Note</div>
      <h1 className="mt-4 text-xl font-semibold">{t("mcpConnect.oauth.title", { provider })}</h1>
      <p className="mt-2 break-words text-sm leading-6 text-tx-secondary">{t("mcpConnect.oauth.account", { name: username })}</p>
      {failed ? <p className="mt-4 text-sm text-red-600" role="alert">{t("mcpConnect.oauth.failed", { provider })}</p> :
        !books ? <p role="status">{t("mcpConnect.loadingNotebooks")}</p> : <>
          <p className="my-4 text-sm leading-6">{t("mcpConnect.oauth.read", { provider })}</p>
          <fieldset disabled={busy} className="max-h-[40vh] overflow-y-auto rounded-xl border border-app-border p-3">
            {!books.length && <p className="text-sm">{t("mcpConnect.noNotebooks")}</p>}
            {spaces.map(space => <div key={space.key}>
              <h2 className="flex items-center gap-2 py-2 text-xs font-semibold text-tx-secondary">
                <BookOpen size={15}/>{space.workspaceName || t("mcpConnect.spaces." + space.kind)}
              </h2>
              {space.notebooks.map(book => <label key={book.id} className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm hover:bg-app-hover"
                style={{ paddingLeft: 8 + 14 * Math.min(book.depth, 8) }}>
                <input type="checkbox" className="accent-teal-600" checked={selected.includes(book.id)} onChange={event => {
                  setSelected(event.target.checked ? [...selected, book.id] : selected.filter(id => id !== book.id));
                  setWrite(false);
                  setExtendedRead(false);
                }}/>
                <span className="min-w-0 flex-1 break-words">{book.name}</span>
                <span className="text-xs text-tx-secondary">{t(write && book.canWrite && selected.includes(book.id) ? "mcpConnect.permission.write" : "mcpConnect.permission.read")}</span>
              </label>)}
            </div>)}
          </fieldset>
          {books.some(book => book.workspaceId && selected.includes(book.id)) &&
            <p className="mt-3 text-xs text-amber-700 dark:text-amber-400">{t("mcpConnect.teamWarning")}</p>}
          {canWrite && <label className="mt-4 flex cursor-pointer items-start gap-2 text-sm leading-6">
            <input type="checkbox" disabled={busy} checked={write} onChange={e => setWrite(e.target.checked)} className="mt-1 accent-teal-600"/>
            {t("mcpConnect.oauth.write", { provider })}
          </label>}
          <label className="mt-4 flex cursor-pointer items-start gap-2 text-sm leading-6">
            <input type="checkbox" disabled={busy || !selected.length} checked={extendedRead}
              onChange={e => setExtendedRead(e.target.checked)} className="mt-1 accent-teal-600"/>
            <span>{t("mcpConnect.oauth.extendedRead")}</span>
          </label>
          <div className="mt-6 flex flex-wrap justify-end gap-3 text-sm">
            <button disabled={busy} onClick={() => decide(false)} className="rounded-xl border border-app-border px-4 py-2">{t("mcpConnect.oauth.deny")}</button>
            <button disabled={busy || !selected.length} onClick={() => decide(true)} className="rounded-xl bg-teal-700 px-4 py-2 font-semibold text-white disabled:opacity-40">
              {t("mcpConnect.oauth.allow", { provider })}
            </button>
          </div>
        </>}
    </section>
  </main>;
}
