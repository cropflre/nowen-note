import { useTranslation } from "react-i18next";
import { hasStrongNewPassphrase } from "@/lib/encryptedNotes/passphrasePolicy";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Capacitor } from "@capacitor/core";
import { LockKeyhole, ShieldCheck, X } from "lucide-react";
import { Button } from "./ui/button";
import "@/components/center-playful.css";
import EncryptedNoteRichTextEditor from "./EncryptedNoteRichTextEditor";
import { runEncryptedContentOperation } from "@/lib/encryptedNotes/workerClient";
import { EncryptedContentSession } from "@/lib/encryptedNotes/sessionClient";
import { readEncryptedBlock } from "@/lib/encryptedNotes/blockDocument";
import { ENCRYPTED_NOTE_LEAVE_EVENT, validateEncryptedNotePlaintext } from "@/lib/encryptedNotes/noteDocument";
import { getOfflineQueueStorageKey } from "@/lib/offlineQueue";
import { useEncryptedAutoLock } from "@/lib/encryptedNotes/useAutoLock";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

/** 只有明确确认解除加密后，才允许把解锁的正文写回普通笔记。 */
export default function EncryptedBlockDialog({ source, initialContent, onCommit, onRemoveEncryption, onClose }: {
  source?: string; initialContent?: { plaintext: string; format: "markdown" | "tiptap-json" };
  onRemoveEncryption?: (plaintext: string) => void;
  onCommit?: (ciphertext: string) => void | Promise<void>; onClose: () => void;
}) {
  const { t } = useTranslation();
  const passwordFormId = useId();
  const [password, setPassword] = useState(""); const [confirmation, setConfirmation] = useState("");
  const [body, setBody] = useState(initialContent?.plaintext || ""); const [initialBody, setInitialBody] = useState(initialContent?.plaintext || "");
  const [unlocked, setUnlocked] = useState(!source); const [busy, setBusy] = useState(false);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<ReturnType<typeof readEncryptedBlock> | null>(null);
  const [recoveredDraft, setRecoveredDraft] = useState(false);
  const [securing, setSecuring] = useState(false); const [lockFailed, setLockFailed] = useState(false);
  const [status, setStatus] = useState("");
  const operation = useRef<AbortController | null>(null); const mounted = useRef(true);
  const cryptoSession = useRef<EncryptedContentSession | null>(null);
  const recovery = useRef<{ plaintext: string; passphrase?: string; base?: string } | null>(null);
  const native = Capacitor.isNativePlatform();
  let envelope: ReturnType<typeof readEncryptedBlock> | undefined;
  try { if (source) envelope = readEncryptedBlock(source); } catch { /* malformed input stays locked */ }
  envelope = draft || envelope;
  const isNew = !source && !draft;
  const format = envelope?.originalFormat || initialContent?.format || "markdown";
  const dirty = unlocked && (recoveredDraft || body !== initialBody);
  useEncryptedAutoLock(!securing && Boolean(password || confirmation || (!lockFailed && (body || busy || (unlocked && source)))), () => { void autoLock(); });
  async function autoLock() {
    setConfirmRemoval(false);
    if (lockFailed) { setPassword(""); setConfirmation(""); return; }
    if (initialContent && !password && !draft) { onClose(); return; }
    const plaintext = body; const key = password; const current = envelope;
    const activeSession = cryptoSession.current;
    const scope = getOfflineQueueStorageKey();
    operation.current?.abort("auto-lock");
    setBody(""); setInitialBody(""); setPassword(""); setConfirmation(""); setUnlocked(false); setError(""); setLockFailed(false);
    setStatus(t("encryptedBlock.autoLocked"));
    if (!dirty && !(initialContent && key)) { activeSession?.close(); cryptoSession.current = null; if (!source && !draft) setUnlocked(true); return; }
    const controller = new AbortController(); operation.current = controller;
    setSecuring(true); setBusy(true); setStatus(t("encryptedBlock.autoLocking"));
    try {
      validateEncryptedNotePlaintext(plaintext, format);
      const encrypted = current
        ? await activeSession!.update(current, plaintext, controller.signal)
        : await runEncryptedContentOperation({ operation: "create", input: { kind: "block", originalFormat: format, passphrase: key, plaintext } }, controller.signal);
      if (!mounted.current || controller.signal.aborted || scope !== getOfflineQueueStorageKey()) return;
      setDraft(encrypted); setRecoveredDraft(false);
      setStatus(t("encryptedBlock.autoLockedDraft"));
    } catch {
      if (!mounted.current || controller.signal.aborted || scope !== getOfflineQueueStorageKey()) return;
      recovery.current = { plaintext, ...(current ? { base: JSON.stringify(current) } : { passphrase: key }) };
      setRecoveredDraft(true); setLockFailed(true);
      setStatus(""); setError(t("encryptedBlock.autoLockFailed"));
    } finally {
      activeSession?.close(); cryptoSession.current = null;
      if (operation.current === controller) { operation.current = null; if (mounted.current) { setBusy(false); setSecuring(false); } }
    }
  }
  function close() { if (!busy && (!(dirty || draft || lockFailed) || window.confirm(t("encryptedUi.discardConfirm")))) onClose(); }
  useEffect(() => {
    const scope = getOfflineQueueStorageKey();
    const leave = (event: BeforeUnloadEvent) => { if (dirty || draft || busy || lockFailed) { event.preventDefault(); event.returnValue = ""; } };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); if (confirmRemoval) setConfirmRemoval(false); else close(); } };
    const account = () => { if (getOfflineQueueStorageKey() !== scope) { operation.current?.abort(); cryptoSession.current?.close(); cryptoSession.current = null; recovery.current = null; onClose(); } };
    const navigation = (event: Event) => { if (dirty || draft || busy || lockFailed) event.preventDefault(); else onClose(); };
    window.addEventListener("beforeunload", leave); window.addEventListener("keydown", escape);
    window.addEventListener("nowen:token-changed", account); window.addEventListener("nowen:server-url-changed", account);
    window.addEventListener(ENCRYPTED_NOTE_LEAVE_EVENT, navigation);
    return () => { window.removeEventListener("beforeunload", leave); window.removeEventListener("keydown", escape);
      window.removeEventListener("nowen:token-changed", account); window.removeEventListener("nowen:server-url-changed", account); window.removeEventListener(ENCRYPTED_NOTE_LEAVE_EVENT, navigation); };
  }, [dirty, busy, draft, lockFailed, confirmRemoval]);
  // A separate mount-only cleanup avoids aborting an operation during an ordinary state update.
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; operation.current?.abort(); cryptoSession.current?.close(); cryptoSession.current = null; recovery.current = null; }; }, []);
  async function perform(save: boolean) {
    if (busy || operation.current || native || (source && !envelope)) return;
    if (save && (!onCommit || (isNew ? !hasStrongNewPassphrase(password) || password !== confirmation : !cryptoSession.current))) return;
    const controller = new AbortController(); operation.current = controller; setBusy(true); setError("");
    try {
      if (!save && (envelope || recovery.current)) {
        const pending = recovery.current;
        if (!envelope && pending?.passphrase !== password) throw new Error("Recovery authentication failed");
        if (pending?.base && pending.base !== JSON.stringify(envelope)) throw new Error("Recovery base changed");
        let decoded: string;
        if (envelope) {
          cryptoSession.current?.close();
          const opened = new EncryptedContentSession(); cryptoSession.current = opened;
          try { decoded = await opened.open(envelope, password, envelope, controller.signal); }
          catch (error) { opened.close(); cryptoSession.current = null; throw error; }
        } else decoded = pending!.plaintext;
        const plaintext = pending?.plaintext ?? decoded;
        validateEncryptedNotePlaintext(plaintext, format);
        if (!mounted.current || controller.signal.aborted) return;
        recovery.current = null;
        if (envelope) setPassword("");
        setBody(plaintext); setInitialBody(plaintext); setUnlocked(true); setRecoveredDraft(Boolean(draft || pending)); setLockFailed(false);
        if (draft || pending) setStatus(t("encryptedBlock.recovered"));
      } else {
        validateEncryptedNotePlaintext(body, format);
        const encrypted = envelope
          ? await cryptoSession.current!.update(envelope, body, controller.signal)
          : await runEncryptedContentOperation({ operation: "create", input: { kind: "block", originalFormat: format, plaintext: body, passphrase: password } }, controller.signal);
        if (!mounted.current || controller.signal.aborted) return;
        await onCommit!(JSON.stringify(encrypted));
        if (mounted.current && !controller.signal.aborted) {
          cryptoSession.current?.close(); cryptoSession.current = null;
          setBody(""); setPassword(""); setConfirmation(""); onClose();
        }
      }
    } catch {
      if (!save) { cryptoSession.current?.close(); cryptoSession.current = null; }
      if (mounted.current && !controller.signal.aborted) setError(t("encryptedBlock.operationFailed"));
    }
    finally { if (operation.current === controller) { operation.current = null; if (mounted.current) setBusy(false); } }
  }
  const canRemove = Boolean(source && unlocked && onCommit && onRemoveEncryption && !native && !busy);
  function removeEncryption() {
    if (!confirmRemoval || !canRemove || !cryptoSession.current || !onRemoveEncryption) return;
    try {
      validateEncryptedNotePlaintext(body, format);
      onRemoveEncryption(body);
    } catch {
      setConfirmRemoval(false); setError(t("encryptedBlock.removalFailed")); return;
    }
    onClose();
  }
  const fieldClass = "mt-1.5 h-10 w-full rounded-xl border border-app-border bg-app-bg px-3.5 text-sm text-tx-primary outline-none transition-colors focus:border-accent-primary focus:ring-2 focus:ring-accent-primary/15 disabled:opacity-60";
  return createPortal(<div className="fixed inset-0 z-[500] flex items-end justify-center bg-black/45 backdrop-blur-sm sm:items-center sm:p-4">
    <MobileBackClose onBack={() => { if (confirmRemoval) setConfirmRemoval(false); else close(); }} />
    <section role="dialog" aria-modal="true" aria-label={t("encryptedBlock.ariaDialog")} className="nowen-center-surface flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-app-border shadow-dialog sm:max-w-2xl sm:rounded-3xl">
      <header className="flex shrink-0 items-start gap-3 border-b border-app-border/75 px-5 py-4">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-accent-primary/10 text-accent-primary">
          {unlocked && source ? <ShieldCheck size={19} /> : <LockKeyhole size={18} />}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-tx-primary">{initialContent ? t("encryptedBlock.selectedText") : !source ? t("encryptedBlock.insert") : unlocked ? t("encryptedBlock.edit") : t("encryptedBlock.unlockContent")}</h2>
          <p className="mt-0.5 text-xs leading-5 text-tx-tertiary">{t(source && !unlocked && onRemoveEncryption ? "encryptedBlock.unlockHint" : "encryptedUi.forgotPassword")}</p>
        </div>
        <button type="button" disabled={busy} onClick={close} className="rounded-full p-1.5 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary disabled:opacity-40" aria-label={`${t("encryptedUi.close")} ${t("encryptedBlock.ariaDialog")}`}>
          <X size={16} />
        </button>
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
        {!source && initialContent && <p className="rounded-xl border border-app-border/80 bg-app-hover/30 px-3.5 py-2 text-xs leading-5 text-tx-secondary">{t("encryptedBlock.historyHint")}</p>}
        {native && <p role="alert" className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-700 dark:text-amber-300">{t("encryptedUi.nativeUnsupported")}</p>}
        {source && !envelope && <p role="alert" className="rounded-xl border border-red-500/20 bg-red-500/10 px-3.5 py-2 text-xs text-red-500">{t("encryptedBlock.unsupportedContent")}</p>}
        {error && <p role="alert" className="nowen-center-shake rounded-xl border border-red-500/20 bg-red-500/10 px-3.5 py-2 text-xs text-red-500">{error}</p>}
        {status && <p role="status" className="rounded-xl border border-app-border/75 bg-app-hover/30 px-3.5 py-2 text-xs text-tx-secondary">{status}</p>}
        {(!unlocked || isNew) && <form id={passwordFormId} className="space-y-3" onSubmit={(event) => { event.preventDefault(); if (password) void perform(unlocked); }}>
          <label className="block text-xs font-medium text-tx-secondary">{isNew ? t("encryptedUi.passwordMin") : t("encryptedUi.password")}<input aria-label={t("encryptedUi.password")} type="password" autoComplete={isNew ? "new-password" : "off"} value={password} disabled={busy} onChange={(event) => setPassword(event.target.value)} className={fieldClass} /></label>
          {isNew && !lockFailed && <label className="block text-xs font-medium text-tx-secondary">{t("encryptedUi.confirmPassword")}<input aria-label={t("encryptedUi.confirmPassword")} type="password" autoComplete="new-password" value={confirmation} disabled={busy} onChange={(event) => setConfirmation(event.target.value)} className={fieldClass} /></label>}
        </form>}
        {unlocked && initialContent && isNew ? null : unlocked ? format === "markdown"
          ? <textarea aria-label={t("encryptedBlock.temporaryBody")} value={body} readOnly={!onCommit || busy} onChange={(event) => setBody(event.target.value)} spellCheck={false} className="min-h-48 w-full resize-y rounded-2xl border border-app-border bg-app-bg p-3.5 font-mono text-sm leading-6 outline-none focus:border-accent-primary focus:ring-2 focus:ring-accent-primary/15" />
          : <EncryptedNoteRichTextEditor initialContent={initialBody} editable={Boolean(onCommit) && !busy} onChange={setBody} />
          : <Button type="submit" form={passwordFormId} className="nowen-press rounded-full px-5" disabled={native || busy || (!envelope && !lockFailed) || !password}>{busy ? t("encryptedUi.unlocking") : t("encryptedUi.unlock")}</Button>}
        {!onCommit && <p className="text-xs text-tx-secondary">{t("encryptedUi.readOnly")}</p>}
      </div>
      <footer className="shrink-0 border-t border-app-border/75 bg-app-hover/20 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-3">
        {canRemove && confirmRemoval ? <div className="space-y-2.5">
          <p role="alert" className="text-xs leading-5 text-tx-primary">{t("encryptedBlock.removalHint")}</p>
          <div className="flex flex-wrap gap-2 max-md:[&>button]:min-h-10">
            <Button autoFocus size="sm" variant="outline" className="nowen-press rounded-full px-4" onClick={() => setConfirmRemoval(false)}>{t("common.cancel")}</Button>
            <Button size="sm" className="nowen-press rounded-full bg-red-500 px-4 text-white hover:bg-red-500/90" onClick={removeEncryption}>{t("encryptedBlock.confirmRemoval")}</Button>
          </div>
        </div> : <div className="flex flex-wrap gap-2 max-md:[&>button]:min-h-10">
          {unlocked && onCommit && <Button size="sm" className="nowen-press rounded-full px-4" disabled={native || busy || (isNew ? !hasStrongNewPassphrase(password) || password !== confirmation : !cryptoSession.current)} onClick={() => void perform(true)}>{busy ? t("encryptedBlock.encrypting") : initialContent && isNew ? t("encryptedBlock.encrypt") : t("encryptedUi.save")}</Button>}
          <Button size="sm" disabled={busy} variant="outline" className="nowen-press rounded-full px-4" onClick={close}>{t("encryptedUi.close")}</Button>
          {canRemove && <Button size="sm" variant="outline" className="nowen-press ml-auto rounded-full px-4 text-red-500 hover:bg-red-500/10" onClick={() => { setError(""); setConfirmRemoval(true); }}>{t("encryptedBlock.removeEncryption")}</Button>}
        </div>}
      </footer>
    </section>
  </div>, document.body);
}
