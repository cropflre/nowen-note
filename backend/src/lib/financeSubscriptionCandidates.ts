import {
  advanceSubscriptionDate,
  daysBetween,
  matchSubscriptionTransaction,
  parseMatchKeywords,
  type SubscriptionCycle,
  type SubscriptionKind,
  type SubscriptionStatus,
} from "./financeMath.js";

export interface CandidateSourceTransaction {
  id: string;
  amountCents: number;
  occurredOn: string;
  note: string;
  payee: string;
  tags: string[];
  accountId: string;
  accountName: string | null;
  categoryId: string | null;
  categoryName: string | null;
}

export interface ExistingSubscriptionLite {
  id: string;
  name: string;
  kind: SubscriptionKind;
  status: SubscriptionStatus;
  matchKeywords: string;
  keywords: string[];
}

export interface SubscriptionCandidateSample {
  transactionId: string;
  occurredOn: string;
  amountCents: number;
  payee: string;
  note: string;
  accountId: string;
  accountName: string | null;
}

export interface SubscriptionCandidate {
  groupKey: string;
  name: string;
  kind: SubscriptionKind;
  cycle: SubscriptionCycle;
  cycleDays: number | null;
  cycleUncertain: boolean;
  medianIntervalDays: number | null;
  cycleConfidence: number;
  amountCents: number;
  matchKeywords: string[];
  count: number;
  totalCents: number;
  firstOn: string;
  lastOn: string;
  nextDueOn: string | null;
  possiblyStopped: boolean;
  daysSinceLast: number;
  suggestedAccountId: string | null;
  suggestedCategoryId: string | null;
  samples: SubscriptionCandidateSample[];
}

export interface SubscriptionKeywordSuggestion {
  subscriptionId: string;
  subscriptionName: string;
  groupKey: string;
  existingKeywords: string[];
  suggestedKeywords: string[];
  mergedMatchKeywords: string;
  currentMatchedCount: number;
  additionalCount: number;
  additionalAmountCents: number;
  samples: SubscriptionCandidateSample[];
}

export interface DiscoverCandidatesResult {
  analyzedTransactionCount: number;
  candidates: SubscriptionCandidate[];
  keywordSuggestions: SubscriptionKeywordSuggestion[];
}

// ---------------------------------------------------------------------------
// 常量与正则规则（覆盖 Issue #957 全部聚合规则与两个踩实判据坑）
// ---------------------------------------------------------------------------

const STOPPED_THRESHOLD_DAYS = 100;
const PAREN_SEGMENT_RE = /[（(【\[]([^）)】\]]+)[）)】\]]/g;

// 坑 2：精准识别通信运营商，严格排除「移动互联 / 移动支付 / 移动端 / 移动硬盘 / 移动电源 / 移动固态 / 移动存储」等误伤词
const TELCO_PROVINCE_MOBILE_RE =
  /(?:北京|上海|天津|重庆|河北|山西|辽宁|吉林|黑龙江|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|海南|四川|贵州|云南|陕西|甘肃|青海|台湾|内蒙古|广西|西藏|宁夏|新疆)移动/;
const TELCO_OPERATOR_RE =
  /(?:中国移动|中国联通|中国电信|中国广电|中广电移动网络有限公司|中广电|中移铁通|联通|电信|广电网络|(?<![互])移动(?!互联|支付|端|硬盘|电源|固态|存储|办公|开发|设备|餐车|pos|充电))/i;
// 坑 1：账单里经常只写「充值」而没有「话费」二字，需结合运营商名 + 充值类词判定
const TELCO_ACTION_RE = /话费|充值|流量|套餐|月租|缴费|通信费|手机费|停机保号/;
const TELCO_DIRECT_RE = /话费|手机充值|手机缴费|手机话费/;
const TELCO_EXCLUDE_RE =
  /石化|加油|油卡|e充电|充电桩|充电宝|汽车充电|燃气|卡表|地铁|公交|一卡通|水卡|电卡|饭卡|校园卡|游戏|点卡|q币|steam|app\s*store|苹果充值|话费券回收/i;

// 常见运营商规范名称提取（避免输出裸「移动」「充值」污染匹配词）
const TELCO_KEYWORD_EXTRACTORS: Array<{ pattern: RegExp; canonical?: string }> = [
  { pattern: /中广电移动网络有限公司/ },
  { pattern: /中广电/, canonical: "中广电" },
  { pattern: /中国广电/, canonical: "中国广电" },
  { pattern: /中国移动/, canonical: "中国移动" },
  { pattern: TELCO_PROVINCE_MOBILE_RE },
  { pattern: /中国电信/, canonical: "中国电信" },
  { pattern: /(?:北京|上海|天津|重庆|河北|山西|辽宁|吉林|黑龙江|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|海南|四川|贵州|云南|陕西|甘肃|青海|台湾|内蒙古|广西|西藏|宁夏|新疆)电信/ },
  { pattern: /中国联通/, canonical: "中国联通" },
  { pattern: /(?:北京|上海|天津|重庆|河北|山西|辽宁|吉林|黑龙江|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|海南|四川|贵州|云南|陕西|甘肃|青海|台湾|内蒙古|广西|西藏|宁夏|新疆)联通/ },
];

interface UtilityRule {
  groupKey: string;
  name: string;
  pattern: RegExp;
  exclude?: RegExp;
  baseKeywords: string[];
}

const UTILITY_RULES: UtilityRule[] = [
  {
    groupKey: "utility:水费",
    name: "水费",
    pattern: /水费|水务|自来水/,
    exclude: /矿泉水|水果|水杯|纯净水|饮用水|洗车水/,
    baseKeywords: ["水费"],
  },
  {
    groupKey: "utility:电费",
    name: "电费",
    pattern: /(?<!充)电费|国网电力|南方电网|供电局|供电公司|供电所|电力公司|国家电网/,
    exclude: /e充电|充电桩|汽车充电|充电宝|来电|怪兽充电|街电|小电/,
    baseKeywords: ["电费"],
  },
  {
    groupKey: "utility:燃气",
    name: "燃气费",
    pattern: /燃气|天然气|煤气费|卡表充值|港华燃气|新奥燃气|华润燃气|昆仑燃气/,
    baseKeywords: ["燃气"],
  },
  {
    groupKey: "utility:宽带",
    name: "宽带",
    pattern: /宽带|光纤宽带|家庭宽带/,
    baseKeywords: ["宽带"],
  },
  {
    groupKey: "utility:物业",
    name: "物业费",
    pattern: /物业费|物业管理费|物业服务费/,
    baseKeywords: ["物业费"],
  },
  {
    groupKey: "utility:房租",
    name: "房租",
    pattern: /房租|月租房|租金|自如租房|贝壳租房/,
    exclude: /充电宝租金|租车|共享单车/,
    baseKeywords: ["房租"],
  },
  {
    groupKey: "utility:供暖",
    name: "供暖费",
    pattern: /供暖费|采暖费|暖气费|热力公司/,
    baseKeywords: ["供暖"],
  },
];

interface MemberBrandRule {
  groupKey: string;
  name: string;
  pattern: RegExp;
  defaultKeyword: string;
}

const MEMBER_BRAND_RULES: MemberBrandRule[] = [
  { groupKey: "member:网易云音乐", name: "网易云音乐", pattern: /网易云音乐|黑胶VIP/i, defaultKeyword: "网易云音乐" },
  { groupKey: "member:QQ音乐", name: "QQ音乐", pattern: /QQ音乐|绿钻/i, defaultKeyword: "QQ音乐" },
  { groupKey: "member:酷狗音乐", name: "酷狗音乐", pattern: /酷狗音乐/i, defaultKeyword: "酷狗音乐" },
  { groupKey: "member:Spotify", name: "Spotify", pattern: /\bspotify\b/i, defaultKeyword: "Spotify" },
  { groupKey: "member:AppleMusic", name: "Apple Music", pattern: /apple\s*music/i, defaultKeyword: "Apple Music" },
  { groupKey: "member:iCloud", name: "iCloud", pattern: /\bicloud\b/i, defaultKeyword: "iCloud" },
  { groupKey: "member:哔哩哔哩", name: "哔哩哔哩大会员", pattern: /哔哩哔哩|bilibili|大会员/i, defaultKeyword: "哔哩哔哩" },
  { groupKey: "member:爱奇艺", name: "爱奇艺会员", pattern: /爱奇艺|iqiyi/i, defaultKeyword: "爱奇艺" },
  { groupKey: "member:腾讯视频", name: "腾讯视频会员", pattern: /腾讯视频|超级影视VIP/i, defaultKeyword: "腾讯视频" },
  { groupKey: "member:优酷", name: "优酷会员", pattern: /优酷|youku/i, defaultKeyword: "优酷" },
  { groupKey: "member:芒果TV", name: "芒果TV会员", pattern: /芒果TV|芒果会员/i, defaultKeyword: "芒果TV" },
  { groupKey: "member:YouTube", name: "YouTube Premium", pattern: /youtube\s*premium|youtube/i, defaultKeyword: "YouTube" },
  { groupKey: "member:Netflix", name: "Netflix", pattern: /\bnetflix\b/i, defaultKeyword: "Netflix" },
  { groupKey: "member:百度网盘", name: "百度网盘", pattern: /百度网盘|度盘/i, defaultKeyword: "百度网盘" },
  { groupKey: "member:夸克网盘", name: "夸克网盘", pattern: /夸克网盘|夸克扫描王/i, defaultKeyword: "夸克网盘" },
  { groupKey: "member:阿里云盘", name: "阿里云盘", pattern: /阿里云盘/i, defaultKeyword: "阿里云盘" },
  { groupKey: "member:115网盘", name: "115网盘", pattern: /115网盘|115生活/i, defaultKeyword: "115" },
  { groupKey: "member:OneDrive", name: "Microsoft 365", pattern: /onedrive|microsoft\s*365|office\s*365/i, defaultKeyword: "Microsoft" },
  { groupKey: "member:GoogleOne", name: "Google One", pattern: /google\s*one/i, defaultKeyword: "Google One" },
  { groupKey: "member:阿里云", name: "阿里云", pattern: /阿里云(?!盘)/i, defaultKeyword: "阿里云" },
  { groupKey: "member:腾讯云", name: "腾讯云", pattern: /腾讯云/i, defaultKeyword: "腾讯云" },
  { groupKey: "member:华为云", name: "华为云", pattern: /华为云|华为云空间/i, defaultKeyword: "华为云" },
  { groupKey: "member:Cloudflare", name: "Cloudflare", pattern: /\bcloudflare\b/i, defaultKeyword: "Cloudflare" },
  { groupKey: "member:GitHub", name: "GitHub", pattern: /\bgithub\b/i, defaultKeyword: "GitHub" },
  { groupKey: "member:ChatGPT", name: "ChatGPT", pattern: /openai|chatgpt/i, defaultKeyword: "OpenAI" },
  { groupKey: "member:Claude", name: "Claude", pattern: /anthropic|claude\.ai|claude\s*pro/i, defaultKeyword: "Claude" },
  { groupKey: "member:Cursor", name: "Cursor", pattern: /\bcursor\b/i, defaultKeyword: "Cursor" },
  { groupKey: "member:京东PLUS", name: "京东 PLUS", pattern: /京东\s*plus|plus会员/i, defaultKeyword: "京东PLUS" },
  { groupKey: "member:淘宝88VIP", name: "淘宝 88VIP", pattern: /88vip/i, defaultKeyword: "88VIP" },
  { groupKey: "member:美团会员", name: "美团会员", pattern: /美团会员|神会员|美团买菜会员/i, defaultKeyword: "美团会员" },
  { groupKey: "member:饿了么会员", name: "饿了么超级吃货卡", pattern: /超级吃货卡|饿了么会员/i, defaultKeyword: "超级吃货卡" },
  { groupKey: "member:拼多多省钱月卡", name: "拼多多省钱月卡", pattern: /省钱月卡/i, defaultKeyword: "省钱月卡" },
  { groupKey: "member:WPS", name: "WPS 会员", pattern: /\bwps\b|金山办公/i, defaultKeyword: "WPS" },
  { groupKey: "member:微信读书", name: "微信读书", pattern: /微信读书/i, defaultKeyword: "微信读书" },
  { groupKey: "member:知乎盐选", name: "知乎盐选", pattern: /盐选会员|知乎盐选/i, defaultKeyword: "盐选" },
  { groupKey: "member:喜马拉雅", name: "喜马拉雅", pattern: /喜马拉雅/i, defaultKeyword: "喜马拉雅" },
  { groupKey: "member:Notion", name: "Notion", pattern: /\bnotion\b/i, defaultKeyword: "Notion" },
  { groupKey: "member:JetBrains", name: "JetBrains", pattern: /\bjetbrains\b/i, defaultKeyword: "JetBrains" },
  { groupKey: "member:Adobe", name: "Adobe", pattern: /\badobe\b/i, defaultKeyword: "Adobe" },
  { groupKey: "member:1Password", name: "1Password", pattern: /1password/i, defaultKeyword: "1Password" },
  { groupKey: "member:迅雷", name: "迅雷会员", pattern: /迅雷/i, defaultKeyword: "迅雷" },
];

const RECURRING_CUE_RE =
  /会员|续费|订阅|月卡|季卡|年卡|分摊|套餐|包月|包年|自动扣费|自动续费|代扣|vip|pro|plus|premium|subscription|membership|cloud|server|vps|互联服务/i;

const GENERIC_NOISE_MERCHANTS = new Set([
  "消费",
  "支出",
  "转账",
  "付款",
  "支付",
  "购物",
  "商品",
  "充值",
  "商户",
  "其他",
  "微信支付",
  "支付宝",
  "财付通",
  "京东支付",
  "美团",
  "淘宝",
  "拼多多",
  "抖音",
  "超市",
  "便利店",
  "餐厅",
  "餐饮",
  "外卖",
  "打车",
  "滴滴",
  "顺丰",
  "快递",
]);

// ---------------------------------------------------------------------------
// 文本归一化（去掉月份、期数、姓名掩码、手机号、面额、括号噪声等可变片段）
// ---------------------------------------------------------------------------

export function extractCounterpartySegments(text: string): string[] {
  const out: string[] = [];
  PAREN_SEGMENT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PAREN_SEGMENT_RE.exec(text)) !== null) {
    const seg = m[1]?.trim();
    if (seg) out.push(seg);
  }
  return out;
}

export function normalizeMerchantName(raw: string): string {
  let s = raw.trim();
  if (!s) return "";

  // 去掉括号内的附加说明（保留括号外主体；若主体为空再回退括号内容）
  const withoutParens = s.replace(/[（(【\[][^）)】\]]*[）)】\]]/g, " ").trim();
  s = withoutParens || extractCounterpartySegments(s)[0] || s;

  // 去掉常见账单渠道前缀（例如「财付通-」「微信支付-」「支付宝-」）
  s = s.replace(/^(?:财付通|微信支付|支付宝|云闪付|网银在线|银联|美团支付|京东支付|拼多多支付)\s*[-—–·:：/]\s*/i, "");

  // 去掉完整日期、年月、月份与期数（如「2025年12月」「12月第1期」「第3/12期」「2025-12」）
  s = s
    .replace(/\b20\d{2}[-/年.]\d{1,2}(?:[-/月.]\d{1,2}日?)?\b/g, " ")
    .replace(/\d{1,2}\s*月\s*第\s*\d+\s*期/g, " ")
    .replace(/第\s*\d+(?:\s*\/\s*\d+)?\s*期/g, " ")
    .replace(/(?<![a-z0-9])\d{1,2}\s*月/gi, " ");

  // 去掉手机号、脱敏手机号、脱敏账号与姓名掩码（如「18X****XXXX」「88****志亮」「*小某」）
  s = s
    .replace(/为?\s*1[3-9][\d*xX]{1,10}\s*(?:充值|缴费)?/g, " ")
    .replace(/\b\d{2,}\*{2,}[^\s\-—–,，。]*/g, " ")
    .replace(/\*[\u4e00-\u9fa5A-Za-z]{1,4}/g, " ")
    .replace(/\*{2,}/g, " ");

  // 去掉面额、金额、警示语及个人归属词（如「10.0元」「谨防诈骗」「我家」「自动缴费」）
  s = s
    .replace(/[¥￥]?\s*\d+(?:\.\d{1,2})?\s*元/g, " ")
    .replace(/谨防诈骗|自动缴费|自动扣款|自动续费|免密支付|先享后付|代扣|我家|本人/g, " ");

  // 清理连接符和多余空白
  s = s
    .replace(/[-—–·•:：/\\|,，。;；!！?？]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return s;
}

// ---------------------------------------------------------------------------
// 组归类：Utility / Telco / Curated Membership / Generic Recurring Merchant
// ---------------------------------------------------------------------------

interface GroupClassification {
  groupKey: string;
  name: string;
  kind: SubscriptionKind;
  isCatalogGroup: boolean;
  /** 本条流水对本组贡献的候选关键词 */
  observedKeywords: string[];
}

export function isTelcoRechargeText(fullText: string): boolean {
  if (!fullText) return false;
  if (TELCO_EXCLUDE_RE.test(fullText)) {
    // 明确命中非话费充值（石化/充电桩/燃气/游戏点卡等）直接排除
    return false;
  }
  if (TELCO_DIRECT_RE.test(fullText)) {
    return true;
  }
  // 坑 1 + 坑 2：运营商名（带前后断言防误伤） + 充值/流量/套餐/月租/缴费词
  if (TELCO_OPERATOR_RE.test(fullText) && TELCO_ACTION_RE.test(fullText)) {
    return true;
  }
  return false;
}

function extractTelcoKeywordsFromTx(tx: CandidateSourceTransaction): string[] {
  const out: string[] = [];
  const fullText = `${tx.payee} ${tx.note}`;
  if (TELCO_DIRECT_RE.test(tx.note) || TELCO_DIRECT_RE.test(tx.payee)) {
    out.push("话费");
  }
  for (const seg of [tx.payee, ...extractCounterpartySegments(tx.note)]) {
    const clean = seg.trim();
    if (!clean) continue;
    for (const rule of TELCO_KEYWORD_EXTRACTORS) {
      const m = rule.pattern.exec(clean);
      if (m) {
        out.push(rule.canonical ?? m[0]);
      }
    }
  }
  if (out.length === 0) {
    for (const rule of TELCO_KEYWORD_EXTRACTORS) {
      const m = rule.pattern.exec(fullText);
      if (m) {
        out.push(rule.canonical ?? m[0]);
      }
    }
  }
  return out;
}

export function classifyTransactionGroup(tx: CandidateSourceTransaction): GroupClassification | null {
  const payee = (tx.payee || "").trim();
  const note = (tx.note || "").trim();
  const fullText = [payee, note, ...tx.tags].filter(Boolean).join(" ").trim();
  if (!fullText) return null;

  const parenSegs = extractCounterpartySegments(note);

  // 1. 话费（合并所有运营商为单一「话费」订阅）
  if (isTelcoRechargeText(fullText)) {
    return {
      groupKey: "telco:话费",
      name: "话费",
      kind: "utility",
      isCatalogGroup: true,
      observedKeywords: extractTelcoKeywordsFromTx(tx),
    };
  }

  // 2. 水电网/物业/房租/供暖等公用事业
  for (const rule of UTILITY_RULES) {
    if (rule.exclude && rule.exclude.test(fullText)) continue;
    if (rule.pattern.test(fullText)) {
      const observed: string[] = [...rule.baseKeywords];
      if (payee && payee.length >= 2 && payee.length <= 30) {
        observed.push(payee);
      }
      for (const seg of parenSegs) {
        if (seg.length >= 2 && seg.length <= 30) observed.push(seg);
      }
      return {
        groupKey: rule.groupKey,
        name: rule.name,
        kind: "utility",
        isCatalogGroup: true,
        observedKeywords: observed,
      };
    }
  }

  // 3. 常见会员/云服务/网盘/AI/电商会员品牌
  for (const brand of MEMBER_BRAND_RULES) {
    if (brand.pattern.test(fullText)) {
      const observed: string[] = [brand.defaultKeyword];
      if (payee && payee.length >= 2 && payee.length <= 30) {
        observed.push(payee);
      }
      for (const seg of parenSegs) {
        if (seg.length >= 2 && seg.length <= 30) observed.push(seg);
      }
      return {
        groupKey: brand.groupKey,
        name: brand.name,
        kind: "membership",
        isCatalogGroup: true,
        observedKeywords: observed,
      };
    }
  }

  // 4. 通用周期商户（归一化去可变片段后按商户键聚合）
  // 优先基于 note 主干或 payee，保留稳定前缀（如「某分摊」「上汽大众移动互联服务续费」）
  const normalizedNote = normalizeMerchantName(note);
  const normalizedPayee = normalizeMerchantName(payee);

  let merchant = "";
  if (normalizedNote && normalizedNote.length >= 2 && !GENERIC_NOISE_MERCHANTS.has(normalizedNote.toLowerCase())) {
    // 若 note 含有明确订阅/分摊/续费信号，或 payee 为空，则优先使用归一化后的 note
    if (!normalizedPayee || RECURRING_CUE_RE.test(normalizedNote)) {
      merchant = normalizedNote;
    } else {
      merchant = normalizedPayee;
    }
  } else if (normalizedPayee && normalizedPayee.length >= 2 && !GENERIC_NOISE_MERCHANTS.has(normalizedPayee.toLowerCase())) {
    merchant = normalizedPayee;
  }

  if (!merchant || merchant.length < 2) return null;
  if (/^\d+$/.test(merchant)) return null;
  if (GENERIC_NOISE_MERCHANTS.has(merchant.toLowerCase())) return null;

  const displayName = merchant.slice(0, 40);
  const groupKey = `merchant:${merchant.toLowerCase().replace(/\s+/g, "")}`;
  const observed: string[] = [displayName];
  if (payee && payee.length >= 2 && payee.length <= 30 && !GENERIC_NOISE_MERCHANTS.has(payee.toLowerCase())) {
    observed.push(payee);
  }
  for (const seg of parenSegs) {
    if (seg.length >= 2 && seg.length <= 30 && !GENERIC_NOISE_MERCHANTS.has(seg.toLowerCase())) {
      observed.push(seg);
    }
  }

  return {
    groupKey,
    name: displayName,
    kind: "membership",
    isCatalogGroup: false,
    observedKeywords: observed,
  };
}

// ---------------------------------------------------------------------------
// 周期推断（基于相邻扣费间隔中位数）与置信度评分
// ---------------------------------------------------------------------------

function medianNumber(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export interface InferredCycleResult {
  cycle: SubscriptionCycle;
  cycleDays: number | null;
  cycleUncertain: boolean;
  medianIntervalDays: number | null;
  cycleConfidence: number;
}

export function inferCycleFromDates(
  sortedUniqueDatesAsc: string[],
  amountsCents: number[],
  options: { isCatalogGroup: boolean; hasRecurringCue: boolean; totalTxCount: number },
): InferredCycleResult {
  const gaps: number[] = [];
  for (let i = 1; i < sortedUniqueDatesAsc.length; i += 1) {
    const gap = daysBetween(sortedUniqueDatesAsc[i - 1], sortedUniqueDatesAsc[i]);
    if (gap > 0) gaps.push(gap);
  }

  const medianGap = medianNumber(gaps);
  const medianIntervalDays = medianGap !== null ? Math.round(medianGap) : null;

  let cycle: SubscriptionCycle = "monthly";
  let cycleUncertain = true;
  let targetDays = 30;
  let toleranceDays = 6;

  if (medianGap !== null) {
    if (medianGap >= 5 && medianGap <= 9) {
      cycle = "weekly";
      cycleUncertain = false;
      targetDays = 7;
      toleranceDays = 2;
    } else if (medianGap >= 25 && medianGap <= 35) {
      cycle = "monthly";
      cycleUncertain = false;
      targetDays = 30;
      toleranceDays = 6;
    } else if (medianGap >= 80 && medianGap <= 100) {
      cycle = "quarterly";
      cycleUncertain = false;
      targetDays = 91;
      toleranceDays = 14;
    } else if (medianGap >= 350 && medianGap <= 380) {
      cycle = "yearly";
      cycleUncertain = false;
      targetDays = 365;
      toleranceDays = 20;
    }
  }

  // 置信度评分（0–100）：综合品类先验、间隔一致性、笔数、金额稳定性
  let score = 0;

  if (!cycleUncertain) {
    score += 42;
    if (gaps.length > 0) {
      const withinTolerance = gaps.filter((g) => Math.abs(g - targetDays) <= toleranceDays).length;
      score += Math.round((withinTolerance / gaps.length) * 26);
    }
  } else {
    // 周期不确定时，基准分偏低，以便用户一眼辨别并手工确认
    score += 18;
  }

  // 出现次数加分（最多 16 分）
  const countBoost = Math.min(16, Math.round(Math.log2(Math.max(2, options.totalTxCount)) * 4.5));
  score += countBoost;

  // 金额稳定性加分（最多 10 分）
  const medAmt = medianNumber(amountsCents);
  if (medAmt && medAmt > 0 && amountsCents.length >= 2) {
    const stableRatio =
      amountsCents.filter((a) => Math.abs(a - medAmt) / medAmt <= 0.15).length / amountsCents.length;
    score += Math.round(stableRatio * 10);
  }

  // 品类/订阅词先验加分（最多 12 分）
  if (options.isCatalogGroup) score += 12;
  else if (options.hasRecurringCue) score += 8;

  const cycleConfidence = Math.max(10, Math.min(100, score));

  return {
    cycle,
    cycleDays: null,
    cycleUncertain,
    medianIntervalDays,
    cycleConfidence,
  };
}

// ---------------------------------------------------------------------------
// 关键词精选与已有订阅去重/补词分析
// ---------------------------------------------------------------------------

function selectBestMatchKeywords(
  txs: CandidateSourceTransaction[],
  observedCounts: Map<string, { display: string; count: number }>,
): string[] {
  // 过滤掉会造成泛匹配误伤的过短/噪声词
  const sorted = [...observedCounts.values()]
    .filter((entry) => {
      const lower = entry.display.trim().toLowerCase();
      if (lower.length < 2) return false;
      if (lower === "移动" || lower === "充值" || GENERIC_NOISE_MERCHANTS.has(lower)) return false;
      return true;
    })
    .sort((a, b) => b.count - a.count || a.display.length - b.display.length);

  // 贪心挑选能最大化 strong 匹配覆盖率的关键词，最多保留 8 个
  const chosen: string[] = [];
  const covered = new Set<string>();

  for (const entry of sorted) {
    if (chosen.length >= 8) break;
    const lower = entry.display.toLowerCase();
    // 若已有更短的关键词是其子串且覆盖完全一致，避免冗余
    if (chosen.some((kw) => kw.toLowerCase() === lower)) continue;

    let newlyCovered = 0;
    for (const tx of txs) {
      if (covered.has(tx.id)) continue;
      const hit = matchSubscriptionTransaction(tx.note, [entry.display], tx.tags, tx.payee);
      if (hit?.strength === "strong") {
        newlyCovered += 1;
      }
    }

    if (newlyCovered > 0 || chosen.length === 0) {
      chosen.push(entry.display);
      for (const tx of txs) {
        const hit = matchSubscriptionTransaction(tx.note, [entry.display], tx.tags, tx.payee);
        if (hit?.strength === "strong") {
          covered.add(tx.id);
        }
      }
    }
  }

  return chosen;
}

function mostFrequentValue<T extends string>(values: Array<T | null | undefined>): T | null {
  const counts = new Map<T, number>();
  for (const v of values) {
    if (!v) continue;
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  let best: T | null = null;
  let bestCount = 0;
  for (const [val, cnt] of counts.entries()) {
    if (cnt > bestCount) {
      best = val;
      bestCount = cnt;
    }
  }
  return best;
}

function findMatchingExistingSubscription(
  groupName: string,
  candidateKeywords: string[],
  groupTxs: CandidateSourceTransaction[],
  existingSubs: ExistingSubscriptionLite[],
): ExistingSubscriptionLite | null {
  const candKwLower = new Set(candidateKeywords.map((k) => k.toLowerCase()));
  const groupNameLower = groupName.trim().toLowerCase();

  let bestSub: ExistingSubscriptionLite | null = null;
  let bestScore = 0;

  for (const sub of existingSubs) {
    const subKwList = sub.keywords.length > 0 ? sub.keywords : parseMatchKeywords(sub.matchKeywords);
    const subKwLower = subKwList.map((k) => k.toLowerCase());

    let score = 0;

    // 1. 匹配词交集
    const intersect = subKwLower.filter((k) => candKwLower.has(k)).length;
    if (intersect > 0) score += 50 + intersect * 10;

    // 2. 名称精确/核心包含匹配
    const subNameLower = sub.name.trim().toLowerCase();
    if (subNameLower === groupNameLower) {
      score += 45;
    } else if (
      subNameLower.length >= 2 &&
      groupNameLower.length >= 2 &&
      (subNameLower.includes(groupNameLower) || groupNameLower.includes(subNameLower))
    ) {
      score += 25;
    }

    // 3. 已有订阅的关键词已能强匹配本组流水
    if (subKwList.length > 0) {
      let strongHitCount = 0;
      for (const tx of groupTxs) {
        const hit = matchSubscriptionTransaction(tx.note, subKwList, tx.tags, tx.payee);
        if (hit?.strength === "strong") strongHitCount += 1;
      }
      const ratio = strongHitCount / Math.max(1, groupTxs.length);
      if (ratio >= 0.25) {
        score += 40 + Math.round(ratio * 20);
      }
    }

    if (score >= 40 && score > bestScore) {
      bestScore = score;
      bestSub = sub;
    }
  }

  return bestSub;
}

// ---------------------------------------------------------------------------
// 主入口：从历史支出流水发现订阅候选 + 已有订阅补词建议
// ---------------------------------------------------------------------------

export function discoverSubscriptionCandidates(
  expenses: CandidateSourceTransaction[],
  existingSubscriptions: ExistingSubscriptionLite[],
  options: { today: string; minCount?: number; includeStopped?: boolean },
): DiscoverCandidatesResult {
  const minCount = Math.max(2, options.minCount ?? 2);
  const includeStopped = options.includeStopped !== false;
  const today = options.today;

  interface Bucket {
    groupKey: string;
    name: string;
    kind: SubscriptionKind;
    isCatalogGroup: boolean;
    hasRecurringCue: boolean;
    txs: CandidateSourceTransaction[];
    observedKeywords: Map<string, { display: string; count: number }>;
  }

  const buckets = new Map<string, Bucket>();

  for (const tx of expenses) {
    if (tx.amountCents <= 0) continue;
    const classified = classifyTransactionGroup(tx);
    if (!classified) continue;

    let bucket = buckets.get(classified.groupKey);
    if (!bucket) {
      bucket = {
        groupKey: classified.groupKey,
        name: classified.name,
        kind: classified.kind,
        isCatalogGroup: classified.isCatalogGroup,
        hasRecurringCue: false,
        txs: [],
        observedKeywords: new Map(),
      };
      buckets.set(classified.groupKey, bucket);
    }

    bucket.txs.push(tx);
    if (RECURRING_CUE_RE.test(`${tx.payee} ${tx.note}`)) {
      bucket.hasRecurringCue = true;
    }

    for (const kw of classified.observedKeywords) {
      const clean = kw.trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      const prev = bucket.observedKeywords.get(lower);
      if (prev) prev.count += 1;
      else bucket.observedKeywords.set(lower, { display: clean, count: 1 });
    }
  }

  const candidates: SubscriptionCandidate[] = [];
  const keywordSuggestions: SubscriptionKeywordSuggestion[] = [];

  for (const bucket of buckets.values()) {
    if (bucket.txs.length < minCount) continue;

    // 按日期升序排序
    const sortedAsc = [...bucket.txs].sort((a, b) => a.occurredOn.localeCompare(b.occurredOn) || a.id.localeCompare(b.id));
    const uniqueDatesAsc = Array.from(new Set(sortedAsc.map((t) => t.occurredOn)));
    const firstOn = sortedAsc[0].occurredOn;
    const lastOn = sortedAsc[sortedAsc.length - 1].occurredOn;
    const daysSinceLast = Math.max(0, daysBetween(lastOn, today));
    const possiblyStopped = daysSinceLast > STOPPED_THRESHOLD_DAYS;

    const allAmounts = sortedAsc.map((t) => t.amountCents);
    const inferred = inferCycleFromDates(uniqueDatesAsc, allAmounts, {
      isCatalogGroup: bucket.isCatalogGroup,
      hasRecurringCue: bucket.hasRecurringCue,
      totalTxCount: sortedAsc.length,
    });

    // 非目录通用商户需要额外周期性或金额稳定性门控，避免普通高频餐饮/商超刷屏
    if (!bucket.isCatalogGroup) {
      const distinctMonths = new Set(sortedAsc.map((t) => t.occurredOn.slice(0, 7))).size;
      const medAmt = medianNumber(allAmounts) ?? 0;
      const stableAmountRatio =
        medAmt > 0
          ? allAmounts.filter((a) => Math.abs(a - medAmt) / medAmt <= 0.15).length / allAmounts.length
          : 0;
      const passesGenericGate =
        bucket.hasRecurringCue ||
        (!inferred.cycleUncertain && distinctMonths >= 2) ||
        (distinctMonths >= 2 && stableAmountRatio >= 0.7);
      if (!passesGenericGate) continue;
    }

    const matchKeywords = selectBestMatchKeywords(sortedAsc, bucket.observedKeywords);
    const recentTxsDesc = [...sortedAsc].reverse();
    const recentAmounts = recentTxsDesc.slice(0, 6).map((t) => t.amountCents);
    const amountCents = Math.max(1, Math.round(medianNumber(recentAmounts) ?? recentTxsDesc[0].amountCents));
    const totalCents = sortedAsc.reduce((sum, t) => sum + t.amountCents, 0);

    // 检查是否已被已有订阅覆盖；若已覆盖，则检测是否漏匹配流水可补齐关键词（Issue #957 附加价值）
    const existingMatch = findMatchingExistingSubscription(
      bucket.name,
      matchKeywords,
      sortedAsc,
      existingSubscriptions,
    );

    if (existingMatch) {
      const existingKws = existingMatch.keywords.length > 0
        ? existingMatch.keywords
        : parseMatchKeywords(existingMatch.matchKeywords);
      const existingLower = new Set(existingKws.map((k) => k.toLowerCase()));

      const uncovered: CandidateSourceTransaction[] = [];
      let currentMatchedCount = 0;
      for (const tx of sortedAsc) {
        const hit = matchSubscriptionTransaction(tx.note, existingKws, tx.tags, tx.payee);
        if (hit?.strength === "strong") {
          currentMatchedCount += 1;
        } else {
          uncovered.push(tx);
        }
      }

      if (uncovered.length > 0) {
        const newKeywords: string[] = [];
        const newlyRecovered = new Map<string, CandidateSourceTransaction>();

        for (const kw of matchKeywords) {
          if (existingLower.has(kw.toLowerCase())) continue;
          let recoversAny = false;
          for (const tx of uncovered) {
            if (newlyRecovered.has(tx.id)) continue;
            const hit = matchSubscriptionTransaction(tx.note, [kw], tx.tags, tx.payee);
            if (hit?.strength === "strong") {
              recoversAny = true;
              newlyRecovered.set(tx.id, tx);
            }
          }
          if (recoversAny) {
            newKeywords.push(kw);
          }
        }

        if (newKeywords.length > 0 && newlyRecovered.size > 0) {
          const recoveredList = [...newlyRecovered.values()].sort((a, b) =>
            b.occurredOn.localeCompare(a.occurredOn),
          );
          const mergedList = [...existingKws, ...newKeywords];
          keywordSuggestions.push({
            subscriptionId: existingMatch.id,
            subscriptionName: existingMatch.name,
            groupKey: bucket.groupKey,
            existingKeywords: existingKws,
            suggestedKeywords: newKeywords,
            mergedMatchKeywords: mergedList.join(", "),
            currentMatchedCount,
            additionalCount: recoveredList.length,
            additionalAmountCents: recoveredList.reduce((s, t) => s + t.amountCents, 0),
            samples: recoveredList.slice(0, 5).map((tx) => ({
              transactionId: tx.id,
              occurredOn: tx.occurredOn,
              amountCents: tx.amountCents,
              payee: tx.payee,
              note: tx.note,
              accountId: tx.accountId,
              accountName: tx.accountName,
            })),
          });
        }
      }

      // 已有订阅不再作为新建候选重复出现
      continue;
    }

    if (!includeStopped && possiblyStopped) continue;

    const nextDueOn = !inferred.cycleUncertain
      ? advanceSubscriptionDate(lastOn, inferred.cycle, inferred.cycleDays)
      : null;

    candidates.push({
      groupKey: bucket.groupKey,
      name: bucket.name,
      kind: bucket.kind,
      cycle: inferred.cycle,
      cycleDays: inferred.cycleDays,
      cycleUncertain: inferred.cycleUncertain,
      medianIntervalDays: inferred.medianIntervalDays,
      cycleConfidence: inferred.cycleConfidence,
      amountCents,
      matchKeywords,
      count: sortedAsc.length,
      totalCents,
      firstOn,
      lastOn,
      nextDueOn,
      possiblyStopped,
      daysSinceLast,
      suggestedAccountId: mostFrequentValue(recentTxsDesc.slice(0, 6).map((t) => t.accountId)),
      suggestedCategoryId: mostFrequentValue(recentTxsDesc.slice(0, 6).map((t) => t.categoryId)),
      samples: recentTxsDesc.slice(0, 5).map((tx) => ({
        transactionId: tx.id,
        occurredOn: tx.occurredOn,
        amountCents: tx.amountCents,
        payee: tx.payee,
        note: tx.note,
        accountId: tx.accountId,
        accountName: tx.accountName,
      })),
    });
  }

  // 排序：活跃候选优先于可能已停用，再按置信度降序、笔数降序
  candidates.sort((a, b) => {
    if (a.possiblyStopped !== b.possiblyStopped) return a.possiblyStopped ? 1 : -1;
    if (b.cycleConfidence !== a.cycleConfidence) return b.cycleConfidence - a.cycleConfidence;
    return b.count - a.count || b.totalCents - a.totalCents;
  });

  keywordSuggestions.sort((a, b) => b.additionalCount - a.additionalCount || b.additionalAmountCents - a.additionalAmountCents);

  return {
    analyzedTransactionCount: expenses.length,
    candidates,
    keywordSuggestions,
  };
}
