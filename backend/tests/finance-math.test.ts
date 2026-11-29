import assert from "node:assert/strict";
import test from "node:test";
import {
    type AssetMetricInput,
    centsToYuanString,
    computeAssetMetrics,
    csvCell,
    depreciatedValueCents,
    holdingDays,
    isAmountCents,
    shiftMonth,
    summarizeBalances,
} from "../src/lib/financeMath";

const TODAY = "2026-11-29";

function item(overrides: Partial<AssetMetricInput> = {}): AssetMetricInput {
    return {
        status: "active",
        purchasePriceCents: 10_000,
        extraCostCents: 0,
        valuationMode: "manual",
        manualValueCents: 10_000,
        annualDepreciationBp: null,
        salvageValueCents: 0,
        purchasedOn: TODAY,
        startedOn: null,
        endedOn: null,
        soldPriceCents: null,
        targetDays: null,
        ...overrides,
    };
}

test("finance amounts accept integer cents only", () => {
    assert.equal(isAmountCents(1234), true);
    assert.equal(isAmountCents(12.34), false);
    assert.equal(isAmountCents("1234"), false);
    assert.equal(isAmountCents(Number.NaN), false);
    assert.equal(isAmountCents(0), false);
    assert.equal(isAmountCents(0, { allowZero: true }), true);
    assert.equal(isAmountCents(-5), false);
    assert.equal(isAmountCents(-5, { allowNegative: true }), true);
    assert.equal(isAmountCents(100_000_000_000), false);
});

test("an item bought today has held for one day and keeps its full value", () => {
    const metrics = computeAssetMetrics(item({ valuationMode: "depreciation", annualDepreciationBp: 2000 }), TODAY);
    assert.equal(metrics.holdingDays, 1);
    assert.equal(metrics.currentValueCents, 10_000);
    assert.equal(metrics.dailyCostCents, 10_000);
});

test("a zero-price item has zero cost and zero value", () => {
    const metrics = computeAssetMetrics(item({ purchasePriceCents: 0, manualValueCents: 0, purchasedOn: "2026-01-01" }), TODAY);
    assert.equal(metrics.totalCostCents, 0);
    assert.equal(metrics.dailyCostCents, 0);
    assert.equal(metrics.currentValueCents, 0);
    assert.equal(depreciatedValueCents(0, 2000, 400), 0);
});

test("extra cost is part of total and daily cost", () => {
    // 2026-11-20 .. 2026-11-29 inclusive = 10 days
    const metrics = computeAssetMetrics(item({ purchasedOn: "2026-11-20", extraCostCents: 2_000 }), TODAY);
    assert.equal(metrics.holdingDays, 10);
    assert.equal(metrics.totalCostCents, 12_000);
    assert.equal(metrics.netCostCents, 12_000);
    assert.equal(metrics.dailyCostCents, 1_200);
});

test("a sold item counts sale proceeds, ends on the sale date and has no current value", () => {
    const metrics = computeAssetMetrics(item({
        status: "sold", purchasedOn: "2026-01-01", endedOn: "2026-01-10", soldPriceCents: 4_000, extraCostCents: 1_000,
    }), TODAY);
    assert.equal(metrics.holdingDays, 10);
    assert.equal(metrics.currentValueCents, 0);
    assert.equal(metrics.netCostCents, 7_000);
    assert.equal(metrics.dailyCostCents, 700);
});

test("retired items also stop holding and lose current value", () => {
    const metrics = computeAssetMetrics(item({ status: "retired", purchasedOn: "2026-01-01", endedOn: "2026-01-01" }), TODAY);
    assert.equal(metrics.holdingDays, 1);
    assert.equal(metrics.currentValueCents, 0);
    assert.equal(metrics.netCostCents, 10_000);
});

test("holding days start from the start date when provided", () => {
    assert.equal(holdingDays({ status: "active", purchasedOn: "2026-11-01", startedOn: "2026-11-28", endedOn: null }, TODAY), 2);
    // A future start date still counts at least one day.
    assert.equal(holdingDays({ status: "active", purchasedOn: "2026-12-10", startedOn: null, endedOn: null }, TODAY), 1);
});

test("linear depreciation never goes below the salvage value or zero", () => {
    assert.equal(depreciatedValueCents(10_000, 2000, 365), 8_000);
    assert.equal(depreciatedValueCents(10_000, 2000, 365 * 10), 0);
    assert.equal(depreciatedValueCents(10_000, 2000, 365 * 10, 1_500), 1_500);
    assert.equal(depreciatedValueCents(10_000, 0, 365 * 10), 10_000);
    // Huge amounts do not overflow.
    assert.equal(depreciatedValueCents(99_999_999_999, 10_000, 36_500), 0);
    const metrics = computeAssetMetrics(item({
        valuationMode: "depreciation", annualDepreciationBp: 2000, purchasedOn: "2025-11-29",
    }), TODAY);
    assert.equal(metrics.currentValueCents, 8_000);
});

test("target progress is capped at 100%", () => {
    assert.equal(computeAssetMetrics(item({ purchasedOn: "2026-11-20", targetDays: 20 }), TODAY).targetProgress, 0.5);
    assert.equal(computeAssetMetrics(item({ purchasedOn: "2026-01-01", targetDays: 20 }), TODAY).targetProgress, 1);
    assert.equal(computeAssetMetrics(item(), TODAY).targetProgress, null);
});

test("balances split positive assets from negative liabilities", () => {
    assert.deepEqual(summarizeBalances([10_000, -2_500, 0, 500]), { assetsCents: 10_500, liabilitiesCents: 2_500, netCents: 8_000 });
});

test("money and csv formatting", () => {
    assert.equal(centsToYuanString(1234), "12.34");
    assert.equal(centsToYuanString(5), "0.05");
    assert.equal(centsToYuanString(-100), "-1.00");
    assert.equal(csvCell('a,"b"'), '"a,""b"""');
    assert.equal(csvCell("=SUM(A1)", { text: true }), "'=SUM(A1)");
    assert.equal(csvCell("-12.00"), "-12.00");
    assert.equal(shiftMonth("2026-01", -1), "2025-12");
    assert.equal(shiftMonth("2026-11", 2), "2027-01");
});
