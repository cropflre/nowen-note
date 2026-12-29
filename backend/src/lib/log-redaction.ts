/**
 * 统一日志脱敏工具。
 *
 * 严格遵循安全约束：正文、密钥、凭据、Token、Cookie 和受保护内容不得写入日志。
 * 所有持久化到 error_logs / audit_logs 的文本与结构化详情在入库前都必须经过本模块处理。
 */

const SENSITIVE_KEY_PATTERN =
  /^(?:password|passwd|pwd|currentpassword|newpassword|secret|jwt|token|accesstoken|refreshtoken|apitoken|apikey|api_key|authorization|cookie|set-cookie|privatekey|private_key|passphrase|recoverycode|recovery_code|totp|twofactorsecret|two_factor_secret|content|contenthtml|contenttext|markdown|encryptedpayload|encryptedcontent|ciphertext|iv|salt|body|rawbody|sessionsecret|masterkey)$/i;

const SENSITIVE_KEY_SUBSTRING_PATTERN =
  /(?:password|passwd|secret|token|apikey|api_key|private_key|passphrase|authorization|cookie|ciphertext|encrypted)/i;
const NON_SECRET_IDENTIFIER_KEY_PATTERN = /^(?:tokenId|token_id|tokenVersion|token_version)$/i;

const PEM_BLOCK_PATTERN = /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const API_TOKEN_PATTERN = /\b(nkn|nko|nkr|nkc)_[A-Za-z0-9_-]{12,}/g;
const BEARER_PATTERN = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}\b/gi;
const KV_SECRET_PATTERN =
  /(?<!unexpected\s)\b(authorization|cookie|set-cookie|jwt|api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|token|secret|password|passwd|passphrase|private[-_ ]?key|client[-_ ]?secret)\s*([:=])\s*(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)/gi;
const QUERY_SECRET_PATTERN =
  /([?&](?:sig|signature|token|access_token|refresh_token|key|api_key|apikey|secret|password|ticket|code|auth)=)[^&#\s]+/gi;
const URL_CREDENTIALS_PATTERN = /(https?:\/\/)([^:/\s@]+):([^@/\s]+)@/gi;
// Collapse host home directories (e.g. /Users/alice/... or /home/alice/... or C:\Users\alice\...)
const HOST_HOME_UNIX_PATTERN = /\/(?:Users|home)\/[^/\s'"]+\//g;
const HOST_HOME_WIN_PATTERN = /[A-Za-z]:\\Users\\[^\\\s'"]+\\/g;

export function redactLogText(input: unknown, maxLength = 2000): string {
  let text: string;
  if (input === null || input === undefined) {
    return "";
  }
  if (typeof input === "string") {
    text = input;
  } else if (input instanceof Error) {
    text = `${input.name}: ${input.message}`;
  } else {
    try {
      text = JSON.stringify(input);
    } catch {
      text = String(input);
    }
  }

  const sanitized = text
    .replace(PEM_BLOCK_PATTERN, "[REDACTED_KEY]")
    .replace(JWT_PATTERN, "[REDACTED_JWT]")
    .replace(API_TOKEN_PATTERN, "$1_[REDACTED]")
    .replace(BEARER_PATTERN, "$1 [REDACTED]")
    .replace(URL_CREDENTIALS_PATTERN, "$1[REDACTED]:[REDACTED]@")
    .replace(QUERY_SECRET_PATTERN, "$1[REDACTED]")
    .replace(KV_SECRET_PATTERN, "$1$2[REDACTED]")
    .replace(HOST_HOME_UNIX_PATTERN, "/~/")
    .replace(HOST_HOME_WIN_PATTERN, "~\\")
    // Strip control characters except newline/tab
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");

  if (sanitized.length <= maxLength) {
    return sanitized;
  }
  return `${sanitized.slice(0, Math.max(0, maxLength - 3))}...`;
}

function sanitizeValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactLogText(value, 600);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Error) {
    const errWithMeta = value as Error & { code?: unknown; errno?: unknown; cause?: unknown };
    const code =
      typeof errWithMeta.code === "string" || typeof errWithMeta.code === "number"
        ? redactLogText(String(errWithMeta.code), 80)
        : undefined;
    const stack = value.stack ? redactLogStack(value.stack, 6, 900) : undefined;
    const cause =
      errWithMeta.cause !== undefined && depth < 3
        ? sanitizeValue(errWithMeta.cause, depth + 1, seen)
        : undefined;
    return {
      name: value.name,
      message: redactLogText(value.message, 400),
      ...(code ? { code } : {}),
      ...(stack ? { stack } : {}),
      ...(cause !== undefined ? { cause } : {}),
    };
  }
  if (depth >= 4) return "[TRUNCATED]";
  if (typeof value === "object") {
    if (seen.has(value)) return "[CIRCULAR]";
    seen.add(value);

    if (Array.isArray(value)) {
      return value.slice(0, 30).map((item) => sanitizeValue(item, depth + 1, seen));
    }

    const output: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 40);
    for (const [key, entryValue] of entries) {
      if (
        !NON_SECRET_IDENTIFIER_KEY_PATTERN.test(key)
        && (SENSITIVE_KEY_PATTERN.test(key) || SENSITIVE_KEY_SUBSTRING_PATTERN.test(key))
      ) {
        output[key] = "[REDACTED]";
      } else {
        output[key] = sanitizeValue(entryValue, depth + 1, seen);
      }
    }
    return output;
  }
  return redactLogText(String(value), 200);
}

function finalizeJsonDetails(sanitized: unknown, maxLength: number): string {
  const rawJson = JSON.stringify(sanitized);
  const cleaned = redactLogText(rawJson, rawJson.length);
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  const minimal = "{\"_truncated\":true}";
  if (maxLength < minimal.length) {
    return redactLogText(cleaned, maxLength);
  }
  let budget = Math.max(0, maxLength - 36);
  while (budget > 0) {
    const preview = `${cleaned.slice(0, budget)}...`;
    const wrapped = JSON.stringify({ _truncated: true, preview });
    if (wrapped.length <= maxLength) {
      return wrapped;
    }
    const overflow = wrapped.length - maxLength;
    budget -= Math.max(1, overflow);
  }
  return minimal;
}

export function redactLogDetails(input: unknown, maxLength = 4000): string {
  if (input === null || input === undefined || input === "") return "";
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return "";
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      try {
        const parsed = JSON.parse(trimmed);
        return finalizeJsonDetails(sanitizeValue(parsed, 0, new WeakSet()), maxLength);
      } catch {
        return redactLogText(trimmed, maxLength);
      }
    }
    return redactLogText(trimmed, maxLength);
  }
  try {
    const sanitized = sanitizeValue(input, 0, new WeakSet());
    return finalizeJsonDetails(sanitized, maxLength);
  } catch {
    return redactLogText(String(input), maxLength);
  }
}

export function redactLogStack(stack: string | undefined, maxLines = 8, maxLength = 1600): string {
  if (!stack) return "";
  const lines = stack
    .split(/\r?\n/)
    .slice(0, maxLines)
    .map((line) => redactLogText(line, 240));
  return redactLogText(lines.join("\n"), maxLength);
}
