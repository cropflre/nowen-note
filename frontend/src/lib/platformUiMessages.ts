import type { TFunction } from "i18next";

// Localize known app-generated runtime diagnostics at the UI boundary.
const exact: Record<string, string> = {
  "检查更新失败": "updateFailed",
  "启用失败": "enableFailed",
  "解锁失败，请使用密码登录": "unlockFail",
  "登录态已失效，请重新输入密码": "sessionExpired",
  "服务器无响应，请检查网络": "serverUnresponsive",
  "网络异常，请使用密码登录": "networkError",
  "请输入验证码或恢复码": "twoRequired",
  "验证码或恢复码不正确，请重试": "twoInvalid",
  "登录验证已过期，请重新输入账号密码": "twoExpired",
  "验证失败，请稍后重试": "twoFailed",
  "当前平台不支持热更新": "platformUnsupported",
  "这个安装包不支持热更新": "packageUnsupported",
  "这个安装包没有配置热更新公钥": "noPublicKey",
  "正在检查更新…": "checkingStatus",
  "当前安装包暂无可用的热更新": "noUpdate",
  "当前版本已被撤回，重启后恢复为安装包自带的版本": "withdrawnBundled",
  "当前版本已被撤回，重启后恢复为可用的版本": "withdrawnAvailable",
  "更新后启动失败，已恢复到安装包自带的版本": "androidRollback",
  "开发环境不启用热更新": "development",
  "商店版由 Microsoft Store 管理更新": "storeManaged",
  "安装包里的热更新公钥无效": "badPublicKey",
  "热更新加载器出错，已使用安装包自带的版本": "loaderError",
  "热更新未启用": "disabled",
  "未知错误": "unknownError",
  "无法获取更新信息": "getFailed",
  "下载失败": "downloadFailed",
  "文件校验失败": "fileVerification",
  "无法使用安装目录里的后端依赖": "backendDependency",
  "启动超时，界面没有完成加载": "timeoutStartup",
  "主进程启动失败": "mainStartup",
  "版本已撤回": "withdrawn",
  "当前环境不支持快速登录": "quickUnsupported",
  "缺少登录凭证": "missingCredentials",
  "生物识别组件不可用": "biometryUnavailable",
  "设备未启用指纹 / 人脸或锁屏密码，请先在系统设置中启用": "biometryDisabled",
  "已取消": "cancelled",
  "保存失败": "saveFailed",
  "当前版本": "missingCurrent",
  "目标版本": "missingTarget"
};
const patterns: Array<[RegExp, string, string]> = [
  [/^正在下载\ v(.+)…$/, "downloading", "version"],
  [/^新版本\ v(.+)\ 已下载，重启应用后生效$/, "downloaded", "version"],
  [/^检查更新失败：(.+)$/, "updateError", "detail"],
  [/^连续\ (.+)\ 次启动都没有完成$/, "trialFailures", "count"],
];
export function translatePlatformMessage(t: TFunction, message: string | null | undefined, depth = 0): string {
  if (!message || depth > 4) return message || "";
  if (Object.hasOwn(exact, message)) return t(`platformUi.${exact[message]}`);
  for (const [pattern, key, param] of patterns) {
    const match = pattern.exec(message);
    if (match) {
      const value = param === "detail" ? translatePlatformMessage(t, match[1], depth + 1) : match[1];
      return t(`platformUi.${key}`, { [param]: value });
    }
  }
  return message;
}
