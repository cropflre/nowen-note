import {
  Banknote,
  Bike,
  Bus,
  Compass,
  CreditCard,
  Gamepad2,
  Gem,
  Gift,
  GraduationCap,
  HeartPulse,
  House,
  Lamp,
  Landmark,
  Laptop,
  RefreshCw,
  Shirt,
  ShoppingBag,
  Smartphone,
  Sparkles,
  Tag,
  TrendingUp,
  Utensils,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { FinanceAccount, FinanceAccountType, FinanceCategory } from "./financeTypes";

export const FINANCE_ICONS = {
  wallet: Wallet,
  banknote: Banknote,
  landmark: Landmark,
  smartphone: Smartphone,
  "credit-card": CreditCard,
  "trending-up": TrendingUp,
  house: House,
  tag: Tag,
} satisfies Record<string, LucideIcon>;

export const ACCOUNT_STYLE: Record<FinanceAccountType, {
  icon: keyof typeof FINANCE_ICONS;
  badge: string;
  accent: string;
}> = {
  cash: {
    icon: "banknote",
    badge: "bg-emerald-500/12 text-emerald-600 ring-1 ring-emerald-500/20 dark:text-emerald-300",
    accent: "from-emerald-400/12 to-transparent",
  },
  bank: {
    icon: "landmark",
    badge: "bg-sky-500/12 text-sky-600 ring-1 ring-sky-500/20 dark:text-sky-300",
    accent: "from-sky-400/12 to-transparent",
  },
  ewallet: {
    icon: "smartphone",
    badge: "bg-teal-500/12 text-teal-600 ring-1 ring-teal-500/20 dark:text-teal-300",
    accent: "from-teal-400/12 to-transparent",
  },
  credit: {
    icon: "credit-card",
    badge: "bg-rose-500/12 text-rose-600 ring-1 ring-rose-500/20 dark:text-rose-300",
    accent: "from-rose-400/12 to-transparent",
  },
  investment: {
    icon: "trending-up",
    badge: "bg-violet-500/12 text-violet-600 ring-1 ring-violet-500/20 dark:text-violet-300",
    accent: "from-violet-400/12 to-transparent",
  },
  other: {
    icon: "wallet",
    badge: "bg-amber-500/12 text-amber-600 ring-1 ring-amber-500/20 dark:text-amber-300",
    accent: "from-amber-400/12 to-transparent",
  },
};

// 单个 Emoji 可由肤色、连接符、国旗或键帽的多个码点组成。
const emojiIcon = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F}|\p{Extended_Pictographic}[\uFE0E\uFE0F]?\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}[\uFE0E\uFE0F]?\p{Emoji_Modifier}?)*)$/u;

function resolveIcon(value: string): LucideIcon | string | undefined {
  const icon = value.trim();
  const key = icon.toLowerCase();
  if (Object.hasOwn(FINANCE_ICONS, key)) return FINANCE_ICONS[key as keyof typeof FINANCE_ICONS];
  if (emojiIcon.test(icon)) return icon;
}

export function financeColor(value: string): string | undefined {
  const color = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(color)) return color;
  if (/^#[0-9a-f]{3}$/.test(color)) return "#" + [...color.slice(1)].map((digit) => digit.repeat(2)).join("");
}

function iconColors(color: string) {
  return {
    color: `color-mix(in srgb, ${color} 45%, var(--color-text-primary))`,
    backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)`,
    boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${color} 32%, transparent)`,
  };
}

function Glyph({ icon: Icon, size }: { icon: LucideIcon | string; size: number }) {
  return typeof Icon === "string" ? <span className="leading-none" style={{ fontSize: size }}>{Icon}</span> : <Icon size={size} />;
}

export function AccountIcon({
  account, className, size = 16,
}: { account: Pick<FinanceAccount, "type" | "icon" | "color">; className?: string; size?: number }) {
  const fallback = ACCOUNT_STYLE[account.type] ?? ACCOUNT_STYLE.other;
  const color = financeColor(account.color);
  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex shrink-0 items-center justify-center", color ? "text-tx-primary" : fallback.badge, className)}
      style={color ? iconColors(color) : undefined}
    >
      <Glyph icon={resolveIcon(account.icon) ?? FINANCE_ICONS[fallback.icon]} size={size} />
    </span>
  );
}

export const SYSTEM_CATEGORY_STYLE: Record<string, { icon: LucideIcon; badge: string; active: string }> = {
  food: {
    icon: Utensils,
    badge: "bg-amber-500/12 text-amber-600 dark:text-amber-300",
    active: "border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-200",
  },
  transport: {
    icon: Bus,
    badge: "bg-sky-500/12 text-sky-600 dark:text-sky-300",
    active: "border-sky-500/50 bg-sky-500/15 text-sky-700 dark:text-sky-200",
  },
  shopping: {
    icon: ShoppingBag,
    badge: "bg-pink-500/12 text-pink-600 dark:text-pink-300",
    active: "border-pink-500/50 bg-pink-500/15 text-pink-700 dark:text-pink-200",
  },
  housing: {
    icon: House,
    badge: "bg-indigo-500/12 text-indigo-600 dark:text-indigo-300",
    active: "border-indigo-500/50 bg-indigo-500/15 text-indigo-700 dark:text-indigo-200",
  },
  entertainment: {
    icon: Gamepad2,
    badge: "bg-violet-500/12 text-violet-600 dark:text-violet-300",
    active: "border-violet-500/50 bg-violet-500/15 text-violet-700 dark:text-violet-200",
  },
  medical: {
    icon: HeartPulse,
    badge: "bg-rose-500/12 text-rose-600 dark:text-rose-300",
    active: "border-rose-500/50 bg-rose-500/15 text-rose-700 dark:text-rose-200",
  },
  education: {
    icon: GraduationCap,
    badge: "bg-teal-500/12 text-teal-600 dark:text-teal-300",
    active: "border-teal-500/50 bg-teal-500/15 text-teal-700 dark:text-teal-200",
  },
  digital: {
    icon: Smartphone,
    badge: "bg-cyan-500/12 text-cyan-600 dark:text-cyan-300",
    active: "border-cyan-500/50 bg-cyan-500/15 text-cyan-700 dark:text-cyan-200",
  },
  salary: {
    icon: Wallet,
    badge: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-300",
    active: "border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-200",
  },
  bonus: {
    icon: Gift,
    badge: "bg-amber-500/12 text-amber-600 dark:text-amber-300",
    active: "border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-200",
  },
  investment: {
    icon: TrendingUp,
    badge: "bg-violet-500/12 text-violet-600 dark:text-violet-300",
    active: "border-violet-500/50 bg-violet-500/15 text-violet-700 dark:text-violet-200",
  },
  resale: {
    icon: RefreshCw,
    badge: "bg-teal-500/12 text-teal-600 dark:text-teal-300",
    active: "border-teal-500/50 bg-teal-500/15 text-teal-700 dark:text-teal-200",
  },
  electronics: {
    icon: Laptop,
    badge: "bg-cyan-500/12 text-cyan-600 dark:text-cyan-300",
    active: "border-cyan-500/50 bg-cyan-500/15 text-cyan-700 dark:text-cyan-200",
  },
  home: {
    icon: Lamp,
    badge: "bg-amber-500/12 text-amber-600 dark:text-amber-300",
    active: "border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-200",
  },
  apparel: {
    icon: Shirt,
    badge: "bg-pink-500/12 text-pink-600 dark:text-pink-300",
    active: "border-pink-500/50 bg-pink-500/15 text-pink-700 dark:text-pink-200",
  },
  vehicle: {
    icon: Bike,
    badge: "bg-sky-500/12 text-sky-600 dark:text-sky-300",
    active: "border-sky-500/50 bg-sky-500/15 text-sky-700 dark:text-sky-200",
  },
  outdoor: {
    icon: Compass,
    badge: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-300",
    active: "border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-200",
  },
  collection: {
    icon: Gem,
    badge: "bg-violet-500/12 text-violet-600 dark:text-violet-300",
    active: "border-violet-500/50 bg-violet-500/15 text-violet-700 dark:text-violet-200",
  },
  other: {
    icon: Sparkles,
    badge: "bg-slate-500/12 text-slate-600 dark:text-slate-300",
    active: "border-slate-500/45 bg-slate-500/14 text-tx-primary",
  },
};

export function systemCategoryStyle(systemKey: string | null | undefined) {
  if (!systemKey) return undefined;
  return Object.hasOwn(SYSTEM_CATEGORY_STYLE, systemKey) ? SYSTEM_CATEGORY_STYLE[systemKey] : undefined;
}

export function CategoryIcon({
  category, className, size = 12,
}: { category: Pick<FinanceCategory, "icon" | "color">; className?: string; size?: number }) {
  const icon = resolveIcon(category.icon);
  const color = financeColor(category.color);
  return icon ? (
    <span aria-hidden="true" className={cn("inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-app-hover text-tx-secondary", className)}
      style={color ? iconColors(color) : undefined}>
      <Glyph icon={icon} size={size} />
    </span>
  ) : (
    <span aria-hidden="true" className={cn("h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-app-surface", className)}
      style={{ backgroundColor: color ?? "var(--color-text-tertiary)" }} />
  );
}
