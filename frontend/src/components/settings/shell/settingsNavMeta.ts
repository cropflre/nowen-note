import type { LucideIcon } from "lucide-react";

export type SettingsTabId =
  | "appearance"
  | "preferences"
  | "shortcuts"
  | "ai"
  | "automations"
  | "security"
  | "tokens"
  | "data"
  | "sync"
  | "folderSync"
  | "users"
  | "workspaces"
  | "extensions"
  | "diagnostics"
  | "logs"
  | "download"
  | "ecosystem"
  | "about";

export type SettingsNavGroupId = "craft" | "intelligence" | "dataSync" | "system";

export type NavIconMotion = "wiggle" | "bounce" | "tilt" | "spin";

export interface SettingsNavItem {
  id: SettingsTabId;
  label: string;
  icon: LucideIcon;
}

export interface SettingsTabMeta {
  group: SettingsNavGroupId;
  motion: NavIconMotion;
  badgeTone: string;
  activeText: string;
  activeBar: string;
  heroGlow: string;
  keywords: string[];
}

export const SETTINGS_NAV_GROUP_ORDER: SettingsNavGroupId[] = [
  "craft",
  "intelligence",
  "dataSync",
  "system",
];

export const SETTINGS_NAV_GROUP_META: Record<
  SettingsNavGroupId,
  { dotClass: string }
> = {
  craft: {
    dotClass: "bg-indigo-400",
  },
  intelligence: {
    dotClass: "bg-fuchsia-400",
  },
  dataSync: {
    dotClass: "bg-emerald-400",
  },
  system: {
    dotClass: "bg-amber-400",
  },
};

export const SETTINGS_TAB_META: Record<SettingsTabId, SettingsTabMeta> = {
  appearance: {
    group: "craft",
    motion: "tilt",
    badgeTone: "from-indigo-500/20 to-sky-500/20 text-indigo-600 ring-indigo-500/25 dark:text-indigo-300",
    activeText: "text-indigo-600 dark:text-indigo-300",
    activeBar: "bg-indigo-500",
    heroGlow: "from-indigo-500/12 via-sky-500/6 to-transparent",
    keywords: ["外观", "主题", "暗黑", "深色", "浅色", "皮肤", "字体", "字号", "语言", "語言", "言語", "언어", "时区", "站点", "图标", "横幅", "appearance", "theme", "dark", "light", "font", "skin", "language", "timezone", "time zone"],
  },
  preferences: {
    group: "craft",
    motion: "wiggle",
    badgeTone: "from-sky-500/20 to-cyan-500/20 text-sky-600 ring-sky-500/25 dark:text-sky-300",
    activeText: "text-sky-600 dark:text-sky-300",
    activeBar: "bg-sky-500",
    heroGlow: "from-sky-500/12 via-cyan-500/6 to-transparent",
    keywords: ["偏好", "编辑器", "习惯", "导航", "布局", "时区", "自动保存", "日历", "任务", "preferences", "editor", "layout", "timezone", "time zone", "utc"],
  },
  shortcuts: {
    group: "craft",
    motion: "bounce",
    badgeTone: "from-violet-500/20 to-indigo-500/20 text-violet-600 ring-violet-500/25 dark:text-violet-300",
    activeText: "text-violet-600 dark:text-violet-300",
    activeBar: "bg-violet-500",
    heroGlow: "from-violet-500/12 via-indigo-500/6 to-transparent",
    keywords: ["快捷键", "键盘", "按键", "热键", "shortcuts", "keyboard", "hotkey", "keycap"],
  },
  ai: {
    group: "intelligence",
    motion: "bounce",
    badgeTone: "from-fuchsia-500/20 to-violet-500/20 text-fuchsia-600 ring-fuchsia-500/25 dark:text-fuchsia-300",
    activeText: "text-fuchsia-600 dark:text-fuchsia-300",
    activeBar: "bg-fuchsia-500",
    heroGlow: "from-fuchsia-500/12 via-violet-500/6 to-transparent",
    keywords: ["ai", "模型", "助手", "对话", "向量", "嵌入", "openai", "claude", "gemini", "记忆", "归档", "model", "embedding", "llm"],
  },
  automations: {
    group: "intelligence",
    motion: "spin",
    badgeTone: "from-amber-500/20 to-orange-500/20 text-amber-600 ring-amber-500/25 dark:text-amber-300",
    activeText: "text-amber-600 dark:text-amber-300",
    activeBar: "bg-amber-500",
    heroGlow: "from-amber-500/12 via-orange-500/6 to-transparent",
    keywords: ["自动化", "规则", "定时", "触发", "工作流", "提醒", "automations", "workflow", "schedule", "cron"],
  },
  tokens: {
    group: "intelligence",
    motion: "wiggle",
    badgeTone: "from-cyan-500/20 to-teal-500/20 text-cyan-600 ring-cyan-500/25 dark:text-cyan-300",
    activeText: "text-cyan-600 dark:text-cyan-300",
    activeBar: "bg-cyan-500",
    heroGlow: "from-cyan-500/12 via-teal-500/6 to-transparent",
    keywords: ["令牌", "token", "mcp", "api", "密钥", "连接", "cli", "claude", "cursor"],
  },
  data: {
    group: "dataSync",
    motion: "bounce",
    badgeTone: "from-emerald-500/20 to-teal-500/20 text-emerald-600 ring-emerald-500/25 dark:text-emerald-300",
    activeText: "text-emerald-600 dark:text-emerald-300",
    activeBar: "bg-emerald-500",
    heroGlow: "from-emerald-500/12 via-teal-500/6 to-transparent",
    keywords: ["数据", "备份", "恢复", "导入", "导出", "webdav", "obsidian", "notion", "思源", "附件", "backup", "restore", "import", "export"],
  },
  sync: {
    group: "dataSync",
    motion: "spin",
    badgeTone: "from-teal-500/20 to-sky-500/20 text-teal-600 ring-teal-500/25 dark:text-teal-300",
    activeText: "text-teal-600 dark:text-teal-300",
    activeBar: "bg-teal-500",
    heroGlow: "from-teal-500/12 via-sky-500/6 to-transparent",
    keywords: ["同步", "多端", "nas", "服务器", "冲突", "离线", "sync", "server", "conflict", "offline"],
  },
  folderSync: {
    group: "dataSync",
    motion: "wiggle",
    badgeTone: "from-lime-500/20 to-emerald-500/20 text-lime-700 ring-lime-500/25 dark:text-lime-300",
    activeText: "text-lime-700 dark:text-lime-300",
    activeBar: "bg-lime-500",
    heroGlow: "from-lime-500/12 via-emerald-500/6 to-transparent",
    keywords: ["文件夹同步", "本地目录", "markdown", "folder", "mirror", "watch"],
  },
  security: {
    group: "system",
    motion: "tilt",
    badgeTone: "from-rose-500/20 to-orange-500/20 text-rose-600 ring-rose-500/25 dark:text-rose-300",
    activeText: "text-rose-600 dark:text-rose-300",
    activeBar: "bg-rose-500",
    heroGlow: "from-rose-500/12 via-orange-500/6 to-transparent",
    keywords: ["安全", "密码", "两步验证", "2fa", "会话", "设备", "隐私", "锁", "账号", "security", "password", "account"],
  },
  users: {
    group: "system",
    motion: "bounce",
    badgeTone: "from-blue-500/20 to-indigo-500/20 text-blue-600 ring-blue-500/25 dark:text-blue-300",
    activeText: "text-blue-600 dark:text-blue-300",
    activeBar: "bg-blue-500",
    heroGlow: "from-blue-500/12 via-indigo-500/6 to-transparent",
    keywords: ["用户", "成员", "管理员", "权限", "注册", "users", "members", "admin"],
  },
  workspaces: {
    group: "system",
    motion: "tilt",
    badgeTone: "from-amber-500/20 to-yellow-500/20 text-amber-700 ring-amber-500/25 dark:text-amber-300",
    activeText: "text-amber-700 dark:text-amber-300",
    activeBar: "bg-amber-500",
    heroGlow: "from-amber-500/12 via-yellow-500/6 to-transparent",
    keywords: ["工作区", "团队", "空间", "协作", "workspaces", "team"],
  },
  extensions: {
    group: "system",
    motion: "wiggle",
    badgeTone: "from-purple-500/20 to-pink-500/20 text-purple-600 ring-purple-500/25 dark:text-purple-300",
    activeText: "text-purple-600 dark:text-purple-300",
    activeBar: "bg-purple-500",
    heroGlow: "from-purple-500/12 via-pink-500/6 to-transparent",
    keywords: ["扩展", "插件", "运行时", "策略", "extensions", "plugins", "runtime"],
  },
  diagnostics: {
    group: "system",
    motion: "bounce",
    badgeTone: "from-emerald-500/20 to-sky-500/20 text-emerald-600 ring-emerald-500/25 dark:text-emerald-300",
    activeText: "text-emerald-600 dark:text-emerald-300",
    activeBar: "bg-emerald-500",
    heroGlow: "from-emerald-500/12 via-sky-500/6 to-transparent",
    keywords: ["诊断", "故障", "检查", "连接", "健康", "报告", "diagnostics", "health", "report", "troubleshoot"],
  },
  logs: {
    group: "system",
    motion: "tilt",
    badgeTone: "from-rose-500/20 to-amber-500/20 text-rose-600 ring-rose-500/25 dark:text-rose-300",
    activeText: "text-rose-600 dark:text-rose-300",
    activeBar: "bg-rose-500",
    heroGlow: "from-rose-500/12 via-amber-500/6 to-transparent",
    keywords: ["日志", "报错", "错误", "排查", "调试", "诊断", "审计", "操作记录", "docker", "logs", "error", "audit", "debug", "diagnostics"],
  },
  download: {
    group: "system",
    motion: "bounce",
    badgeTone: "from-sky-500/20 to-blue-500/20 text-sky-600 ring-sky-500/25 dark:text-sky-300",
    activeText: "text-sky-600 dark:text-sky-300",
    activeBar: "bg-sky-500",
    heroGlow: "from-sky-500/12 via-blue-500/6 to-transparent",
    keywords: ["下载", "客户端", "桌面端", "安卓", "windows", "macos", "apk", "download", "client"],
  },
  ecosystem: {
    group: "system",
    motion: "bounce",
    badgeTone: "from-indigo-500/20 to-emerald-500/20 text-indigo-600 ring-indigo-500/25 dark:text-indigo-300",
    activeText: "text-indigo-600 dark:text-indigo-300",
    activeBar: "bg-indigo-500",
    heroGlow: "from-indigo-500/12 via-emerald-500/6 to-transparent",
    keywords: ["弄文生态", "生态", "弄文影视", "弄文阅读", "弄文书签", "nowen", "video", "reader", "bookmark", "小程序", "微信", "miniprogram", "ecosystem"],
  },
  about: {
    group: "system",
    motion: "tilt",
    badgeTone: "from-pink-500/20 to-rose-500/20 text-pink-600 ring-pink-500/25 dark:text-pink-300",
    activeText: "text-pink-600 dark:text-pink-300",
    activeBar: "bg-pink-500",
    heroGlow: "from-pink-500/12 via-rose-500/6 to-transparent",
    keywords: ["关于", "版本", "更新", "赞助", "打赏", "社区", "qq", "公众号", "开源", "贡献者", "致谢", "b站", "哔哩哔哩", "bilibili", "什么值得买", "smzdm", "知乎", "zhihu", "小红书", "小紅書", "xiaohongshu", "抖音", "douyin", "about", "version", "update", "sponsor", "contributor", "contributors"],
  },
};

export function matchesSettingsSearch(item: SettingsNavItem, rawQuery: string, tagline: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;
  if (item.label.toLowerCase().includes(query)) return true;
  const meta = SETTINGS_TAB_META[item.id];
  if (tagline.toLowerCase().includes(query)) {
    return true;
  }
  return meta.keywords.some((keyword) => keyword.toLowerCase().includes(query));
}
