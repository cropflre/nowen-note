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
  externalId?: string | null;
  payee?: string;
  source?: string;
  importBatchId?: string | null;
  amountGrossCents?: number | null;
  refundCents?: number;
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
  importBatchId?: string;
  source?: string;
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
  externalId?: string | null;
  payee?: string;
  source?: string;
  createAssetItem?: Partial<FinanceAssetInput> & { name: string };
}

export type FinanceSubscriptionKind = "membership" | "utility";
export type FinanceSubscriptionCycle = "weekly" | "monthly" | "quarterly" | "yearly" | "custom";
export type FinanceSubscriptionStatus = "active" | "paused" | "cancelled" | "ended";
export type FinanceSubscriptionMatchStrength = "strong" | "weak";

export interface FinanceSubscriptionStats {
  totalCents: number;
  count: number;
  since: string | null;
  thisMonthCents: number;
  lastMonthCents: number;
  lastOn: string | null;
  lastAmountCents: number | null;
}

export interface FinanceSubscription {
  id: string;
  name: string;
  kind: FinanceSubscriptionKind;
  amountCents: number;
  monthlyEquivalentCents: number;
  yearlyEquivalentCents: number;
  cycle: FinanceSubscriptionCycle;
  cycleDays: number | null;
  startedOn: string | null;
  nextDueOn: string | null;
  daysUntilDue: number | null;
  autoRenew: boolean;
  accountId: string | null;
  accountName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  categorySystemKey: string | null;
  categoryColor: string | null;
  matchKeywords: string;
  keywords: string[];
  remindDaysBefore: number | null;
  status: FinanceSubscriptionStatus;
  note: string;
  tags: string[];
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  stats?: FinanceSubscriptionStats;
}

export interface FinanceSubscriptionPayment {
  id: string;
  subscriptionId: string;
  transactionId: string | null;
  paidOn: string;
  amountCents: number;
  note: string;
  createdAt: string;
}

export interface FinanceSubscriptionMatch {
  transactionId: string;
  occurredOn: string;
  amountCents: number;
  note: string;
  accountId: string;
  accountName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  strength: FinanceSubscriptionMatchStrength;
  keyword: string;
  linked: boolean;
}

export interface FinanceSubscriptionDetail extends FinanceSubscription {
  stats: FinanceSubscriptionStats;
  monthlySeries: Array<{ month: string; amountCents: number }>;
  payments: FinanceSubscriptionPayment[];
  matches: FinanceSubscriptionMatch[];
}

export interface FinanceSubscriptionInput {
  name: string;
  kind?: FinanceSubscriptionKind;
  amountCents?: number;
  cycle?: FinanceSubscriptionCycle;
  cycleDays?: number | null;
  startedOn?: string | null;
  nextDueOn?: string | null;
  autoRenew?: boolean;
  accountId?: string | null;
  categoryId?: string | null;
  matchKeywords?: string;
  remindDaysBefore?: number | null;
  status?: FinanceSubscriptionStatus;
  note?: string;
  tags?: string[];
}

export interface FinanceSubscriptionRenewInput {
  paidOn?: string;
  amountCents?: number;
  nextDueOn?: string | null;
  note?: string;
  createTransaction?: boolean;
  accountId?: string | null;
  transactionId?: string | null;
}

export type FinanceBillSource = "alipay" | "wechat" | "jd" | "cmb" | "bank" | "generic";

export interface FinanceImportPreviewRow {
  rowIndex: number;
  action: "import" | "duplicate" | "neutral" | "invalid";
  duplicateLayer: "externalId" | "timeAmountHash" | "importHash" | null;
  reason: string | null;
  type: "expense" | "income" | null;
  amountCents: number;
  amountGrossCents: number | null;
  refundCents: number;
  occurredOn: string | null;
  paidAt: string | null;
  payee: string;
  note: string;
  externalId: string | null;
  categoryId: string | null;
  categoryName: string | null;
  categoryHint: string;
}

export interface FinanceImportPreview {
  filename: string;
  fileSha256: string;
  fileSize: number;
  source: FinanceBillSource;
  encoding: string;
  accountRef: string;
  accountLabel: string;
  suggestedAccountId: string | null;
  suggestedAccountName: string | null;
  duplicateFileBatchId: string | null;
  headers: string[];
  mapping: Record<string, number | undefined>;
  summary: {
    totalRows: number;
    importCount: number;
    duplicateCount: number;
    neutralCount: number;
    invalidCount: number;
    expenseCents: number;
    incomeCents: number;
  };
  previewTruncated: boolean;
  rows: FinanceImportPreviewRow[];
}

export interface FinanceImportBatch {
  id: string;
  source: string;
  filename: string;
  encoding: string;
  fileSha256: string;
  rawFileSize: number;
  hasRawFile: boolean;
  accountId: string | null;
  accountName: string | null;
  accountRef: string;
  totalRows: number;
  importedCount: number;
  skippedDuplicateCount: number;
  skippedNeutralCount: number;
  skippedInvalidCount: number;
  status: "committed" | "reverted";
  createdAt: string;
  revertedAt: string | null;
}

export interface FinanceImportCommitResult {
  batch: FinanceImportBatch;
  account: { id: string; name: string; created: boolean };
  summary: FinanceImportPreview["summary"];
}
