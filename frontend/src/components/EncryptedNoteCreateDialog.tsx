import { useTranslation } from "react-i18next";
import { hasStrongNewPassphrase } from "@/lib/encryptedNotes/passphrasePolicy";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Capacitor } from "@capacitor/core";
import { LockKeyhole, X } from "lucide-react";
import { Button } from "./ui/button";
import "@/components/center-playful.css";
import { api, getCurrentWorkspace } from "@/lib/api";
import { getOfflineQueueStorageKey } from "@/lib/offlineQueue";
import { useAppActions } from "@/store/AppContext";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { runEncryptedContentOperation } from "@/lib/encryptedNotes/workerClient";
import { ENCRYPTED_NOTE_FORMAT } from "@/lib/encryptedNotes/noteDocument";
import type { EncryptedContentIdentity } from "@/lib/encryptedNotes/envelope";
import { useEncryptedAutoLock } from "@/lib/encryptedNotes/useAutoLock";

export default function EncryptedNoteCreateDialog({ parentId, onClose }: { parentId: string | null; onClose: () => void }) {
  const { t } = useTranslation();
  const actions = useAppActions();
  const [title, setTitle] = useState(t("encryptedCreate.defaultTitle"));
  const [format, setFormat] = useState<EncryptedContentIdentity["originalFormat"]>("markdown");
  const [passphrase, setPassphrase] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const operation = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const native = Capacitor.isNativePlatform();
  useEncryptedAutoLock(Boolean(passphrase || confirmation || busy), () => {
    operation.current?.abort("auto-lock"); setPassphrase(""); setConfirmation(""); onClose();
  });
  useMobileBackClose(true, () => { if (!busy) onClose(); });
  useEffect(() => {
    mounted.current = true;
    const scope = getOfflineQueueStorageKey();
    const close = () => { if (getOfflineQueueStorageKey() !== scope) { operation.current?.abort(); onClose(); } };
    window.addEventListener("nowen:token-changed", close);
    window.addEventListener("nowen:server-url-changed", close);
    return () => {
      mounted.current = false; operation.current?.abort();
      window.removeEventListener("nowen:token-changed", close);
      window.removeEventListener("nowen:server-url-changed", close);
    };
  }, []);
  async function create() {
    if (operation.current || native || !title.trim() || !hasStrongNewPassphrase(passphrase) || passphrase !== confirmation) return;
    const controller = new AbortController(); operation.current = controller; setBusy(true); setError("");
    try {
      const envelope = await runEncryptedContentOperation({ operation: "create", input: {
        plaintext: format === "markdown" ? "" : JSON.stringify({ type: "doc", content: [] }),
        passphrase, kind: "note", originalFormat: format,
      } }, controller.signal);
      if (!mounted.current || controller.signal.aborted) return;
      const workspace = getCurrentWorkspace();
      const payload = { title: title.trim(), content: JSON.stringify(envelope), contentText: "", contentFormat: ENCRYPTED_NOTE_FORMAT, treeParentId: parentId, workspaceId: workspace === "personal" ? null : workspace };
      const note = await api.createNoteConfirmed(payload);
      if (!mounted.current || controller.signal.aborted) return;
      // Only ciphertext enters global state and the existing offline content cache.
      setPassphrase(""); setConfirmation("");
      actions.refreshNotes(); actions.refreshNotebooks(); actions.setActiveNote(note);
      actions.openNoteTab({ id: note.id, title: note.title, notebookId: note.notebookId, contentFormat: note.contentFormat, isLocked: note.isLocked, isTrashed: note.isTrashed, updatedAt: note.updatedAt });
      actions.setMobileView("editor");
      window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", { detail: { reason: "encrypted-note-created", parentId } }));
      onClose();
    } catch {
      if (mounted.current && !controller.signal.aborted) setError(t("encryptedCreate.failure"));
    } finally { operation.current = null; if (mounted.current) setBusy(false); }
  }
  const fieldClass = "mt-1.5 h-10 w-full rounded-xl border border-app-border bg-app-bg px-3.5 text-sm text-tx-primary outline-none transition-colors focus:border-accent-primary focus:ring-2 focus:ring-accent-primary/15 disabled:opacity-60";
  return createPortal(<div className="fixed inset-0 z-[500] flex items-end justify-center bg-black/45 backdrop-blur-sm sm:items-center sm:p-4">
    <form role="dialog" aria-modal="true" aria-labelledby="encrypted-note-create-title" className="nowen-center-surface flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-app-border shadow-dialog sm:max-w-md sm:rounded-3xl" onSubmit={(event) => { event.preventDefault(); void create(); }}>
      <header className="flex items-start gap-3 border-b border-app-border/75 px-5 py-4">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-accent-primary/10 text-accent-primary">
          <LockKeyhole size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="encrypted-note-create-title" className="text-base font-semibold text-tx-primary">{t("encryptedCreate.title")}</h2>
          <p className="mt-0.5 text-xs leading-5 text-tx-tertiary">{t("encryptedCreate.subtitle")}</p>
        </div>
        <button type="button" disabled={busy} onClick={onClose} className="rounded-full p-1.5 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary disabled:opacity-40" aria-label={t("encryptedCreate.cancel")}>
          <X size={16} />
        </button>
      </header>
      <div className="space-y-3 overflow-y-auto px-5 py-4">
        {native && <p role="alert" className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">{t("encryptedUi.nativeUnsupported")}</p>}
        {error && <p role="alert" className="nowen-center-shake rounded-xl border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-500">{error}</p>}
        <label className="block text-xs font-medium text-tx-secondary">{t("encryptedCreate.titleLabel")}<input aria-label={t("encryptedCreate.ariaTitle")} value={title} disabled={busy} onChange={(event) => setTitle(event.target.value)} className={fieldClass} /></label>
        <label className="block text-xs font-medium text-tx-secondary">{t("encryptedCreate.format")}<select aria-label={t("encryptedCreate.ariaFormat")} value={format} disabled={busy} onChange={(event) => setFormat(event.target.value as typeof format)} className={fieldClass}><option value="markdown">Markdown</option><option value="tiptap-json">{t("encryptedCreate.richText")}</option></select></label>
        <label className="block text-xs font-medium text-tx-secondary">{t("encryptedUi.passwordMin")}<input aria-label={t("encryptedUi.password")} type="password" autoComplete="new-password" value={passphrase} disabled={busy} onChange={(event) => setPassphrase(event.target.value)} className={fieldClass} /></label>
        <label className="block text-xs font-medium text-tx-secondary">{t("encryptedUi.confirmPassword")}<input aria-label={t("encryptedUi.confirmPassword")} type="password" autoComplete="new-password" value={confirmation} disabled={busy} onChange={(event) => setConfirmation(event.target.value)} className={fieldClass} /></label>
      </div>
      <div className="flex justify-end gap-2 border-t border-app-border/75 bg-app-hover/20 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-3">
        <Button type="button" variant="outline" size="sm" className="nowen-press rounded-full px-4" disabled={busy} onClick={onClose}>{t("encryptedCreate.cancel")}</Button>
        <Button type="submit" size="sm" className="nowen-press rounded-full px-4" disabled={native || busy || !title.trim() || !hasStrongNewPassphrase(passphrase) || passphrase !== confirmation}>{busy ? t("encryptedCreate.creating") : t("encryptedCreate.create")}</Button>
      </div>
    </form>
  </div>, document.body);
}
