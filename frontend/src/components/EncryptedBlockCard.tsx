import { useTranslation } from "react-i18next";
import { useState } from "react";
import { readEncryptedBlock, ENCRYPTED_BLOCK_LANGUAGE } from "@/lib/encryptedNotes/blockDocument";
import EncryptedBlockDialog from "./EncryptedBlockDialog";

type Commit = (source: string) => void | Promise<void>;
type BlockSession = { source: string; onCommit?: Commit; onRemoveEncryption?: (plaintext: string) => void };
export default function EncryptedBlockCard({ source, onCommit, onRemoveEncryption, onEdit, language = ENCRYPTED_BLOCK_LANGUAGE }: BlockSession & { language?: string; onEdit?: () => void }) {
  const { t } = useTranslation();
  // Freeze the source and its write guard for this session. Remote edits cannot retarget a private draft.
  const [session, setSession] = useState<BlockSession | null>(null);
  const [error, setError] = useState("");
  let valid = false;
  try { readEncryptedBlock(source, language); valid = true; } catch { /* unsupported regions stay opaque */ }
  return <div contentEditable={false} className="my-2 rounded-lg border border-app-border bg-app-surface p-3" aria-label={t("platformUi.lockedArea")}>
    <button type="button" aria-label={t("platformUi.unlockContent")} disabled={!valid} className="w-full text-left text-sm text-accent-primary" onClick={() => {
      try { setError(""); if (onEdit) onEdit(); else setSession({ source, onCommit, onRemoveEncryption }); }
      catch { setError("contentChanged"); }
    }}>🔒 {t("platformUi.encryptedContent")}</button>
    {!valid && <p role="alert">{t("platformUi.cannotOpen")}</p>}
    {error && <p role="alert">{t(`platformUi.${error}`)}</p>}
    {session && <EncryptedBlockDialog {...session} onClose={() => setSession(null)} />}
  </div>;
}
