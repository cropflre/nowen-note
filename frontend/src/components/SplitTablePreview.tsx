import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import ExcelWorkbookPreview from "@/components/ExcelWorkbookPreview";
import SheetTablePreview from "@/components/SheetTablePreview";
import { getExcelDocument } from "@/lib/excelApi";
import { getSheet } from "@/lib/sheetApi";
import type { Note } from "@/types";

/** 表格编辑器要占满整个编辑区，副栏里只显示内容。 */
export default function SplitTablePreview({ note }: { note: Note }) {
  const { t } = useTranslation();
  const excel = note.noteType === "excel";
  const [data, setData] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    let current = true;
    setFailed(false);
    (excel ? getExcelDocument(note.id) : getSheet(note.id))
      .then((document) => { if (current) setData(JSON.stringify(document.data)); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [excel, note.id]);
  useEffect(load, [load, note.updatedAt]);

  if (failed) {
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-tx-secondary">
        {t("editorTabs.splitTableFailed")}
        <button type="button" onClick={load} className="rounded-md border border-app-border bg-app-surface px-3 py-1.5 text-xs text-tx-primary hover:bg-app-hover">
          {t("noteList.retryLoad")}
        </button>
      </div>
    );
  }
  if (data === null) {
    return (
      <div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-tx-tertiary">
        <Loader2 size={16} className="animate-spin" />
        {t(excel ? "coreUiI18n.openingExcel" : "coreUiI18n.openingSheet")}
      </div>
    );
  }
  return (
    <div className="h-full overflow-auto p-3">
      {excel ? <ExcelWorkbookPreview data={data} title={note.title} /> : <SheetTablePreview data={data} />}
    </div>
  );
}
