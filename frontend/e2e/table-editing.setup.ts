import { request } from "@playwright/test";

/** 登录接口有频率限制，所有用例共用一次登录。 */
export default async function setup() {
  const api = await request.newContext({ baseURL: process.env.TABLE_E2E_API });
  const login = await api.post("/api/auth/login", { data: { username: "v3_browser", password: "v3-browser-test-password" } });
  if (!login.ok()) throw new Error(`Login failed: ${login.status()} ${await login.text()}`);
  process.env.TABLE_E2E_TOKEN = (await login.json() as { token: string }).token;
  await api.dispose();
}
