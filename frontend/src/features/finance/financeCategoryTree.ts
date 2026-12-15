import type { TFunction } from "i18next";
import type { FinanceCategory, FinanceCategoryKind, FinanceCategoryPathNode } from "./financeTypes";
import { categoryLabel } from "./financeUi";

/** 分类最多三级，与服务端校验一致。 */
export const MAX_CATEGORY_DEPTH = 3;

/** 全角空格缩进：select 的 option 会折叠普通空格。 */
const INDENT = String.fromCharCode(0x3000);

function knownParent(category: FinanceCategory, ids: Set<string>): string | null {
  // 旧服务端不返回 parentId；父分类不在列表里时也按一级处理，保证不丢分类。
  return category.parentId && ids.has(category.parentId) ? category.parentId : null;
}

/** 某分类的直接子分类（parentId 为 null 时取一级分类），保持服务端顺序。 */
export function childCategories(categories: FinanceCategory[], parentId: string | null, kind?: FinanceCategoryKind): FinanceCategory[] {
  const ids = new Set(categories.map((category) => category.id));
  return categories.filter((category) => (!kind || category.kind === kind) && knownParent(category, ids) === parentId);
}

/** 深度优先展开成带层级的列表，用于缩进树和下拉选项。 */
export function flattenCategoryTree(categories: FinanceCategory[], kind?: FinanceCategoryKind): Array<{ category: FinanceCategory; depth: number }> {
  const result: Array<{ category: FinanceCategory; depth: number }> = [];
  const visit = (parentId: string | null, depth: number) => {
    for (const category of childCategories(categories, parentId, kind)) {
      if (result.some((entry) => entry.category.id === category.id)) continue;
      result.push({ category, depth });
      visit(category.id, depth + 1);
    }
  };
  visit(null, 1);
  return result;
}

/** 自一级分类到该分类（含自身）的链；分类不在列表里时返回空数组。 */
export function categoryChainOf(categories: FinanceCategory[], id: string | null | undefined): FinanceCategory[] {
  const byId = new Map(categories.map((category) => [category.id, category]));
  const chain: FinanceCategory[] = [];
  let cursor = id ? byId.get(id) : undefined;
  while (cursor && !chain.includes(cursor)) {
    chain.unshift(cursor);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return chain;
}

/** 分类自身及全部后代的 ID。 */
export function categorySubtreeIds(categories: FinanceCategory[], id: string): Set<string> {
  const ids = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const category of categories) {
      if (category.parentId && ids.has(category.parentId) && !ids.has(category.id)) {
        ids.add(category.id);
        grew = true;
      }
    }
  }
  return ids;
}

/** 下拉选项：按层级缩进。 */
export function indentedCategoryLabel(t: TFunction, category: FinanceCategory, depth: number): string {
  const label = categoryLabel(t, category.kind, category.systemKey, category.name);
  return depth > 1 ? `${INDENT.repeat(depth - 1)}└ ${label}` : label;
}

/**
 * 记录上的分类路径文本（交通 · 私家车 · 油费）。优先用服务端返回的 categoryPath；
 * 旧服务端只有末级分类时退回末级名称。
 */
export function categoryPathLabel(
  t: TFunction,
  kind: FinanceCategoryKind,
  path: FinanceCategoryPathNode[] | undefined,
  fallback: { systemKey: string | null; name: string | null },
  separator = " · ",
): string {
  if (path && path.length > 0) return path.map((node) => categoryLabel(t, kind, node.systemKey, node.name)).join(separator);
  return categoryLabel(t, kind, fallback.systemKey, fallback.name);
}
