import { z } from "zod";
export const workBuddyModelId = /^(?=.{1,128}$)[a-zA-Z0-9][a-zA-Z0-9._:/+-]*(?:\[1m\])?$/;
export const workBuddyModel = z.string().refine(id=>id===""||workBuddyModelId.test(id));
export const workBuddyModelList = z.array(z.object({id:z.string().regex(workBuddyModelId),name:z.string().min(1).max(120)})).max(256);
export const workBuddySubject = z.string().regex(/^[a-f0-9]{64}$/);
export function officialWorkBuddyLogin(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 8192) return false;
  try {
    const u = new URL(value);
    return !u.username && !u.password && !u.hash && u.pathname === "/login" &&
      ["https://www.workbuddy.cn", "https://www.codebuddy.ai", "https://www.codebuddy.cn", "https://copilot.tencent.com"].includes(u.origin);
  } catch { return false; }
}
export const workBuddyJob = z.object({
  messages: z.array(z.object({
    role: z.enum(["system","user","assistant","tool","developer"]),
    content: z.string().nullable().optional(), name: z.string().optional(), tool_call_id: z.string().optional(),
    tool_calls: z.array(z.unknown()).optional(),
  })).min(1).max(2048),
  json: z.boolean().default(false),
  model: workBuddyModel.default(""),
}).strict();
