import { useId, useRef, type KeyboardEvent } from "react";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { AccountIcon } from "./financeAppearance";
import type { FinanceAccount } from "./financeTypes";
import { inputClass } from "./financeUi";

export default function AccountSelect({
  accounts,
  value,
  onChange,
  label,
  emptyLabel,
  allowEmpty = false,
  disabled = false,
  showLabel = true,
}: {
  accounts: FinanceAccount[];
  value: string;
  onChange: (id: string) => void;
  label: string;
  emptyLabel: string;
  allowEmpty?: boolean;
  disabled?: boolean;
  showLabel?: boolean;
}) {
  const labelId = useId();
  const valueId = useId();
  const summary = useRef<HTMLElement>(null);
  const selected = accounts.find((account) => account.id === value);
  const triggerClass = cn(inputClass, "flex min-h-9 min-w-0 items-center gap-1.5 text-left");
  const name = selected || showLabel ? `${labelId} ${valueId}` : labelId;
  const preview = (
    <>
      {selected && <AccountIcon account={selected} size={13} className="h-5 w-5 rounded-md" />}
      <span id={valueId} className="min-w-0 flex-1 truncate">{selected?.name ?? emptyLabel}</span>
      <ChevronDown size={14} className="shrink-0 text-tx-tertiary" aria-hidden />
    </>
  );

  const handleKey = (event: KeyboardEvent<HTMLDetailsElement>) => {
    const details = event.currentTarget;
    if (event.key === "Escape" && details.open) {
      event.preventDefault();
      event.stopPropagation();
      summary.current?.focus();
      details.open = false;
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const options = Array.from(details.querySelectorAll("button"));
    const current = options.indexOf(event.target as HTMLButtonElement);
    const next = event.key === "Home" ? 0
      : event.key === "End" ? options.length - 1
      : (current === -1 && event.key === "ArrowUp") ? options.length - 1
      : Math.max(0, Math.min(options.length - 1, current + (event.key === "ArrowDown" ? 1 : -1)));
    event.preventDefault();
    details.open = true;
    options[next]?.focus();
  };

  const options = [
    ...(allowEmpty ? [{ id: "", name: emptyLabel, account: null }] : []),
    ...accounts.map((account) => ({ id: account.id, name: account.name, account })),
  ];
  return (
    <div className={cn("min-w-0", showLabel && "space-y-1.5")}>
      <span id={labelId} className={showLabel ? "block text-xs font-medium text-tx-secondary" : "sr-only"}>{label}</span>
      {disabled || !accounts.length ? (
        <button type="button" disabled aria-labelledby={name} className={cn(triggerClass, "cursor-not-allowed opacity-60")}>
          {preview}
        </button>
      ) : (
        <details
          onKeyDown={handleKey}
          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}
        >
          <summary ref={summary} aria-labelledby={name} className={cn(triggerClass, "cursor-pointer list-none [&::-webkit-details-marker]:hidden")}>
            {preview}
          </summary>
          <ul aria-labelledby={labelId} className="mt-1 max-h-40 space-y-0.5 overflow-y-auto rounded-xl border border-app-border bg-app-surface p-1 shadow-sm">
            {options.map(({ id, name: optionName, account }) => (
              <li key={id}>
                <button
                  type="button"
                  aria-pressed={value === id}
                  onClick={(event) => {
                    const details = event.currentTarget.closest("details");
                    summary.current?.focus();
                    if (details) details.open = false;
                    onChange(id);
                  }}
                  className={cn(
                    "flex min-h-10 w-full items-center gap-1.5 rounded-lg px-1.5 py-1 text-left text-xs text-tx-primary hover:bg-app-hover focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-primary",
                    value === id && "bg-app-hover",
                  )}
                >
                  {account && <AccountIcon account={account} size={13} className="h-5 w-5 rounded-md" />}
                  <span className="min-w-0 flex-1 break-words">{optionName}</span>
                  {value === id && <Check size={13} className="shrink-0 text-accent-primary" aria-hidden />}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
