import React from "react";
import type { TFunction } from "i18next";
import { AlertTriangle, ShieldCheck } from "lucide-react";
import { confirm } from "@/components/ui/confirm";
import { getBaseUrl } from "@/lib/api";
import { pluginApi, type InstalledPlugin } from "@/lib/pluginApi";
import { sortPermissionsByRisk, type ExtensionListing } from "@/lib/extensionCatalog";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { toast } from "@/lib/toast";
import { Changelog, describeExtensionError, PermissionList } from "./extensionCenterUi";

type RuntimeInfo = { runtime?: string | null; apiVersion?: number };

function RuntimeNotice({ info, t }: { info: RuntimeInfo; t: TFunction }) {
  const node = info.runtime === "node-action" || info.apiVersion === 4;
  const text = info.apiVersion === 4 ? t("extensionCenter.confirm.unrestrictedWarning")
    : info.apiVersion === 3 ? t("extensionCenter.confirm.appNote")
    : info.runtime === "declarative" ? t("extensionCenter.confirm.declarativeNote")
      : node ? t("extensionCenter.confirm.nodeWarning")
        : t("extensionCenter.confirm.sandboxNote");
  return <p className={node
    ? "flex gap-2 rounded-lg bg-amber-500/10 p-2.5 text-amber-800 dark:text-amber-200"
    : "flex gap-2 rounded-lg bg-app-hover p-2.5 text-tx-secondary"}>
    {node ? <AlertTriangle size={15} className="mt-0.5 shrink-0" /> : <ShieldCheck size={15} className="mt-0.5 shrink-0" />}
    <span>{text}</span>
  </p>;
}

function ConfirmBody({ info, intro, permissions, hosts, granted, highlight, nativeAppWarning, t }: {
  info: RuntimeInfo; intro?: string; permissions: readonly string[]; hosts?: readonly string[];
  granted?: ReadonlySet<string>; highlight?: ReadonlySet<string>; nativeAppWarning?: boolean; t: TFunction;
}) {
  return <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1 text-sm">
    <RuntimeNotice info={info} t={t} />
    {nativeAppWarning && <p className="flex gap-2 rounded-lg bg-amber-500/10 p-2.5 text-amber-800 dark:text-amber-200">
      <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
      {t("extensionCenter.upload.nativeAppWarning")}
    </p>}
    {intro && <p className="text-tx-secondary">{intro}</p>}
    {info.apiVersion !== 4 && <>
      <PermissionList permissions={sortPermissionsByRisk(permissions)} granted={granted} highlight={highlight} t={t} />
      {!!hosts?.length && <p className="text-xs text-tx-secondary">{t("extensionCenter.detail.hosts", { hosts: hosts.join(", ") })}</p>}
      <p className="text-xs text-tx-tertiary">{t("extensionCenter.detail.dataScope")}</p>
    </>}
  </div>;
}

/** Whether an installed plugin waits for a review or starts at once is the server's setting. */
async function installIntro(t: TFunction): Promise<string> {
  const { openMode } = await pluginApi.features();
  return t(openMode ? "extensionCenter.confirm.installBodyOpen" : "extensionCenter.confirm.installBody");
}

function toastInstalled(name: string, plugin: InstalledPlugin | undefined, t: TFunction): void {
  toast.success(t(plugin?.status === "enabled" ? "extensionCenter.toast.enabled" : "extensionCenter.toast.installed", { name }));
}

/** Runs a server mutation and reports failures without pretending success. */
export async function runExtensionAction(action: () => Promise<boolean>, t: TFunction): Promise<boolean> {
  try { return await action(); }
  catch (error) { toast.error(describeExtensionError(error, t)); return false; }
}

export async function installFromRegistry(listing: ExtensionListing, t: TFunction): Promise<boolean> {
  const sourceId = listing.sources[0]?.sourceId;
  const version = listing.candidate?.version;
  if (!sourceId || !version) return false;
  const unrestricted = listing.candidate?.apiVersion === 4;
  const node = listing.runtime === "node-action" || unrestricted;
  const intro = await installIntro(t);
  const accepted = await confirm({
    title: t("extensionCenter.confirm.installTitle", { name: listing.name }),
    description: <ConfirmBody t={t} info={{ runtime: listing.runtime, apiVersion: listing.candidate?.apiVersion }}
      intro={intro} permissions={listing.candidate?.permissions || []}
      hosts={listing.candidate?.permissionConfig?.externalFetchHosts} />,
    confirmText: node ? t("extensionCenter.confirm.nodeConfirm") : t("extensionCenter.confirm.installConfirm"),
    cancelText: t("extensionCenter.confirm.cancel"),
    danger: node,
  });
  if (!accepted) return false;
  if (sourceId === "bundled-official") {
    await pluginApi.installBundled(listing.id);
    toast.success(t("extensionCenter.toast.enabled", { name: listing.name }));
    return true;
  }
  const { plugin } = unrestricted
    ? await pluginApi.installFromRegistry(sourceId, listing.id, version, true)
    : await pluginApi.installFromRegistry(sourceId, listing.id, version);
  toastInstalled(listing.name, plugin, t);
  return true;
}

/** Grants exactly the declared permissions shown in the dialog, then enables (same server flow as the legacy manager). */
export async function reviewAndEnable(listing: ExtensionListing, t: TFunction): Promise<boolean> {
  const plugin = listing.installed;
  if (!plugin) return false;
  const declared = plugin.permissions.map((row) => row.permission);
  const granted = new Set(plugin.permissions.filter((row) => row.granted).map((row) => row.permission));
  const accepted = await confirm({
    title: t("extensionCenter.confirm.enableTitle", { name: listing.name }),
    description: <ConfirmBody t={t} info={plugin} intro={plugin.apiVersion === 4 ? undefined : t("extensionCenter.confirm.enableBody")} permissions={declared}
      hosts={listing.externalHosts} granted={granted} highlight={new Set(listing.ungrantedPermissions)} />,
    confirmText: t("extensionCenter.confirm.enableConfirm"),
    cancelText: t("extensionCenter.confirm.cancel"),
  });
  if (!accepted) return false;
  const declarative = plugin.apiVersion !== 3 && plugin.runtime === "declarative";
  if (!declarative) await pluginApi.grant(plugin.id, declared);
  await pluginApi.enable(plugin.id);
  toast.success(t("extensionCenter.toast.enabled", { name: listing.name }));
  return true;
}

export async function grantPendingPermissions(listing: ExtensionListing, t: TFunction): Promise<boolean> {
  const plugin = listing.installed;
  if (!plugin) return false;
  const declared = plugin.permissions.map((row) => row.permission);
  const accepted = await confirm({
    title: t("extensionCenter.confirm.grantTitle", { name: listing.name }),
    description: <ConfirmBody t={t} info={plugin} intro={t("extensionCenter.confirm.enableBody")} permissions={declared}
      granted={new Set(plugin.permissions.filter((row) => row.granted).map((row) => row.permission))}
      highlight={new Set(listing.ungrantedPermissions)} />,
    confirmText: t("extensionCenter.confirm.grantConfirm"),
    cancelText: t("extensionCenter.confirm.cancel"),
  });
  if (!accepted) return false;
  await pluginApi.grant(plugin.id, declared);
  toast.success(t("extensionCenter.toast.granted", { name: listing.name }));
  return true;
}

export async function disableExtension(listing: ExtensionListing, t: TFunction): Promise<boolean> {
  if (!listing.installed) return false;
  const accepted = await confirm({
    title: t("extensionCenter.confirm.disableTitle", { name: listing.name }),
    description: t("extensionCenter.confirm.disableBody"),
    confirmText: t("extensionCenter.action.disable"),
    cancelText: t("extensionCenter.confirm.cancel"),
  });
  if (!accepted) return false;
  await pluginApi.disable(listing.installed.id);
  toast.success(t("extensionCenter.toast.disabled", { name: listing.name }));
  return true;
}

/** Reads the authoritative permission diff from the server before asking for confirmation. */
export async function updateExtension(listing: ExtensionListing, t: TFunction): Promise<boolean> {
  const sourceId = listing.sources[0]?.sourceId;
  if (!sourceId || !listing.installed) return false;
  const update = (await pluginApi.checkUpdates(sourceId)).find((item) => item.pluginId === listing.id);
  if (!update) { toast.info(t("extensionCenter.toast.noUpdate")); return false; }
  const added = update.permissionDiff.added || [];
  const hosts = update.permissionDiff.addedHosts || [];
  const removed = update.permissionDiff.removed || [];
  const accepted = await confirm({
    title: t("extensionCenter.confirm.updateTitle", { name: listing.name, version: update.availableVersion }),
    description: <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1 text-sm">
      {listing.candidate?.apiVersion === 4 && <RuntimeNotice info={listing.candidate} t={t} />}
      <p className="text-tx-secondary">{update.confirmationRequired ? t("extensionCenter.confirm.updateWidened") : t("extensionCenter.confirm.updatePlain")}</p>
      {!!added.length && <div><h4 className="mb-1.5 text-xs font-semibold text-tx-primary">{t("extensionCenter.confirm.addedPermissions")}</h4>
        <PermissionList permissions={sortPermissionsByRisk(added)} highlight={new Set(added)} t={t} /></div>}
      {!!hosts.length && <p className="text-xs text-tx-secondary">{t("extensionCenter.confirm.addedHosts", { hosts: hosts.join(", ") })}</p>}
      {!!removed.length && <div><h4 className="mb-1.5 text-xs font-semibold text-tx-primary">{t("extensionCenter.confirm.removedPermissions")}</h4>
        <PermissionList permissions={sortPermissionsByRisk(removed)} t={t} /></div>}
      {!!update.changelog?.length && <div><h4 className="mb-1.5 text-xs font-semibold text-tx-primary">{t("extensionCenter.detail.changelog")}</h4>
        <Changelog entries={update.changelog} /></div>}
    </div>,
    confirmText: t("extensionCenter.confirm.updateConfirm"),
    cancelText: t("extensionCenter.confirm.cancel"),
  });
  if (!accepted) return false;
  try { await pluginApi.applyUpdate(sourceId, listing.id, update.availableVersion, update.confirmationRequired); }
  catch (error) {
    // Say "back on the old version" only when the server confirms that is what runs now.
    const now = (await pluginApi.list().catch(() => [])).find((plugin) => plugin.id === listing.id);
    if (now?.status !== "enabled" || now.version !== listing.installed.version) throw error;
    toast.error(t("extensionCenter.toast.updateRolledBack", { name: listing.name, version: now.version, reason: describeExtensionError(error, t) }));
    return false;
  }
  toast.success(t("extensionCenter.toast.updated", { name: listing.name }));
  return true;
}

export type UninstallMode = "plain" | "retain" | "delete";
export async function uninstallExtension(listing: ExtensionListing, mode: UninstallMode, t: TFunction): Promise<boolean> {
  if (!listing.installed) return false;
  const copy = {
    plain: { title: "extensionCenter.confirm.uninstallTitle", body: "extensionCenter.detail.uninstallHint", action: "extensionCenter.action.uninstall" },
    retain: { title: "extensionCenter.confirm.uninstallRetainTitle", body: "extensionCenter.confirm.uninstallRetainBody", action: "extensionCenter.action.uninstallRetain" },
    delete: { title: "extensionCenter.confirm.uninstallDeleteTitle", body: "extensionCenter.confirm.uninstallDeleteBody", action: "extensionCenter.action.uninstallDelete" },
  }[mode];
  const accepted = await confirm({
    title: t(copy.title, { name: listing.name }),
    description: t(copy.body),
    confirmText: t(copy.action),
    cancelText: t("extensionCenter.confirm.cancel"),
    danger: true,
  });
  if (!accepted) return false;
  await pluginApi.uninstall(listing.installed.id, mode === "delete", mode === "retain");
  toast.success(t("extensionCenter.toast.uninstalled", { name: listing.name }));
  return true;
}

interface PackageManifestPreview {
  id?: string;
  name?: string;
  version?: string;
  apiVersion?: number;
  runtime?: string;
  permissions?: string[];
  permissionConfig?: { externalFetchHosts?: string[] };
  contributes?: { appPages?: Array<{ platforms?: string[] }> };
}

/** Administrator package upload: preview the bundled manifest, then let the server validate and quarantine it. */
export async function installPackageFile(file: File, t: TFunction): Promise<boolean> {
  const server = getBaseUrl();
  const accountScope = getOfflineQueueStorageKey();
  const checkTarget = () => {
    if (server !== getBaseUrl() || accountScope !== getOfflineQueueStorageKey()) {
      throw new Error(t("extensionCenter.upload.accountChanged"));
    }
  };
  let manifest: PackageManifestPreview;
  try {
    const { default: JSZip } = await import("jszip");
    const entry = (await JSZip.loadAsync(file)).file("manifest.json");
    if (!entry) throw new Error("manifest.json");
    manifest = JSON.parse(await entry.async("string")) as PackageManifestPreview;
  } catch (error) {
    toast.error(t("extensionCenter.error.packageInvalid", { message: error instanceof Error ? error.message : String(error) }));
    return false;
  }
  const intro = await installIntro(t);
  checkTarget();
  const name = manifest.name || manifest.id || file.name;
  const pages = manifest.contributes?.appPages;
  const nativeAppWarning = manifest.apiVersion === 3 && Array.isArray(pages) && pages.some(page =>
    Array.isArray(page?.platforms) && (page.platforms.includes("android") || page.platforms.includes("ios")));
  const accepted = await confirm({
    title: t("extensionCenter.confirm.installTitle", { name }),
    description: <ConfirmBody t={t} info={manifest} intro={intro} nativeAppWarning={nativeAppWarning}
      permissions={Array.isArray(manifest.permissions) ? manifest.permissions : []} hosts={manifest.permissionConfig?.externalFetchHosts} />,
    confirmText: t("extensionCenter.confirm.installConfirm"),
    cancelText: t("extensionCenter.confirm.cancel"),
  });
  if (!accepted) return false;
  checkTarget();
  let installed: InstalledPlugin | undefined;
  try {
    installed = (await pluginApi.install(file, false)).plugin;
  } catch (error) {
    const coded = error as { code?: string; confirmNodeRuntimeAllowed?: boolean };
    if (coded.code !== "PLUGIN_NODE_RUNTIME_CONFIRMATION_REQUIRED" || !coded.confirmNodeRuntimeAllowed) throw error;
    checkTarget();
    const confirmed = await confirm({
      title: t("extensionCenter.confirm.installTitle", { name }),
      description: t("extensionCenter.confirm.nodeWarning"),
      confirmText: t("extensionCenter.confirm.nodeConfirm"),
      cancelText: t("extensionCenter.confirm.cancel"),
      danger: true,
    });
    if (!confirmed) return false;
    checkTarget();
    installed = (await pluginApi.install(file, true)).plugin;
  }
  toastInstalled(name, installed, t);
  return true;
}
