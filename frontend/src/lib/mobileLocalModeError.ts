import i18n from "i18next";

/** 单独放一个文件：手机同步引擎会用到 mobileLocalMode，它的静态依赖里不能有 npm 包。 */
export class MobileLocalModeRemoteRequestError extends Error {
  readonly code = "MOBILE_LOCAL_ONLY";

  constructor(readonly path: string) {
    // 这句话会直接显示在界面上，接口地址只留给排查用。
    super(i18n.t("mobileSync.needsServer"));
    this.name = "MobileLocalModeRemoteRequestError";
  }
}
