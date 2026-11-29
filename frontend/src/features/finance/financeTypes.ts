/** 与 /api/finance 响应一一对应；金额一律为整数「分」。 */

export type FinanceAccountType = "cash" | "bank" | "ewallet" | "credit" | "investment" | "other";
export type FinanceTransactionType = "expense" | "income" | "transfer" | "adjustment";
export type FinanceCategoryKind = "expense" | "income" | "asset";
export type FinanceAssetStatus = "active" | "idle" | "sold" | "retired";
export type FinanceValuationMode = "manual" | "depreciation";

export const ACCOUNT_TYPES: FinanceAccountType[] = ["cash", "bank", "ewallet", "credit", "investment", "other"];
export const ASSET_STATUSES: FinanceAssetStatus[] = ["active", "idle", "sold", "retired"];

export interface FinanceAccount {
  id: string;
  name: string;
  type: FinanceAccountType;
  initialBalanceCents: number;
  balanceCents: number;
  icon: string;
  color: string;
  includeInNetWorth: boolean;
  sortOrder: number;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface FinanceCategory {
  id: string;
  kind: FinanceCategoryKind;
  name: string;
  systemKey: string | null;
  icon: string;
  color: string;
  sortOrder: number;
}

export interface FinanceTransaction {
  id: string;
  type: FinanceTransactionType;
  amountCents: number;
  categoryId: string | null;
  categoryName: string | null;
  categorySystemKey: string | null;
  categoryColor: string | null;
  accountId: string;
  accountName: string | null;
  targetAccountId: string | null;
  targetAccountName: string | null;
  occurredOn: string;
  note: string;
  tags: string[];
  linkedItemId: string | null;
  linkedItemName: string | null;
  linkedNoteId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FinanceAssetMetrics {
  holdingDays: number;
  totalCostCents: number;
  currentValueCents: number;
  netCostCents: number;
  dailyCostCents: number;
  targetProgress: number | null;
}

export interface FinanceAsset {
  id: string;
  name: string;
  categoryId: string | null;
  categoryName: string | null;
  categorySystemKey: string | null;
  categoryColor: string | null;
  status: FinanceAssetStatus;
  purchasePriceCents: number;
  extraCostCents: number;
  valuationMode: FinanceValuationMode;
  manualValueCents: number | null;
  annualDepreciationBp: number | null;
  salvageValueCents: number;
  purchasedOn: string;
  startedOn: string | null;
  endedOn: string | null;
  soldPriceCents: number | null;
  warrantyUntil: string | null;
  targetDays: number | null;
  note: string;
  linkedNoteId: string | null;
  purchaseTransactionId: string | null;
  saleTransactionId: string | null;
  metrics: FinanceAssetMetrics;
}

export interface FinanceAssetDetail extends FinanceAsset {
  transactions: FinanceTransaction[];
}

export interface FinanceCategoryAmount {
  categoryId: string | null;
  name: string | null;
  systemKey: string | null;
  color: string | null;
}

export interface FinanceOverview {
  month: string;
  includeAssets: boolean;
  netWorthCents: number;
  funds: { assetsCents: number; liabilitiesCents: number; netCents: number };
  assets: { currentValueCents: number; totalCostCents: number; activeCount: number; idleCount: number; dailyCostCents: number };
  monthSummary: { incomeCents: number; expenseCents: number; balanceCents: number };
  trend: Array<{ month: string; incomeCents: number; expenseCents: number }>;
  expenseByCategory: Array<FinanceCategoryAmount & { amountCents: number }>;
  assetValueByCategory: Array<FinanceCategoryAmount & { valueCents: number }>;
  topDailyCost: Array<{ id: string; name: string; dailyCostCents: number; holdingDays: number }>;
}

export interface FinanceTransactionFilters {
  month?: string;
  type?: FinanceTransactionType | "";
  categoryId?: string;
  accountId?: string;
  keyword?: string;
}

export interface FinanceAssetInput {
  name: string;
  categoryId?: string | null;
  status?: FinanceAssetStatus;
  purchasePriceCents?: number;
  extraCostCents?: number;
  valuationMode?: FinanceValuationMode;
  manualValueCents?: number | null;
  annualDepreciationBp?: number | null;
  salvageValueCents?: number;
  purchasedOn?: string;
  startedOn?: string | null;
  endedOn?: string | null;
  warrantyUntil?: string | null;
  targetDays?: number | null;
  note?: string;
}

export interface FinanceTransactionInput {
  id?: string;
  type: FinanceTransactionType;
  amountCents: number;
  accountId: string;
  targetAccountId?: string | null;
  categoryId?: string | null;
  occurredOn: string;
  note?: string;
  tags?: string[];
  linkedItemId?: string | null;
  createAssetItem?: Partial<FinanceAssetInput> & { name: string };
}
