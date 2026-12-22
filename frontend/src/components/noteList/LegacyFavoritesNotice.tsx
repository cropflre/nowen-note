import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Star } from "lucide-react";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { getLegacyFavoritesSource } from "@/lib/legacyFavoritesPrompt";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

/** 收藏视图顶部：旧版手机标的收藏要不要同步到账号，由用户决定一次。 */
export function LegacyFavoritesNotice({ scope, refreshToken, onAdded }: {
  /** 账号加空间，换了就重新读取。 */
  scope: string;
  refreshToken: number;
  onAdded: () => void;
}) {
  const { t } = useTranslation();
  const [notes, setNotes] = useState<Array<{ id: string; title: string }>>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  useEffect(() => { setNotes([]); setOpen(false); }, [scope]);
  useEffect(() => {
    let active = true;
    getLegacyFavoritesSource()?.list().then((next) => { if (active) setNotes(next); })
      // 目录权限还没确认时先不提示，下次刷新再读。
      .catch(() => { if (active) setNotes([]); });
    return () => { active = false; };
  }, [scope, refreshToken]);
  useMobileBackClose(open && notes.length > 0, () => setOpen(false));

  if (!notes.length) return null;

  const decide = async (add: boolean) => {
    if (busy) return;
    const current = scope;
    setBusy(true);
    try {
      await getLegacyFavoritesSource()?.decide(notes.map((note) => note.id), add);
      if (scopeRef.current === current) { setNotes([]); setOpen(false); }
      if (add) onAdded();
    } catch {
      toast.error(t("legacyFavorites.failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section data-legacy-favorites="" className="shrink-0 border-b border-app-border bg-accent-primary/5 px-4 py-3">
      <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="flex min-h-[44px] w-full items-center gap-2 text-left text-sm text-tx-primary">
        <Star size={16} className="shrink-0 text-accent-primary" />
        <span className="min-w-0 flex-1">{t("legacyFavorites.message", { count: notes.length })}</span>
        <ChevronDown size={16} className={cn("shrink-0 text-tx-tertiary transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <ul className="my-1 max-h-48 overflow-y-auto rounded-lg border border-app-border bg-app-surface">
          {notes.map((note) => <li key={note.id} className="truncate px-3 py-2 text-sm text-tx-secondary">{note.title}</li>)}
        </ul>
      )}
      <div className="mt-2 flex gap-2">
        <button type="button" disabled={busy} onClick={() => void decide(true)} className="min-h-[44px] rounded-lg bg-accent-primary px-4 text-sm font-medium text-white disabled:opacity-60">{t("legacyFavorites.addAll")}</button>
        <button type="button" disabled={busy} onClick={() => void decide(false)} className="min-h-[44px] rounded-lg px-4 text-sm text-tx-secondary active:bg-app-hover disabled:opacity-60">{t("legacyFavorites.ignore")}</button>
      </div>
    </section>
  );
}
