import { request, getToken } from "./client";
import { fetch, getBaseUrl } from "./connection";

export const financeApi = {
  // 财务与资产中心（仅个人空间，金额为整数分）。写请求不进入离线队列：失败即提示，不假装成功。
  finance: (() => {
    const json = (body: unknown) => ({ body: JSON.stringify(body) });
    const qs = (params: Record<string, string | number | boolean | undefined | null>) => {
      const search = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
      }
      const text = search.toString();
      return text ? `?${text}` : "";
    };
    type T = import("@/features/finance/financeTypes").FinanceTransaction;
    type A = import("@/features/finance/financeTypes").FinanceAsset;
    type Acc = import("@/features/finance/financeTypes").FinanceAccount;
    type Cat = import("@/features/finance/financeTypes").FinanceCategory;
    return {
      overview: (month: string, includeAssets: boolean, today: string) =>
        request<import("@/features/finance/financeTypes").FinanceOverview>(`/finance/overview${qs({ month, includeAssets, today })}`),
      accounts: () => request<Acc[]>("/finance/accounts"),
      createAccount: (data: Partial<Acc>) => request<Acc>("/finance/accounts", { method: "POST", ...json(data) }),
      updateAccount: (id: string, data: Partial<Acc>) => request<Acc>(`/finance/accounts/${encodeURIComponent(id)}`, { method: "PATCH", ...json(data) }),
      deleteAccount: (id: string) => request<{ success: boolean }>(`/finance/accounts/${encodeURIComponent(id)}`, { method: "DELETE" }),
      adjustAccount: (id: string, data: { actualBalanceCents: number; occurredOn?: string; note?: string }) =>
        request<{ transaction: T | null; account: Acc }>(`/finance/accounts/${encodeURIComponent(id)}/adjust`, { method: "POST", ...json(data) }),
      categories: () => request<Cat[]>("/finance/categories"),
      createCategory: (data: Partial<Cat>) => request<Cat>("/finance/categories", { method: "POST", ...json(data) }),
      updateCategory: (id: string, data: Partial<Cat>) => request<Cat>(`/finance/categories/${encodeURIComponent(id)}`, { method: "PATCH", ...json(data) }),
      deleteCategory: (id: string) => request<{ success: boolean }>(`/finance/categories/${encodeURIComponent(id)}`, { method: "DELETE" }),
      transactions: (filters: import("@/features/finance/financeTypes").FinanceTransactionFilters) =>
        request<T[]>(`/finance/transactions${qs({ ...filters })}`),
      createTransaction: (data: import("@/features/finance/financeTypes").FinanceTransactionInput) =>
        request<{ transaction: T; item: A | null }>("/finance/transactions", { method: "POST", ...json(data) }),
      updateTransaction: (id: string, data: Partial<import("@/features/finance/financeTypes").FinanceTransactionInput>) =>
        request<T>(`/finance/transactions/${encodeURIComponent(id)}`, { method: "PATCH", ...json(data) }),
      deleteTransaction: (id: string) => request<{ success: boolean }>(`/finance/transactions/${encodeURIComponent(id)}`, { method: "DELETE" }),
      assets: (filters: { status?: string; keyword?: string; today: string }) => request<A[]>(`/finance/assets${qs(filters)}`),
      asset: (id: string, today: string) =>
        request<import("@/features/finance/financeTypes").FinanceAssetDetail>(`/finance/assets/${encodeURIComponent(id)}${qs({ today })}`),
      createAsset: (data: import("@/features/finance/financeTypes").FinanceAssetInput & { id?: string }) =>
        request<A>("/finance/assets", { method: "POST", ...json(data) }),
      updateAsset: (id: string, data: Partial<import("@/features/finance/financeTypes").FinanceAssetInput>) =>
        request<A>(`/finance/assets/${encodeURIComponent(id)}`, { method: "PATCH", ...json(data) }),
      deleteAsset: (id: string) => request<{ success: boolean }>(`/finance/assets/${encodeURIComponent(id)}`, { method: "DELETE" }),
      sellAsset: (id: string, data: { soldPriceCents: number; soldOn: string; accountId?: string; note?: string }) =>
        request<{ item: A; transaction: T | null }>(`/finance/assets/${encodeURIComponent(id)}/sell`, { method: "POST", ...json(data) }),
      subscriptions: (filters: { kind?: string; status?: string; keyword?: string; withStats?: boolean; today?: string }) =>
        request<import("@/features/finance/financeTypes").FinanceSubscription[]>(
          `/finance/subscriptions${qs({
            kind: filters.kind,
            status: filters.status,
            keyword: filters.keyword,
            withStats: filters.withStats ? "1" : undefined,
            today: filters.today,
          })}`,
        ),
      subscription: (id: string, today?: string) =>
        request<import("@/features/finance/financeTypes").FinanceSubscriptionDetail>(
          `/finance/subscriptions/${encodeURIComponent(id)}${qs({ today })}`,
        ),
      createSubscription: (data: import("@/features/finance/financeTypes").FinanceSubscriptionInput, today?: string) =>
        request<import("@/features/finance/financeTypes").FinanceSubscriptionDetail>(
          `/finance/subscriptions${qs({ today })}`,
          { method: "POST", ...json(data) },
        ),
      updateSubscription: (
        id: string,
        data: Partial<import("@/features/finance/financeTypes").FinanceSubscriptionInput>,
        today?: string,
      ) =>
        request<import("@/features/finance/financeTypes").FinanceSubscriptionDetail>(
          `/finance/subscriptions/${encodeURIComponent(id)}${qs({ today })}`,
          { method: "PATCH", ...json(data) },
        ),
      deleteSubscription: (id: string) =>
        request<{ success: boolean }>(`/finance/subscriptions/${encodeURIComponent(id)}`, { method: "DELETE" }),
      subscriptionCandidates: (options?: { today?: string; includeStopped?: boolean; minCount?: number }) =>
        request<import("@/features/finance/financeTypes").FinanceSubscriptionCandidatesResponse>(
          `/finance/subscriptions/candidates${qs({
            today: options?.today,
            includeStopped: options?.includeStopped === false ? "0" : undefined,
            minCount: options?.minCount,
          })}`,
        ),
      importSubscriptionCandidates: (
        items: import("@/features/finance/financeTypes").FinanceSubscriptionInput[],
        today?: string,
      ) =>
        request<{
          created: import("@/features/finance/financeTypes").FinanceSubscriptionDetail[];
          createdCount: number;
        }>(`/finance/subscriptions/candidates/import${qs({ today })}`, {
          method: "POST",
          ...json({ items }),
        }),
      renewSubscription: (
        id: string,
        data: import("@/features/finance/financeTypes").FinanceSubscriptionRenewInput,
        today?: string,
      ) =>
        request<{
          subscription: import("@/features/finance/financeTypes").FinanceSubscriptionDetail;
          payment: import("@/features/finance/financeTypes").FinanceSubscriptionPayment;
          transaction: T | null;
        }>(`/finance/subscriptions/${encodeURIComponent(id)}/renew${qs({ today })}`, { method: "POST", ...json(data) }),
      subscriptionPayments: (id: string) =>
        request<import("@/features/finance/financeTypes").FinanceSubscriptionPayment[]>(
          `/finance/subscriptions/${encodeURIComponent(id)}/payments`,
        ),
      subscriptionMatches: (id: string) =>
        request<import("@/features/finance/financeTypes").FinanceSubscriptionMatch[]>(
          `/finance/subscriptions/${encodeURIComponent(id)}/matches`,
        ),
      previewImport: async (
        file: File,
        options: { source?: string; accountId?: string; accountRef?: string } = {},
      ) => {
        const token = getToken();
        const form = new FormData();
        form.append("file", file);
        if (options.source) form.append("source", options.source);
        if (options.accountId) form.append("accountId", options.accountId);
        if (options.accountRef) form.append("accountRef", options.accountRef);
        const res = await fetch(`${getBaseUrl()}/finance/import/preview`, {
          method: "POST",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          body: form,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const err = new Error(data.error || `HTTP ${res.status}`) as Error & { code?: string };
          if (data.code) err.code = data.code;
          throw err;
        }
        return data as import("@/features/finance/financeTypes").FinanceImportPreview;
      },
      commitImport: async (
        file: File,
        options: {
          source?: string;
          accountId?: string;
          accountRef?: string;
          autoCreateAccount?: boolean;
          accountName?: string;
          applyInitialBalance?: boolean;
        } = {},
      ) => {
        const token = getToken();
        const form = new FormData();
        form.append("file", file);
        if (options.source) form.append("source", options.source);
        if (options.accountId) form.append("accountId", options.accountId);
        if (options.accountRef) form.append("accountRef", options.accountRef);
        if (options.autoCreateAccount) form.append("autoCreateAccount", "true");
        if (options.accountName) form.append("accountName", options.accountName);
        if (options.applyInitialBalance !== undefined) {
          form.append("applyInitialBalance", options.applyInitialBalance ? "true" : "false");
        }
        const res = await fetch(`${getBaseUrl()}/finance/import/commit`, {
          method: "POST",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          body: form,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const err = new Error(data.error || `HTTP ${res.status}`) as Error & { code?: string };
          if (data.code) err.code = data.code;
          throw err;
        }
        return data as import("@/features/finance/financeTypes").FinanceImportCommitResult;
      },
      importBatches: () =>
        request<import("@/features/finance/financeTypes").FinanceImportBatch[]>("/finance/imports"),
      importStatementSummaries: (accountId?: string) =>
        request<import("@/features/finance/financeTypes").FinanceImportStatementSummary[]>(
          `/finance/imports/statements${qs({ accountId })}`,
        ),
      downloadImportRaw: async (id: string) => {
        const token = getToken();
        const res = await fetch(`${getBaseUrl()}/finance/imports/${encodeURIComponent(id)}/raw`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
          throw new Error(err.error || `HTTP ${res.status}`);
        }
        return res.blob();
      },
      revertImportBatch: (id: string) =>
        request<{ batch: import("@/features/finance/financeTypes").FinanceImportBatch; revertedTransactionCount: number }>(
          `/finance/imports/${encodeURIComponent(id)}/revert`,
          { method: "POST" },
        ),
      exportCsv: async (type: "transactions" | "assets", params: Record<string, string | undefined>) => {
        const token = getToken();
        const res = await fetch(`${getBaseUrl()}/finance/export/csv${qs({ type, ...params })}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
          throw new Error(err.error || `HTTP ${res.status}`);
        }
        return res.blob();
      },
    };
  })(),
};
