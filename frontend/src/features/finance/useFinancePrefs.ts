import { useCallback, useState } from "react";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";

/** 本设备显示偏好：按账号/服务器作用域隔离，不上传服务器。 */
export interface FinancePrefs {
  privacy: boolean;
  includeAssets: boolean;
  monthlyBudgetCents: number;
}

const DEFAULT_PREFS: FinancePrefs = { privacy: false, includeAssets: true, monthlyBudgetCents: 0 };

function storageKey(): string {
  return `${getOfflineQueueStorageKey()}:finance-prefs:v1`;
}

export function loadFinancePrefs(): FinancePrefs {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey()) || "{}") as Partial<FinancePrefs>;
    return {
      privacy: value.privacy === true,
      includeAssets: value.includeAssets !== false,
      monthlyBudgetCents: Number.isSafeInteger(value.monthlyBudgetCents) && (value.monthlyBudgetCents ?? 0) > 0
        ? value.monthlyBudgetCents!
        : 0,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function useFinancePrefs(): [FinancePrefs, (patch: Partial<FinancePrefs>) => void] {
  const [prefs, setPrefs] = useState(loadFinancePrefs);
  const update = useCallback((patch: Partial<FinancePrefs>) => {
    setPrefs((current) => {
      const next = { ...current, ...patch };
      try { localStorage.setItem(storageKey(), JSON.stringify(next)); } catch { /* Device-local preference is optional. */ }
      return next;
    });
  }, []);
  return [prefs, update];
}
