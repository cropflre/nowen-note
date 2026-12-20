import { pairDesktop } from "../lib/localChannel";
import {
  getConfig, getServerConfig, selectDesktop,
  normalizeBaseUrl,
  resetAccountState,
  setConfig,
  type NowenClipperConfig,
} from "../lib/storage";
import { login, NowenApiError, ping, verify2FA } from "../lib/api";
import type { AIEnhanceTasks } from "../lib/protocol";

let pending2FATicket = "";
let pending2FAServerUrl = "";
let currentConfig: NowenClipperConfig;

async function init() {
  currentConfig = await getConfig();
  fillForm(await getServerConfig());
  byId("connect-local").addEventListener("click", () => void connectLocal());

  byId("toggle-password").addEventListener("click", () => {
    const element = input("password");
    element.type = element.type === "password" ? "text" : "password";
  });
  byId("login-btn").addEventListener("click", () => void onLogin());
  byId("twofa-btn").addEventListener("click", () => void on2FAVerify());
  byId("logout-btn").addEventListener("click", () => void onLogout());
  byId("relogin-btn").addEventListener("click", onRelogin);
  byId("save").addEventListener("click", () => void onSave());
  byId("reset-account-preferences").addEventListener("click", () => void onResetAccountPreferences());

  if (currentConfig.localGrant) {
    showLoggedIn("desktop", "正在检查本机授权…");
    try {
      await ping(currentConfig);
      showLoggedIn("desktop", "本机个人空间");
    } catch (error) {
      showLoggedIn("desktop", error instanceof Error ? error.message : "暂时无法连接");
      byId("connection-status").textContent = "未连接";
      byId("local-card").classList.remove("hidden");
    }
    return;
  }
  if (currentConfig.token) {
    try {
      const user = await ping(currentConfig);
      if (user.id && currentConfig.userId !== user.id) {
        currentConfig = await setConfig({ userId: user.id });
      }
      showLoggedIn(user.username, user.role);
    } catch (error) {
      if (error instanceof NowenApiError && (error.status === 401 || error.status === 403)) {
        showLoginForm();
      } else {
        showLoggedIn(currentConfig.username, "连接暂不可用，登录状态已保留");
      }
    }
  } else {
    showLoginForm();
  }
}

function fillForm(config: NowenClipperConfig) {
  input("serverUrl").value = config.serverUrl;
  input("username").value = config.username;
  input("defaultNotebook").value = config.defaultNotebook;
  input("defaultTags").value = config.defaultTags;
  select("imageMode").value = config.imageMode;
  select("outputFormat").value = config.outputFormat;
  checkbox("includeSource").checked = config.includeSource;

  checkbox("lazyLoadScroll").checked = config.lazyLoadScroll;
  input("maxImageCount").value = String(config.maxImageCount);
  input("maxSingleImageMb").value = bytesToMegabytes(config.maxSingleImageBytes);
  input("maxTotalImageMb").value = bytesToMegabytes(config.maxTotalImageBytes);
  input("imageTimeoutSeconds").value = String(Math.max(1, Math.round(config.imageTimeoutMs / 1000)));

  checkbox("aiEnhanceEnabled").checked = config.aiEnhanceEnabled;
  select("aiEnhanceMode").value = config.aiEnhanceMode;
  select("aiEnhanceLanguage").value = config.aiEnhanceLanguage;
  input("aiMaxInputChars").value = String(config.aiMaxInputChars);
  select("aiFailureStrategy").value = config.aiFailureStrategy;
  textarea("aiCustomInstruction").value = config.aiCustomInstruction;
  document.querySelectorAll<HTMLInputElement>('.ai-tasks-grid input[data-task]').forEach((element) => {
    const key = element.dataset.task as keyof AIEnhanceTasks;
    element.checked = !!config.aiEnhanceTasks[key];
  });
}

async function connectLocal() {
  const result = byId("local-result");
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
  const controls = document.querySelectorAll<HTMLButtonElement>("#login-btn,#twofa-btn,#logout-btn,#relogin-btn,#connect-local");
  controls.forEach(control => control.disabled = true);
  byId("pair-code").textContent = code;
  result.textContent = "请在 60 秒内切到桌面端，核对配对码后允许连接。";
  try {
    const grant = await pairDesktop(code, input("local-address").value);
    currentConfig = await selectDesktop(grant);
    pending2FATicket = "";
    byId("twofa-section").classList.add("hidden");
    input("password").value = "";
    result.textContent = "";
    showLoggedIn("desktop", "本机个人空间");
  } catch (error) {
    result.textContent = error instanceof Error ? error.message : "连接失败，请重试";
  } finally {
    controls.forEach(control => control.disabled = false);
    byId("pair-code").textContent = "";
  }
}

function showLoginForm() {
  byId("local-card").classList.remove("hidden");
  byId("server-card").classList.remove("hidden");
  byId("login-card").classList.remove("hidden");
  byId("status-card").classList.add("hidden");
}

function showLoggedIn(username: string, role: string) {
  const local = !!currentConfig.localGrant;
  byId("connection-status").textContent = local ? "本机剪藏" : "已登录";
  byId("local-card").classList.toggle("hidden", local);
  byId("server-card").classList.add("hidden");
  byId("local-hint").classList.toggle("hidden", !local);
  byId("logout-btn").textContent = local ? "断开本机" : "退出登录";
  byId("relogin-btn").textContent = local ? "登录远程服务器" : "重新登录";
  byId("login-card").classList.add("hidden");
  byId("status-card").classList.remove("hidden");
  byId("status-user").textContent = `${username}（${role}）`;
}

async function onLogin() {
  const result = byId("login-result");
  setInlineStatus(result, "登录中...");

  const serverUrl = normalizeBaseUrl(input("serverUrl").value);
  const username = input("username").value.trim();
  const password = input("password").value;

  if (!serverUrl) {
    setInlineStatus(result, "请先填写服务器地址", "err");
    return;
  }
  if (!username || !password) {
    setInlineStatus(result, "请填写用户名和密码", "err");
    return;
  }

  try {
    (byId("connect-local") as HTMLButtonElement).disabled = true;
    const response = await login(serverUrl, username, password);
    if (response.requires2FA && response.ticket) {
      pending2FATicket = response.ticket;
      pending2FAServerUrl = serverUrl;
      setInlineStatus(result, `密码验证通过，请输入两步验证码（${response.username || username}）`, "ok");
      byId("twofa-section").classList.remove("hidden");
      input("twofa-code").focus();
      return;
    }

    await handleLoginSuccess(serverUrl, username, response);
    setInlineStatus(result, "✅ 登录成功", "ok");
  } catch (error: any) {
    setInlineStatus(result, `❌ ${String(error?.message || error)}`, "err");
  } finally {
    (byId("connect-local") as HTMLButtonElement).disabled = false;
  }
}

async function on2FAVerify() {
  const result = byId("twofa-result");
  setInlineStatus(result, "验证中...");
  const code = input("twofa-code").value.trim();
  if (!code) {
    setInlineStatus(result, "请输入验证码", "err");
    return;
  }

  try {
    (byId("connect-local") as HTMLButtonElement).disabled = true;
    const response = await verify2FA(pending2FAServerUrl, pending2FATicket, code);
    const username = input("username").value.trim();
    await handleLoginSuccess(pending2FAServerUrl, username, response);
    setInlineStatus(result, "✅ 验证成功", "ok");
    byId("twofa-section").classList.add("hidden");
  } catch (error: any) {
    setInlineStatus(result, `❌ ${String(error?.message || error)}`, "err");
  } finally {
    (byId("connect-local") as HTMLButtonElement).disabled = false;
  }
}

async function handleLoginSuccess(
  serverUrl: string,
  username: string,
  response: { token: string; refreshToken?: string; user: { id: string; role: string; displayName?: string | null } },
) {
  await setConfig({
    serverUrl,
    username,
    userId: response.user.id,
    token: response.token,
    refreshToken: response.refreshToken || "",
    displayName: response.user.displayName || username,
  });
  currentConfig = await selectDesktop(null);
  showLoggedIn(username, response.user.role);
  input("password").value = "";
}

async function onLogout() {
  if (currentConfig.localGrant) {
    const remote = await getServerConfig();
    if (remote.token && !window.confirm("断开本机后，剪藏将切回 " + remote.username + "（" + remote.serverUrl + "）。继续吗？")) return;
    currentConfig = await selectDesktop(null);
    if (currentConfig.token) {
      showLoggedIn(currentConfig.username, "已恢复此前的服务器连接");
    } else showLoginForm();
    return;
  }
  currentConfig = await setConfig({ token: "", refreshToken: "", displayName: "", userId: "" });
  showLoginForm();
  setInlineStatus(byId("login-result"), "已退出登录", "ok");
  window.setTimeout(() => {
    byId("login-result").textContent = "";
  }, 2000);
}

function onRelogin() {
  showLoginForm();
  byId("login-result").textContent = "";
}

function readForm(): Partial<NowenClipperConfig> {
  const aiTasks: AIEnhanceTasks = {};
  document.querySelectorAll<HTMLInputElement>('.ai-tasks-grid input[data-task]').forEach((element) => {
    const key = element.dataset.task as keyof AIEnhanceTasks;
    aiTasks[key] = element.checked;
  });

  const maxInputChars = clampInt(input("aiMaxInputChars").value, 6000, 1000, 12000);
  const maxImageCount = clampInt(input("maxImageCount").value, 120, 1, 500);
  const maxSingleImageMb = clampInt(input("maxSingleImageMb").value, 8, 1, 50);
  const maxTotalImageMb = clampInt(input("maxTotalImageMb").value, 60, maxSingleImageMb, 250);
  const imageTimeoutSeconds = clampInt(input("imageTimeoutSeconds").value, 10, 1, 30);

  return {

    defaultNotebook: input("defaultNotebook").value.trim(),
    defaultTags: input("defaultTags").value.trim(),
    imageMode: select("imageMode").value as NowenClipperConfig["imageMode"],
    outputFormat: select("outputFormat").value as NowenClipperConfig["outputFormat"],
    includeSource: checkbox("includeSource").checked,
    lazyLoadScroll: checkbox("lazyLoadScroll").checked,
    maxImageCount,
    maxSingleImageBytes: maxSingleImageMb * 1024 * 1024,
    maxTotalImageBytes: maxTotalImageMb * 1024 * 1024,
    imageTimeoutMs: imageTimeoutSeconds * 1000,

    aiEnhanceEnabled: checkbox("aiEnhanceEnabled").checked,
    aiEnhanceTasks: aiTasks,
    aiEnhanceMode: select("aiEnhanceMode").value as NowenClipperConfig["aiEnhanceMode"],
    aiEnhanceLanguage: select("aiEnhanceLanguage").value as NowenClipperConfig["aiEnhanceLanguage"],
    aiMaxInputChars: maxInputChars,
    aiFailureStrategy: select("aiFailureStrategy").value as NowenClipperConfig["aiFailureStrategy"],
    aiCustomInstruction: textarea("aiCustomInstruction").value.trim(),
  };
}

async function onSave() {
  const result = byId("save-result");
  setInlineStatus(result, "保存中...");
  try {
    currentConfig = await setConfig(readForm());
    fillForm(await getServerConfig());
    setInlineStatus(result, "已保存", "ok");
    window.setTimeout(() => {
      result.textContent = "";
    }, 2000);
  } catch (error: any) {
    setInlineStatus(result, `保存失败：${String(error?.message || error)}`, "err");
  }
}

async function onResetAccountPreferences() {
  const result = byId("reset-result");
  if (!currentConfig.serverUrl || (!currentConfig.userId && !currentConfig.username)) {
    setInlineStatus(result, "请先登录账号", "err");
    return;
  }
  try {
    await resetAccountState(currentConfig);
    setInlineStatus(result, "已恢复当前账号默认选择", "ok");
  } catch (error: any) {
    setInlineStatus(result, `恢复失败：${String(error?.message || error)}`, "err");
  }
}

function setInlineStatus(element: HTMLElement, message: string, tone?: "ok" | "err") {
  element.className = element.id.includes("result") && element.id !== "login-result" && element.id !== "twofa-result"
    ? "save-result"
    : "test-result";
  if (tone) element.classList.add(tone);
  element.textContent = message;
}

function bytesToMegabytes(bytes: number): string {
  return String(Math.max(1, Math.round(bytes / 1024 / 1024)));
}

function clampInt(raw: string, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw, 10);
  const value = Number.isFinite(parsed) ? parsed : fallback;
  return Math.min(max, Math.max(min, value));
}

function byId(id: string): HTMLElement {
  return document.getElementById(id)!;
}
function input(id: string): HTMLInputElement {
  return byId(id) as HTMLInputElement;
}
function textarea(id: string): HTMLTextAreaElement {
  return byId(id) as HTMLTextAreaElement;
}
function select(id: string): HTMLSelectElement {
  return byId(id) as HTMLSelectElement;
}
function checkbox(id: string): HTMLInputElement {
  return byId(id) as HTMLInputElement;
}

void init();
