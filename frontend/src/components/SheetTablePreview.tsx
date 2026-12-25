import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { normalizeSheetData, sheetCellKey } from "@/lib/sheetModel";

/** 只读显示一张轻量表格，最多 300 行 × 80 列。 */
export default function SheetTablePreview({ data }: { data: string }) {
  const { t } = useTranslation();
  const sheet = useMemo(() => normalizeSheetData((() => {
    try { return JSON.parse(data || "{}"); } catch { return {}; }
  })()), [data]);
  const visibleRows = sheet.rows.slice(0, 300);
  const visibleColumns = sheet.columns.slice(0, 80);
  const truncated = visibleRows.length < sheet.rows.length || visibleColumns.length < sheet.columns.length;
  return (
    <div>
      <div className="max-w-full overflow-auto rounded-xl border border-app-border bg-app-surface">
        <table className="min-w-max border-collapse text-xs">
          <thead className="sticky top-0 z-[1] bg-app-sidebar">
            <tr>
              <th className="w-10 border-b border-r border-app-border px-2 py-2 text-center font-medium text-tx-tertiary">#</th>
              {visibleColumns.map((column) => (
                <th
                  key={column.id}
                  className="border-b border-r border-app-border px-3 py-2 font-semibold text-tx-secondary"
                  style={{ width: column.width, minWidth: column.width, textAlign: column.align }}
                >
                  {column.title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row, rowIndex) => (
              <tr key={row.id} style={{ height: row.height }}>
                <th className="border-b border-r border-app-border bg-app-sidebar px-2 text-center font-normal text-tx-tertiary">{rowIndex + 1}</th>
                {visibleColumns.map((column) => (
                  <td
                    key={column.id}
                    className="border-b border-r border-app-border px-3 py-2 text-tx-primary"
                    style={{ textAlign: column.align }}
                  >
                    {sheet.cells[sheetCellKey(row.id, column.id)] || ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {truncated && (
        <p className="mt-2 text-xs text-tx-tertiary">
          {t("publicNotebook.sheetTruncated")}
        </p>
      )}
    </div>
  );
}
