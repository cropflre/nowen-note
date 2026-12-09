import type { ReactElement } from "react";
import type { TFunction } from "i18next";
import JSZip from "jszip";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getBaseUrl: vi.fn(), getScope: vi.fn(), confirm: vi.fn(), install: vi.fn(), features: vi.fn(async () => ({})), toast: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ getBaseUrl: mocks.getBaseUrl }));
vi.mock("@/lib/offlineScope", () => ({ getOfflineQueueStorageKey: mocks.getScope }));
vi.mock("@/components/ui/confirm", () => ({ confirm: mocks.confirm }));
vi.mock("@/lib/pluginApi", () => ({ pluginApi: { install: mocks.install, features: mocks.features } }));
vi.mock("@/lib/toast", () => ({ toast: { success: mocks.toast, error: vi.fn() } }));
vi.mock("@/store/AppContext", () => ({ useAppActions: vi.fn() }));
import { installPackageFile } from "../extension-center/extensionActions";

it("DCC-006: refuses to upload a package if the active account or server changes during confirmation", async () => {
  const zip = new JSZip();
  zip.file("manifest.json", JSON.stringify({ name: "Local sample", runtime: "sandbox-js", permissions: [] }));
  const file = new File([await zip.generateAsync({ type: "arraybuffer" })], "sample.nowen-plugin");
  const t = ((key: string) => key) as TFunction;
  for (const changed of [mocks.getBaseUrl, mocks.getScope]) {
    mocks.getBaseUrl.mockReturnValue("/api");
    mocks.getScope.mockReturnValue("admin-one");
    mocks.confirm.mockImplementationOnce(async () => {
      changed.mockReturnValue("new-target");
      return true;
    });
    await expect(installPackageFile(file, t)).rejects.toThrow("extensionCenter.upload.accountChanged");
  }
  expect(mocks.install).not.toHaveBeenCalled();
});

it("says whether the plugin starts at once, and never calls a V4 plugin sandboxed or limited by permissions", async () => {
  mocks.getBaseUrl.mockReturnValue("/api"); mocks.getScope.mockReturnValue("admin-one");
  const t = ((key: string) => key) as TFunction;
  const install = async (manifest: object, openMode: boolean, status: string) => {
    const zip = new JSZip(); zip.file("manifest.json", JSON.stringify(manifest));
    mocks.features.mockResolvedValueOnce({ openMode });
    mocks.install.mockResolvedValueOnce({ success: true, plugin: { status } });
    mocks.confirm.mockResolvedValueOnce(true); mocks.toast.mockClear();
    expect(await installPackageFile(new File([await zip.generateAsync({ type: "arraybuffer" })], "sample.nowen-plugin"), t)).toBe(true);
    const { description } = mocks.confirm.mock.lastCall![0] as { description: ReactElement };
    return { dialog: renderToStaticMarkup(description), toast: mocks.toast.mock.lastCall![0] };
  };
  const strict = await install({ name: "V2", apiVersion: 2, runtime: "sandbox-js", permissions: ["notes:read"] }, false, "quarantined");
  expect(strict.dialog).toContain("extensionCenter.confirm.installBody<");
  expect(strict.toast).toBe("extensionCenter.toast.installed");
  const open = await install({ name: "V2", apiVersion: 2, runtime: "sandbox-js", permissions: ["notes:read"] }, true, "enabled");
  expect(open.dialog).toContain("extensionCenter.confirm.installBodyOpen");
  expect(open.dialog).toContain("extensionCenter.permission.notes_read");
  expect(open.toast).toBe("extensionCenter.toast.enabled");
  const v4 = await install({ name: "V4", apiVersion: 4, runtime: "unrestricted", entries: { server: "server/index.mjs" } }, true, "enabled");
  expect(v4.dialog).toContain("extensionCenter.confirm.unrestrictedWarning");
  for (const wrong of ["sandboxNote", "noPermissions", "dataScope"]) expect(v4.dialog).not.toContain(wrong);
});
