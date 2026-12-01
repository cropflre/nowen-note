/**
 * Constants - 全局常量定义
 */

/** Preferences 存储 key */
export const PREF_KEY_SERVER_URL = 'nowen_server_url';
export const PREF_KEY_LAST_SERVER_URL = 'nowen_last_server_url';
export const PREF_KEY_PRIVACY_CONSENT = 'nowen_privacy_consent';

/** 健康检查超时（ms） */
export const HEALTH_CHECK_TIMEOUT_MS = 8000;

/** WebView User-Agent 后缀，供前端识别鸿蒙环境 */
export const HARMONY_UA_SUFFIX = 'NowenNote/HarmonyOS';

/** 连接失败重试次数 */
export const MAX_CONNECT_RETRIES = 3;
