import i18n from "i18next";

/** 手机存储空间不足时，文件插件、原生代码和本机数据库的报错各不相同，统一在这里识别。 */
export function isDeviceStorageFull(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  return code === "NO_SPACE" || /ENOSPC|No space left|database or disk is full/i.test(String(message ?? error));
}

/** 把底层的英文报错换成用户看得懂的说明；其他错误原样返回。 */
export function explainStorageError(error: unknown): unknown {
  return isDeviceStorageFull(error) ? Object.assign(new Error(i18n.t("androidFiles.NO_SPACE")), { code: "NO_SPACE" }) : error;
}
