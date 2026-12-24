// Localize known spreadsheet diagnostics at the UI boundary only. Do not translate
// arbitrary server messages, file names, sheet names, or data, or alter parser results.
type Translate = (key: string, options?: Record<string, string | number>) => string;
const knownMessages = new Map<string, string>(Object.entries({
  "图表": "charts",
  "图片与绘图对象": "drawings",
  "数据透视表": "pivot",
  "批注": "comments",
  "宏（VBA）": "macros",
  "外部链接": "externalLinks",
  "名称管理器中的定义名称": "definedNames",
  "条件格式": "conditionalFormatting",
  "数据验证": "dataValidation",
  "超链接": "hyperlinks",
  "工作表保护": "sheetProtection",
  "数组公式（已按普通公式导入，结果可能不同）": "arrayFormula",
  "模拟运算表（仅保留计算结果）": "dataTable",
  "单元格样式（字体、颜色、边框、对齐）": "cellStyles",
  "公式以计算结果导出": "formulaResults",
  "合并单元格不会保留": "mergedCells",
  "无法读取表格内容，未保存": "snapshotReadFailed",
  "表格已在其他窗口或设备更新": "conflictMessage",
  "保存被服务器拒绝": "rejected",
  "网络异常": "networkError",
  "共享公式平移后超出工作表范围": "sharedFormulaRange",
  "不是有效的 .xlsx 文件（不支持 .xls、加密或损坏的工作簿）": "invalidXlsx",
  "工作簿解压后体积超过上限": "decompressedLimit",
  "缺少 workbook.xml": "missingWorkbook",
  "工作簿中没有工作表": "noSheets",
  "单元格引用无效": "invalidCellRef",
  "共享公式缺少主公式": "sharedFormulaMissing",
  "共享字符串索引无效": "invalidStringIndex",
  "数值单元格格式无效": "invalidNumberFormat",
  "单元格文本超过 32767 个字符": "textTooLong",
  "合并区域无效或超出范围": "invalidMerge",
  "工作簿中没有可导入的数据工作表": "noImportableSheets",
  "工作簿结构无效": "invalidStructure"
}));
const patterns: Array<[RegExp, string, string[]]> = [
  [/^非数据工作表「(.*)」$/s, "nonDataSheet", ["name"]],
  [/^只导出当前工作表「(.*)」，其余 (\d+) 张工作表不包含在 CSV 中$/s, "onlyCsvCurrent", ["name", "n"]],
  [/^文件超过 ([\d.]+) MB 上限$/, "fileLimit", ["mb"]],
  [/^工作表数量超过 (\d+) 个$/, "worksheetLimit", ["n"]],
  [/^工作表「(.*)」超过 (\d+) 行或 (\d+) 列$/s, "worksheetDimensions", ["name", "rows", "columns"]],
  [/^非空单元格超过 (\d+) 个$/, "cellLimit", ["n"]],
  [/^表格数据约 ([\d.]+) MB，超过 ([\d.]+) MB 上限$/, "dataSizeLimit", ["size", "limit"]],
  [/^CSV 超过 (\d+) 行$/, "csvRows", ["n"]],
  [/^CSV 超过 (\d+) 列$/, "csvColumns", ["n"]],
  [/^请求失败 \((\d+)\)$/, "requestFailed", ["status"]],
];
export function localizeSheetMessage(message: string | undefined, t: Translate): string | undefined {
  if (!message) return message;
  const key = knownMessages.get(message);
  if (key) return t("sheetEditorUi." + key);
  for (const [pattern, matchKey, keys] of patterns) {
    const match = pattern.exec(message);
    if (match) return t("sheetEditorUi." + matchKey, Object.fromEntries(keys.map((name, index) => [name, match[index + 1]])));
  }
  return message;
}
