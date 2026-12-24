/**
 * 手机本机库对外的少量状态。本机库和同步引擎只在 App 里下载；网页和桌面启动时只需要这些判断。
 */

/**
 * 本地库的 schema 比当前代码新：通常是热更新包升级过数据库后又回退到了旧版本。
 * 旧代码绝不能继续读写这个库（DCC-013），只能引导用户换回能打开它的新版本。
 */
export class NativeDatabaseUpgradeRequiredError extends Error {
  readonly code = "NATIVE_DATABASE_UPGRADE_REQUIRED";

  constructor(readonly databaseVersion: number, readonly supportedVersion: number) {
    super(`原生数据库版本 ${databaseVersion} 高于当前支持版本 ${supportedVersion}`);
    this.name = "NativeDatabaseUpgradeRequiredError";
  }
}

let lastOpenFailure: unknown = null;

/** 最近一次 openNativeDatabase 失败的原因；之后打开成功会清空。 */
export function getNativeDatabaseOpenFailure(): unknown {
  return lastOpenFailure;
}

export function setNativeDatabaseOpenFailure(failure: unknown): void {
  lastOpenFailure = failure;
}

let boundAccountReady: () => boolean = () => false;

/** 当前登录账号是否已经有可离线使用的本机库。 */
export function hasMobileBoundLocalAccount(): boolean {
  return boundAccountReady();
}

export function registerMobileBoundLocalAccount(probe: () => boolean): void {
  boundAccountReady = probe;
}
