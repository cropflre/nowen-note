import type { ReactNode } from "react";
import { ChevronDown, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";

interface Props {
  name: ReactNode;
  compactTitle?: boolean;
  icon: ReactNode;
  badge: ReactNode;
  status: ReactNode;
  actions: ReactNode;
  help: ReactNode;
  privacy: ReactNode;
  children?: ReactNode;
}

/** One compact provider row. Keep connection status and actions visible;
 * explanations are available on demand, and transient errors/QR stay visible. */
export default function AIAccountRow({name, compactTitle, icon, badge, status, actions, help, privacy, children}: Props) {
  const {t}=useTranslation();
  return (
    <section data-ai-account-row className="min-w-0 space-y-2 px-3 py-3 sm:px-4">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {!compactTitle&&<div className="flex min-w-0 items-center gap-2">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-app-surface border border-app-border">{icon}</span>
            <h3 className="text-sm font-semibold leading-tight">{name}</h3>
          </div>}
          {badge}
          <span role="status" className="text-xs text-tx-secondary">{status}</span>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">{actions}</div>
      </div>
      {children}
      <details className="group text-xs text-tx-secondary">
        <summary className="inline-flex min-h-7 cursor-pointer list-none items-center gap-1 rounded-md px-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
          <ShieldCheck size={13} className="shrink-0"/>
          {t("aiSettingsI18n.accountConnectionDetails")}
          <ChevronDown size={13} className="transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none"/>
        </summary>
        <div className="mt-1 space-y-1 border-l border-app-border pl-3 leading-5">
          <p>{help}</p><p>{privacy}</p>
        </div>
      </details>
    </section>
  );
}
