import { describe, expect, it } from "vitest";
import {
  buildAppPathUrl,
  resolveCurrentAppPathname,
} from "../appPathNavigation";

describe("app path navigation", () => {
  it("keeps V3 app routes out of the server prefix and preserves reverse proxy deployment paths", () => {
    expect(resolveCurrentAppPathname("https://note.example.com/apps", false)).toBe("/apps");
    expect(resolveCurrentAppPathname("https://note.example.com/nowen/apps/nowenlab.hello-app/home", false)).toBe("/apps/nowenlab.hello-app/home");
    expect(buildAppPathUrl("/apps/nowenlab.hello-app/home", "https://note.example.com/nowen/apps", false)).toBe("/nowen/apps/nowenlab.hello-app/home");
    expect(buildAppPathUrl("/", "https://note.example.com/nowen/apps/nowenlab.hello-app/home", false)).toBe("/nowen/");
    // A deployment mounted at /apps/ must keep its API prefix. The app directory uses /apps.
    expect(resolveCurrentAppPathname("https://note.example.com/apps/", false)).toBe("/");
  });
  it.each([
    ["/notes/note-two", "https://note.example.com/nowen/notes/note-one", "/nowen/notes/note-two"],
    ["/sheets/sheet-one", "https://note.example.com/nowen/notes/note-one", "/nowen/sheets/sheet-one"],
    ["/", "https://note.example.com/nowen/notes/note-one", "/nowen/"],
    ["/notes/note-two", "https://note.example.com/notes/note-one", "/notes/note-two"],
  ])("应用导航 %s 保留部署前缀", (appPath, currentHref, expected) => {
    expect(buildAppPathUrl(appPath, currentHref, false)).toBe(expected);
  });

  it.each([
    ["https://note.example.com/nowen/notes/note-one", "/notes/note-one"],
    ["https://note.example.com/nowen/mindmaps/map-one", "/mindmaps/map-one"],
    ["https://note.example.com/nowen/sheets/sheet-one", "/sheets/sheet-one"],
    ["https://note.example.com/nowen/trash", "/trash"],
    ["https://note.example.com/nowen/favorites", "/favorites"],
    ["https://note.example.com/nowen/finance", "/finance"],
    ["https://note.example.com/nowen/diary", "/diary"],
    ["https://note.example.com/nowen/tasks", "/tasks"],
    ["https://note.example.com/nowen/files", "/files"],
    ["https://note.example.com/nowen/shares", "/shares"],
    ["https://note.example.com/nowen/ai-chat", "/ai-chat"],
  ])("子路径 URL %s 解析为应用路由", (href, expected) => {
    expect(resolveCurrentAppPathname(href, false)).toBe(expected);
  });

  it.each([
    ["/diary", "https://note.example.com/nowen/tasks", "/nowen/diary"],
    ["/tasks", "https://note.example.com/nowen/files", "/nowen/tasks"],
    ["/files", "https://note.example.com/nowen/shares", "/nowen/files"],
    ["/shares", "https://note.example.com/nowen/ai-chat", "/nowen/shares"],
    ["/ai-chat", "https://note.example.com/nowen/", "/nowen/ai-chat"],
  ])("模块路由导航 %s 保留反代部署前缀", (appPath, currentHref, expected) => {
    expect(buildAppPathUrl(appPath, currentHref, false)).toBe(expected);
  });

  it.each([
    ["/issues", "https://note.example.com/nowen/", "/nowen/issues"],
    ["/issues/issue-one", "https://note.example.com/nowen/issues", "/nowen/issues/issue-one"],
    ["/", "https://note.example.com/nowen/issues/issue-one", "/nowen/"],
    ["/issues", "https://note.example.com/mindmaps/demo", "/issues"],
    ["/issues", "https://note.example.com/nowen/mindmaps/demo", "/nowen/issues"],
  ])("议题导航 %s 保留部署前缀", (appPath, currentHref, expected) => {
    expect(buildAppPathUrl(appPath, currentHref, false)).toBe(expected);
  });

  it.each([
    ["https://note.example.com/nowen/issues", "/issues"],
    ["https://note.example.com/nowen/issues/issue-one/", "/issues/issue-one/"],
    ["https://note.example.com/issues/issue-one", "/issues/issue-one"],
  ])("议题 URL %s 解析为应用路由", (href, expected) => {
    expect(resolveCurrentAppPathname(href, false)).toBe(expected);
  });

  it.each([
    ["file:///C:/Nowen/frontend/index.html?serverUrl=https%3A%2F%2Fnote.example.com%2Fnowen", false],
    ["https://localhost/?serverUrl=https%3A%2F%2Fnote.example.com%2Fnowen", true],
  ])("原生议题导航保留服务器参数 %s", (href, native) => {
    const url = buildAppPathUrl("/issues/issue-one", String(href), Boolean(native));
    expect(new URL(url).searchParams.get("serverUrl")).toBe("https://note.example.com/nowen");
    expect(resolveCurrentAppPathname(url, Boolean(native))).toBe("/issues/issue-one");
  });

  it("keeps normal web navigation paths unchanged", () => {
    expect(buildAppPathUrl("/public", "https://note.example.com/", false)).toBe("/public");
    expect(resolveCurrentAppPathname("https://note.example.com/public/demo", false)).toBe("/public/demo");
  });

  it("stores desktop public routes on the existing file entry URL", () => {
    const nextUrl = buildAppPathUrl(
      "/public/demo-token",
      "file:///C:/Program%20Files/Nowen/frontend/index.html?serverUrl=http%3A%2F%2F127.0.0.1%3A3001",
      false,
    );
    const parsed = new URL(nextUrl);

    expect(parsed.pathname).toBe("/C:/Program%20Files/Nowen/frontend/index.html");
    expect(parsed.searchParams.get("serverUrl")).toBe("http://127.0.0.1:3001");
    expect(parsed.searchParams.get("nowenAppPath")).toBe("/public/demo-token");
    expect(resolveCurrentAppPathname(nextUrl, false)).toBe("/public/demo-token");
  });

  it("stores Capacitor public routes on the existing app entry URL", () => {
    const nextUrl = buildAppPathUrl(
      "/public/demo-token",
      "https://localhost/?serverUrl=http%3A%2F%2Fnote.example.com",
      true,
    );
    const parsed = new URL(nextUrl);

    expect(parsed.origin).toBe("https://localhost");
    expect(parsed.pathname).toBe("/");
    expect(parsed.searchParams.get("serverUrl")).toBe("http://note.example.com");
    expect(parsed.searchParams.get("nowenAppPath")).toBe("/public/demo-token");
    expect(resolveCurrentAppPathname(nextUrl, true)).toBe("/public/demo-token");
  });

  it("returns to the workspace without dropping the desktop server address", () => {
    const nextUrl = buildAppPathUrl(
      "/",
      "file:///opt/nowen/frontend/index.html?serverUrl=https%3A%2F%2Fnote.example.com&nowenAppPath=%2Fpublic",
      false,
    );
    const parsed = new URL(nextUrl);

    expect(parsed.pathname).toBe("/opt/nowen/frontend/index.html");
    expect(parsed.searchParams.get("serverUrl")).toBe("https://note.example.com");
    expect(parsed.searchParams.has("nowenAppPath")).toBe(false);
    expect(resolveCurrentAppPathname(nextUrl, false)).toBe("/");
  });
});
