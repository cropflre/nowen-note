/** Desktop credentials are never sent to a user-supplied URL or browser sync. */
export interface LocalGrant {
  credentialId: string;
  token: string;
  userId: string;
  port: number;
}

const ports = [57892, 57893, 57894, 57895];
const base = (port: number) => "http://127.0.0.1:" + port + "/api/local/clipper/";
const encode = (text: string) => new TextEncoder().encode(text);

async function verifyInstance(grant: LocalGrant, port: number, nonce: string, proof: string) {
  if (!/^[0-9a-f]{64}$/.test(proof)) return false;
  const digest = await crypto.subtle.digest("SHA-256", encode(grant.token));
  const key = await crypto.subtle.importKey("raw", digest, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const bytes = Uint8Array.from(proof.match(/../g)!, (part) => parseInt(part, 16));
  return crypto.subtle.verify("HMAC", key, bytes, encode(nonce + "@127.0.0.1:" + port));
}

function post(port: number, path: string, body: object, timeout: number) {
  return fetch(base(port) + path, {
    method: "POST",
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
}

async function discover(grant?: LocalGrant, manualPort?: number) {
  const candidates = manualPort ? [manualPort] : [...new Set([grant?.port, ...ports])];
  let revoked = false;
  for (const port of candidates) {
    if (!port || !Number.isInteger(port) || port < 1 || port > 65535) continue;
    const nonce = crypto.randomUUID();
    try {
      const response = await post(port, "discover", { nonce, credentialId: grant?.credentialId }, 1500);
      const data = await response.json();
      if (data.service !== "nowen-clipper-v1") continue;
      if (data.revoked) revoked = true;
      if (response.ok && (!grant || (await verifyInstance(grant, port, nonce, data.proof)))) return port;
    } catch {
      /* The preferred port may be occupied by a different application. */
    }
  }
  throw new Error(
    revoked
      ? "本机授权已失效，请在扩展设置中重新连接。"
      : "找不到已配对的桌面端。请打开新版 Nowen Note 并进入本地模式，或在扩展设置中指定本机地址。",
  );
}

export async function pairDesktop(code: string, address = ""): Promise<LocalGrant> {
  const match = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/?$/.exec(address.trim());
  if (address.trim() && (!match || !Number(match[1]) || Number(match[1]) > 65535)) {
    throw new Error("请粘贴桌面端显示的 http://127.0.0.1:端口 地址。");
  }
  const port = await discover(undefined, match ? Number(match[1]) : undefined);
  const res = await post(port, "connect", { code }, 65_000);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "配对失败，请重试");
  if (
    !/^nwclip_[\w-]{43}$/.test(data.token) ||
    !/^[a-f0-9]{16}$/.test(data.credentialId) ||
    typeof data.userId !== "string" ||
    !data.userId
  )
    throw new Error("本机返回了无效的配对信息");
  return { port, credentialId: data.credentialId, token: data.token, userId: data.userId };
}

export async function localRequest<T>(
  grant: LocalGrant,
  action: "ping" | "notebooks" | "clip",
  body?: object,
): Promise<T> {
  const port = await discover(grant);
  const response = await fetch(base(port) + action, {
    method: body ? "POST" : "GET",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    headers: { Authorization: "Bearer " + grant.token, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "本机剪藏失败，请重新连接桌面端");
  return data as T;
}
