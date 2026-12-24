import type { TFunction } from "i18next";

// The transfer libraries keep their original diagnostics and data format. Only
// app-generated messages are localized on display, without translating names or file paths.
const exact: Record<string, string> = {
  "不是有效的待办备份文件": "badBackup",
  "不支持的备份格式": "badFormat",
  "文件超过 10MB，无法导入": "tooLarge",
  "JSON 文件格式错误，无法解析": "badJson",
  "CSV 存在未闭合的引号": "csvQuote",
  "CSV 中没有可导入的任务": "emptyCsv",
  "CSV 缺少 title/标题 列": "missingTitleColumn",
  "CSV 中没有有效标题": "emptyTitle",
  "正在读取任务、项目与依赖…": "collectTasks",
  "正在读取任务提醒…": "collectReminders",
  "备份数据已准备完成": "backupReady",
  "正在合并项目…": "mergingProjects",
  "正在导入任务…": "importTasks",
  "正在恢复依赖与提醒…": "restoreRelations",
  "导入完成": "importDone",
  "完整备份已准备完成": "archiveReady",
  "ZIP 文件损坏或不是有效的待办完整备份": "badZip",
  "ZIP 中缺少 tasks.json": "missingManifest",
  "tasks.json 格式错误，无法解析": "invalidManifest",
  "不支持的待办完整备份格式或版本": "archiveFormat",
  "压缩包中缺少图片文件": "noFile",
  "图片大小校验失败": "imageVerify",
  "任务正文中找不到对应图片引用": "imageReference",
  "任务与图片导入完成": "archiveImported",
  "导出失败，请稍后重试": "exportFailure",
  "无法读取该文件": "readFailure",
  "导入失败，请稍后重试": "importFailure"
};
const templates: Array<[RegExp, string, boolean]> = [
  [/^不支持的备份版本：(.+)$/, "badVersion", false],
  [/^任务层级存在循环引用：(.+)$/, "cycle", false],
  [/^第\ (.+)\ 个项目缺少名称$/, "projectMissing", false],
  [/^第\ (.+)\ 个任务缺少标题$/, "taskMissing", false],
  [/^项目数量超过\ (.+)$/, "projectLimit", false],
  [/^任务数量超过\ (.+)$/, "taskLimit", false],
  [/^依赖或提醒数量超过\ (.+)$/, "relationLimit", false],
  [/^项目\ ID\ 重复：(.+)$/, "duplicateProject", false],
  [/^任务\ ID\ 重复：(.+)$/, "duplicateTask", false],
  [/^第\ (.+)\ 条依赖缺少任务\ ID$/, "missingDependency", false],
  [/^第\ (.+)\ 条提醒缺少任务\ ID$/, "missingReminder", false],
  [/^(.+)\ 个任务的父任务不在文件中，将作为顶级任务导入$/, "missingParents", false],
  [/^(.+)\ 个任务引用了缺失项目，将导入到“无项目”$/, "missingProjects", false],
  [/^(.+)\ 个任务关联了源笔记；导入时将解除旧关联，避免跨空间错误链接$/, "linkedNotes", false],
  [/^正在合并项目\ (.+)$/, "mergeProgress", false],
  [/^项目“(.+)”已导入，但排序位置未能恢复$/, "orderFailed", false],
  [/^“(.+)”的父任务缺失，已作为顶级任务导入$/, "taskParent", false],
  [/^正在检查任务\ (.+)$/, "checkingTask", false],
  [/^“(.+)”缺少截止日期，循环规则已降级为不循环$/, "noDue", false],
  [/^“(.+)”的自定义循环规则无效，已降级为不循环$/, "badRepeat", false],
  [/^“(.+)”的循环来源尚未创建，来源关联未恢复$/, "repeatSource", false],
  [/^正在导入任务\ (.+)$/, "taskProgress", false],
  [/^正在恢复关联\ (.+)$/, "relationProgress", false],
  [/^导入失败，本次新建数据已尽量回滚：(.+)$/, "rollback", true],
  [/^图片“(.+)”下载失败（HTTP\ (.+)）$/, "imageDownload", false],
  [/^图片“(.+)”超过单图\ 50MB\ 限制$/, "imageLimit", false],
  [/^任务图片超过\ (.+)\ 张，无法生成完整备份$/, "tooManyImages", false],
  [/^正在收集任务图片\ (.+)$/, "collectImages", false],
  [/^任务图片总大小超过\ (.+)，无法生成完整备份$/, "imagesSize", false],
  [/^正在压缩完整备份\ (.+)%$/, "compress", false],
  [/^完整备份中的第\ (.+)\ 张图片元数据不完整$/, "missingMetadata", false],
  [/^完整备份中的图片路径不安全：(.+)$/, "unsafePath", false],
  [/^完整备份中的图片大小无效：(.+)$/, "invalidSize", false],
  [/^完整备份超过\ (.+)，无法导入$/, "archiveLimit", false],
  [/^完整备份中的图片超过\ (.+)\ 张$/, "archiveImageLimit", false],
  [/^完整备份中的图片总大小超过\ (.+)$/, "archiveImageSize", false],
  [/^ZIP\ 中缺少图片文件：(.+)$/, "missingImage", false],
  [/^将恢复\ (.+)\ 张任务图片（(.+)）$/, "restoreImageHint", false],
  [/^正在恢复任务图片\ (.+)$/, "restoreImagesProgress", false],
  [/^“(.+)”恢复失败：(.+)$/, "imageRestoreFailure", true],
  [/^任务“(.+)”的图片\ URL\ 更新失败：(.+)$/, "updateImageFailure", true],
  [/^(.+)\ 张图片对应的任务因重复跳过或未新建，因此未恢复$/, "skippedTargets", false],
];

export function translateTaskTransferMessage(t: TFunction, message: string, depth = 0): string {
  if (depth > 4) return message;
  if (Object.hasOwn(exact, message)) return t(`taskTransfer.${exact[message]}`);
  for (const [pattern, key, nested] of templates) {
    const match = pattern.exec(message);
    if (!match) continue;
    const detail = nested && key === "rollback" ? translateTaskTransferMessage(t, match[1], depth + 1) : match[1];
    const extra = nested && match[2] ? translateTaskTransferMessage(t, match[2], depth + 1) : match[2];
    return t(`taskTransfer.${key}`, { detail, extra });
  }
  return message;
}
