import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Edit3,
  FolderTree,
  Key,
  Loader2,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { api, getBaseUrl } from "@/lib/api";
import { formatAppDateTime } from "@/lib/dateTime";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/lib/toast";
import TokenUsageStats from "@/components/TokenUsageStats";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

type ResourceMode = "unrestricted" | "restricted";
type ResourcePermission = "read" | "write";

interface NotebookResource {
  notebookId: string;
  notebookName?: string | null;
  workspaceId?: string | null;
  workspaceName?: string | null;
  permission: ResourcePermission;
  includeDescendants: boolean;
}

interface NotebookOption {
  id: string;
  name: string;
  parentId: string | null;
  workspaceId: string | null;
  workspaceName?: string | null;
  shared?: boolean;
  canWrite: boolean;
}

/** 同名笔记本可能分属个人空间、他人共享和不同团队，选项旁始终标出所属空间。 */
function notebookSpaceLabel(t: TFunction, option: Pick<NotebookOption, "workspaceId" | "workspaceName" | "shared">): string {
  if (option.workspaceId) return option.workspaceName || t("mcpConnect.spaces.teams");
  return t(option.shared ? "mcpConnect.spaces.shared" : "mcpConnect.spaces.personal");
}

interface ApiTokenListItem {
  id: string;
  name: string;
  scopes: string[];
  resourceMode: ResourceMode;
  notebookResources: NotebookResource[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  createdAt: string;
  revokedAt: string | null;
}

interface TokenFormValue {
  name: string;
  scopes: string[];
  expiresInDays: number | null;
  resourceMode: ResourceMode;
  notebookResources: NotebookResource[];
}

async function tokenJson<T>(path: string, init?: RequestInit): Promise<T> {
  const token = localStorage.getItem("nowen-token");
  const response = await fetch(`${getBaseUrl()}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers || {}),
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
  return body as T;
}

function formatDate(t: TFunction, value: string | null): string {
  if (!value) return t("tokens.neverExpires");
  return formatAppDateTime(value, undefined, "—");
}

function scopeLabel(t: TFunction, scope: string): string {
  return t(`tokens.scopeLabels.${scope.replace(":", "_")}`, { defaultValue: scope });
}

export default function TokenManagement(): React.JSX.Element {
  const { t } = useTranslation();
  const [tokens, setTokens] = useState<ApiTokenListItem[]>([]);
  const [availableScopes, setAvailableScopes] = useState<string[]>([]);
  const [notebooks, setNotebooks] = useState<NotebookOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<ApiTokenListItem | null>(null);
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api.tokens.list() as any;
      setTokens(result.tokens || []);
      setAvailableScopes(result.availableScopes || []);
    } catch (error: any) {
      toast.error(error?.message || t("tokens.loadFail"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  const loadNotebooks = useCallback(async () => {
    try {
      const result = await tokenJson<{ notebooks: NotebookOption[] }>("/tokens/notebook-options");
      setNotebooks(result.notebooks || []);
    } catch (error: any) {
      toast.error(error?.message || t("tokens.resource.notebooksLoadFail"));
    }
  }, [t]);

  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => {
    if (showCreate || editing) void loadNotebooks();
  }, [showCreate, editing, loadNotebooks]);

  const revoke = async (item: ApiTokenListItem) => {
    const ok = await confirm({
      title: t("tokens.revokeConfirmTitle"),
      description: t("tokens.revokeConfirmDesc", { name: item.name }),
      confirmText: t("tokens.revoke"),
      cancelText: t("common.cancel"),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.tokens.revoke(item.id);
      toast.success(t("tokens.revokeSuccess", { name: item.name }));
      await reload();
    } catch (error: any) {
      toast.error(error?.message || t("tokens.revokeFail"));
    }
  };

  const remove = async (item: ApiTokenListItem) => {
    const ok = await confirm({
      title: t("tokens.deleteConfirmTitle"),
      description: t("tokens.deleteConfirmDesc", { name: item.name }),
      confirmText: t("tokens.delete"),
      cancelText: t("common.cancel"),
      danger: true,
    });
    if (!ok) return;
    setDeletingId(item.id);
    try {
      await api.tokens.remove(item.id);
      setTokens((current) => current.filter((token) => token.id !== item.id));
      toast.success(t("tokens.deleteSuccess", { name: item.name }));
      await reload();
    } catch (caughtError: unknown) {
      const error = caughtError as Error & { code?: string };
      toast.error(error?.message || t("tokens.deleteFail"));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-5 pb-4">
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-[24px] border border-app-border/80 bg-app-surface/85 p-5 shadow-sm backdrop-blur-md">
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500/15 via-violet-500/15 to-sky-500/15 text-indigo-500 ring-1 ring-indigo-500/20 shadow-inner">
            <Key className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">{t("tokens.title")}</h2>
            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
              {t("tokens.resource.subtitle")}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate(true)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-500 to-violet-500 px-4 py-2 text-sm font-medium text-white shadow-sm shadow-indigo-500/25 transition-all hover:brightness-105 active:scale-[0.98]"
        >
          <Plus className="h-4 w-4" />{t("tokens.createAction")}
        </button>
      </div>

      <div className="flex items-start gap-2.5 rounded-2xl border border-amber-300/60 bg-amber-50/75 p-3.5 text-xs leading-relaxed text-amber-800 backdrop-blur-sm dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
        <span>{t("tokens.resource.banner")}</span>
      </div>

      {tokens.length > 0 && <TokenUsageStats refreshKey={tokens.map((item) => item.id).join(",")} />}

      {loading ? (
        <div className="flex justify-center rounded-2xl border border-app-border/70 bg-app-surface/70 py-12 text-sm text-zinc-500 backdrop-blur-sm"><Loader2 className="mr-2 h-4 w-4 animate-spin text-indigo-500" />{t("tokens.loading")}</div>
      ) : tokens.length === 0 ? (
        <div className="rounded-[24px] border border-dashed border-zinc-300/90 bg-app-surface/65 p-10 text-center backdrop-blur-sm dark:border-zinc-700/80">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-500/10 text-indigo-500 ring-1 ring-indigo-500/20">
            <Key className="h-6 w-6" />
          </div>
          <p className="mt-3 text-sm font-semibold text-zinc-700 dark:text-zinc-200">{t("tokens.empty.title")}</p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{t("tokens.resource.emptyHint")}</p>
        </div>
      ) : (
        <div className="space-y-3">
          {tokens.map((item) => (
            <TokenRow key={item.id} item={item} onEdit={() => setEditing(item)} onRevoke={() => void revoke(item)} onDelete={() => void remove(item)} deleting={deletingId === item.id} deleteDisabled={deletingId !== null} />
          ))}
        </div>
      )}

      {showCreate && (
        <TokenDialog
          title={t("tokens.create.title")}
          availableScopes={availableScopes}
          notebooks={notebooks}
          initial={{
            name: "",
            scopes: ["notes:read", "notebooks:read"].filter((scope) => availableScopes.includes(scope)),
            expiresInDays: 90,
            resourceMode: "restricted",
            notebookResources: [],
          }}
          onClose={() => setShowCreate(false)}
          onSubmit={async (value) => {
            const result = await tokenJson<{ name: string; token: string }>("/tokens", {
              method: "POST",
              body: JSON.stringify(value),
            });
            setShowCreate(false);
            setCreated(result);
            await reload();
          }}
        />
      )}

      {editing && (
        <TokenDialog
          title={t("tokens.resource.editTitle", { name: editing.name })}
          resourceOnly
          availableScopes={availableScopes}
          notebooks={notebooks}
          initial={{
            name: editing.name,
            scopes: editing.scopes,
            expiresInDays: null,
            resourceMode: editing.resourceMode,
            notebookResources: editing.notebookResources || [],
          }}
          onClose={() => setEditing(null)}
          onSubmit={async (value) => {
            await tokenJson(`/tokens/${encodeURIComponent(editing.id)}/resources`, {
              method: "PATCH",
              body: JSON.stringify({
                resourceMode: value.resourceMode,
                notebookResources: value.notebookResources,
              }),
            });
            toast.success(t("tokens.resource.updated"));
            setEditing(null);
            await reload();
          }}
        />
      )}

      {created && <CreatedTokenDialog value={created} onClose={() => setCreated(null)} />}
    </div>
  );
}

function TokenRow({
  item,
  onEdit,
  onRevoke,
  onDelete,
  deleting,
  deleteDisabled,
}: {
  item: ApiTokenListItem;
  onEdit: () => void;
  onRevoke: () => void;
  onDelete: () => void;
  deleting: boolean;
  deleteDisabled: boolean;
}) {
  const { t } = useTranslation();
  const revoked = Boolean(item.revokedAt);
  const expired = Boolean(item.expiresAt && Date.parse(item.expiresAt) < Date.now());
  const active = !revoked && !expired;
  return (
    <div className={`rounded-2xl border p-4 backdrop-blur-md transition-all ${active ? "border-zinc-200/90 bg-white/85 shadow-sm hover:border-indigo-400/40 hover:shadow-md dark:border-zinc-700/80 dark:bg-zinc-900/55" : "border-zinc-200/70 bg-zinc-50/75 opacity-75 dark:border-zinc-800/80 dark:bg-zinc-900/30"}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`flex h-7 w-7 items-center justify-center rounded-xl ${active ? "bg-indigo-500/12 text-indigo-500 ring-1 ring-indigo-500/20" : "bg-zinc-200/70 text-zinc-400 dark:bg-zinc-800"}`}>
              <Key className="h-3.5 w-3.5" />
            </span>
            <span className="font-semibold text-zinc-900 dark:text-zinc-100">{item.name}</span>
            <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${active ? "bg-emerald-500/12 text-emerald-700 ring-1 ring-emerald-500/20 dark:text-emerald-300" : "bg-zinc-200/80 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"}`}>
              {revoked ? t("tokens.status.revoked") : expired ? t("tokens.status.expired") : t("tokens.status.active")}
            </span>
            <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${item.resourceMode === "restricted" ? "bg-indigo-500/12 text-indigo-700 ring-1 ring-indigo-500/20 dark:text-indigo-300" : "bg-amber-500/12 text-amber-700 ring-1 ring-amber-500/20 dark:text-amber-300"}`}>
              {item.resourceMode === "restricted" ? t("tokens.resource.restricted") : t("tokens.resource.unrestricted")}
            </span>
          </div>
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {item.scopes.map((scope) => <span key={scope} className="rounded-lg border border-zinc-200/80 bg-zinc-100/80 px-2 py-0.5 text-[11px] text-zinc-600 dark:border-zinc-700/70 dark:bg-zinc-800/80 dark:text-zinc-300">{scopeLabel(t, scope)}</span>)}
          </div>
          {item.resourceMode === "restricted" && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {(item.notebookResources || []).length === 0 ? (
                <span className="text-xs text-red-500">{t("tokens.resource.emptyAllowlist")}</span>
              ) : item.notebookResources.map((resource) => (
                <span key={resource.notebookId} className="inline-flex items-center gap-1 rounded-xl border border-indigo-200/80 bg-indigo-50/80 px-2.5 py-1 text-[11px] text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/12 dark:text-indigo-200">
                  <FolderTree className="h-3 w-3" />
                  {resource.notebookName || resource.notebookId}
                  {resource.workspaceId ? ` · ${resource.workspaceName || t("mcpConnect.spaces.teams")}` : ""}
                  · {resource.permission === "write" ? t("tokens.resource.write") : t("tokens.resource.read")}
                  {resource.includeDescendants ? ` · ${t("tokens.resource.includesChildren")}` : ""}
                </span>
              ))}
            </div>
          )}
          <div className="mt-3 text-[11px] tabular-nums text-zinc-400">
            {t("tokens.row.created")}: {formatDate(t, item.createdAt)} · {t("tokens.row.expires")}: {formatDate(t, item.expiresAt)} · {t("tokens.row.lastUsed")}: {item.lastUsedAt ? formatDate(t, item.lastUsedAt) : "—"}
            {item.lastUsedIp ? ` · ${item.lastUsedIp}` : ""}
          </div>
        </div>
        {revoked ? (
          <button type="button" onClick={onDelete} disabled={deleteDisabled} className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-red-200/90 bg-red-50/60 px-3 py-1.5 text-xs font-medium text-red-600 transition-all hover:bg-red-50 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400 dark:hover:bg-red-500/15">
            {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            {t(deleting ? "tokens.deleting" : "tokens.delete")}
          </button>
        ) : (
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={onEdit} className="inline-flex items-center gap-1 rounded-xl border border-zinc-200/90 bg-white/80 px-3 py-1.5 text-xs font-medium text-zinc-700 shadow-xs transition-all hover:border-indigo-300 hover:bg-indigo-50/50 active:scale-[0.98] dark:border-zinc-700 dark:bg-zinc-900/70 dark:text-zinc-200 dark:hover:bg-zinc-800">
              <Edit3 className="h-3.5 w-3.5" />{t("tokens.resource.editAction")}
            </button>
            <button type="button" onClick={onRevoke} className="inline-flex items-center gap-1 rounded-xl border border-red-200/90 bg-red-50/60 px-3 py-1.5 text-xs font-medium text-red-600 transition-all hover:bg-red-50 active:scale-[0.98] dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400 dark:hover:bg-red-500/15">
              <Trash2 className="h-3.5 w-3.5" />{t("tokens.revoke")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function TokenDialog({
  title,
  initial,
  availableScopes,
  notebooks,
  resourceOnly = false,
  onClose,
  onSubmit,
}: {
  title: string;
  initial: TokenFormValue;
  availableScopes: string[];
  notebooks: NotebookOption[];
  resourceOnly?: boolean;
  onClose: () => void;
  onSubmit: (value: TokenFormValue) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState<TokenFormValue>(initial);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const selected = useMemo(() => new Map(value.notebookResources.map((resource) => [resource.notebookId, resource])), [value.notebookResources]);

  const toggleNotebook = (option: NotebookOption) => {
    const current = selected.get(option.id);
    setValue((previous) => ({
      ...previous,
      notebookResources: current
        ? previous.notebookResources.filter((resource) => resource.notebookId !== option.id)
        : [...previous.notebookResources, {
            notebookId: option.id,
            notebookName: option.name,
            permission: option.canWrite ? "write" : "read",
            includeDescendants: false,
          }],
    }));
  };

  const patchResource = (notebookId: string, patch: Partial<NotebookResource>) => {
    setValue((previous) => ({
      ...previous,
      notebookResources: previous.notebookResources.map((resource) => resource.notebookId === notebookId ? { ...resource, ...patch } : resource),
    }));
  };

  const submit = async () => {
    setError("");
    if (!resourceOnly && !value.name.trim()) return setError(t("tokens.create.errName"));
    if (!resourceOnly && value.scopes.length === 0) return setError(t("tokens.create.errScopes"));
    setSubmitting(true);
    try {
      await onSubmit({ ...value, name: value.name.trim() });
    } catch (submitError: any) {
      setError(submitError?.message || t("tokens.resource.saveFail"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <DialogShell title={title} onClose={onClose}>
      <div className="space-y-5">
        {!resourceOnly && (
          <>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">{t("tokens.create.nameLabel")}</span>
              <input value={value.name} onChange={(event) => setValue({ ...value, name: event.target.value })} maxLength={64} autoFocus className="w-full rounded-xl border border-zinc-200/90 bg-white/90 px-3.5 py-2.5 text-sm outline-none transition-all focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-900/80" placeholder={t("tokens.resource.placeholder")} />
            </label>
            <div>
              <span className="mb-2 block text-xs font-medium text-zinc-700 dark:text-zinc-300">{t("tokens.create.scopesLabel")}</span>
              <div className="grid grid-cols-2 gap-2">
                {availableScopes.map((scope) => {
                  const checked = value.scopes.includes(scope);
                  return <button key={scope} type="button" aria-pressed={checked} onClick={() => setValue({ ...value, scopes: checked ? value.scopes.filter((item) => item !== scope) : [...value.scopes, scope] })} className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-all active:scale-[0.99] ${checked ? "border-indigo-400/80 bg-indigo-50/85 text-indigo-700 shadow-xs dark:bg-indigo-500/15 dark:text-indigo-200" : "border-zinc-200/90 bg-white/60 text-zinc-600 hover:border-zinc-300 dark:border-zinc-700 dark:bg-zinc-900/40 dark:text-zinc-300"}`}>
                    <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-md border transition-colors ${checked ? "border-indigo-600 bg-indigo-600 text-white" : "border-zinc-300 dark:border-zinc-600"}`}>{checked && <Check className="h-3 w-3" />}</span>
                    {scopeLabel(t, scope)}
                  </button>;
                })}
              </div>
            </div>
          </>
        )}

        <div>
          <span className="mb-2 block text-xs font-medium text-zinc-700 dark:text-zinc-300">{t("tokens.resource.label")}</span>
          <div className="grid grid-cols-2 gap-2.5">
            <button type="button" onClick={() => setValue({ ...value, resourceMode: "restricted" })} className={`rounded-2xl border p-3.5 text-left transition-all ${value.resourceMode === "restricted" ? "border-indigo-400/80 bg-indigo-50/80 ring-1 ring-indigo-500/20 dark:bg-indigo-500/12" : "border-zinc-200/90 hover:border-zinc-300 dark:border-zinc-700"}`}>
              <ShieldCheck className="mb-1.5 h-4 w-4 text-indigo-500" /><div className="text-sm font-semibold">{t("tokens.resource.restricted")}</div><div className="mt-1 text-[11px] text-zinc-500">{t("tokens.resource.recommended")}</div>
            </button>
            <button type="button" onClick={() => setValue({ ...value, resourceMode: "unrestricted" })} className={`rounded-2xl border p-3.5 text-left transition-all ${value.resourceMode === "unrestricted" ? "border-amber-400/80 bg-amber-50/80 ring-1 ring-amber-500/20 dark:bg-amber-500/12" : "border-zinc-200/90 hover:border-zinc-300 dark:border-zinc-700"}`}>
              <Key className="mb-1.5 h-4 w-4 text-amber-500" /><div className="text-sm font-semibold">{t("tokens.resource.unrestricted")}</div><div className="mt-1 text-[11px] text-zinc-500">{t("tokens.resource.legacy")}</div>
            </button>
          </div>
        </div>

        {value.resourceMode === "restricted" && (
          <div>
            <div className="mb-2 flex items-center justify-between"><span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{t("tokens.resource.allowlist")}</span><span className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-[11px] font-medium text-indigo-600 dark:text-indigo-300">{t("tokens.resource.selected", { n: value.notebookResources.length })}</span></div>
            <div className="max-h-64 space-y-2 overflow-y-auto rounded-2xl border border-zinc-200/90 bg-zinc-50/60 p-2.5 dark:border-zinc-700/80 dark:bg-zinc-900/40">
              {notebooks.length === 0 ? <div className="py-6 text-center text-xs text-zinc-500">{t("tokens.resource.noNotebooks")}</div> : notebooks.map((option) => {
                const resource = selected.get(option.id);
                return (
                  <div key={option.id} className={`rounded-xl border p-2.5 transition-colors ${resource ? "border-indigo-300/90 bg-indigo-50/75 dark:border-indigo-500/40 dark:bg-indigo-500/10" : "border-zinc-200/80 bg-white/80 dark:border-zinc-800 dark:bg-zinc-900/60"}`}>
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={() => toggleNotebook(option)} className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-md border ${resource ? "border-indigo-600 bg-indigo-600 text-white" : "border-zinc-300 dark:border-zinc-600"}`}>{resource && <Check className="h-3 w-3" />}</button>
                      <span className="min-w-0 flex-1 truncate text-xs font-medium text-zinc-700 dark:text-zinc-200">{option.name}</span>
                      <span className="max-w-[40%] shrink-0 truncate text-[11px] text-zinc-400" title={notebookSpaceLabel(t, option)}>{notebookSpaceLabel(t, option)}</span>
                      {resource && <select value={resource.permission} onChange={(event) => patchResource(option.id, { permission: event.target.value as ResourcePermission })} className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] dark:border-zinc-700 dark:bg-zinc-900">
                        <option value="read">{t("tokens.resource.read")}</option>
                        {option.canWrite && <option value="write">{t("tokens.resource.write")}</option>}
                      </select>}
                    </div>
                    {resource && <label className="mt-2 flex items-center gap-2 pl-6 text-[11px] text-zinc-500"><input type="checkbox" checked={resource.includeDescendants} onChange={(event) => patchResource(option.id, { includeDescendants: event.target.checked })} />{t("tokens.resource.autoIncludeChildren")}</label>}
                  </div>
                );
              })}
            </div>
            {value.notebookResources.length === 0 && <p className="mt-2 flex items-center gap-1 text-[11px] text-red-500"><AlertTriangle className="h-3 w-3" />{t("tokens.resource.emptyAllowlist")}</p>}
          </div>
        )}

        {!resourceOnly && (
          <div>
            <span className="mb-2 block text-xs font-medium text-zinc-700 dark:text-zinc-300">{t("tokens.create.expiresLabel")}</span>
            <div className="flex flex-wrap gap-2">{[30, 90, 180, 365].map((days) => <button key={days} type="button" onClick={() => setValue({ ...value, expiresInDays: days })} className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition-all ${value.expiresInDays === days ? "border-indigo-400/80 bg-indigo-50/90 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-200" : "border-zinc-200/90 hover:border-zinc-300 dark:border-zinc-700"}`}>{t("tokens.create.daysPreset", { n: days })}</button>)}<button type="button" onClick={() => setValue({ ...value, expiresInDays: null })} className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition-all ${value.expiresInDays === null ? "border-amber-400/80 bg-amber-50/90 text-amber-700 dark:bg-amber-500/15 dark:text-amber-200" : "border-zinc-200/90 hover:border-zinc-300 dark:border-zinc-700"}`}>{t("tokens.neverExpires")}</button></div>
          </div>
        )}

        {error && <div className="rounded-xl border border-red-200/90 bg-red-50/85 p-3 text-xs text-red-600 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">{error}</div>}
      </div>
      <div className="mt-6 flex justify-end gap-2 border-t border-zinc-200/80 pt-4 dark:border-zinc-800/80">
        <button type="button" onClick={onClose} disabled={submitting} className="rounded-xl px-4 py-2 text-sm text-zinc-600 transition-colors hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800">{t("common.cancel")}</button>
        <button type="button" onClick={() => void submit()} disabled={submitting} className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-500 to-violet-500 px-4 py-2 text-sm font-medium text-white shadow-sm shadow-indigo-500/25 transition-all hover:brightness-105 active:scale-[0.98] disabled:opacity-50">{submitting && <Loader2 className="h-4 w-4 animate-spin" />}{t("common.save")}</button>
      </div>
    </DialogShell>
  );
}

function CreatedTokenDialog({ value, onClose }: { value: { name: string; token: string }; onClose: () => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(value.token);
    setCopied(true);
    toast.success(t("tokens.created.copied"));
  };
  return <DialogShell title={t("tokens.resource.copyTitle", { name: value.name })} onClose={onClose}>
    <div className="rounded-2xl border border-amber-300/70 bg-amber-50/80 p-3.5 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">{t("tokens.created.warningDesc")}</div>
    <div className="mt-4 flex items-center gap-2 rounded-2xl border border-zinc-200/90 bg-zinc-50/85 p-3.5 dark:border-zinc-700/80 dark:bg-zinc-900/75"><code className="min-w-0 flex-1 break-all font-mono text-xs">{value.token}</code><button type="button" onClick={() => void copy()} className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-gradient-to-r from-indigo-500 to-violet-500 px-3.5 py-2 text-xs font-medium text-white shadow-sm shadow-indigo-500/20 transition-all hover:brightness-105 active:scale-[0.98]">{copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}{t(copied ? "tokens.created.copied" : "tokens.created.copy")}</button></div>
    <div className="mt-5 flex justify-end"><button type="button" onClick={onClose} className="rounded-xl bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition-all hover:opacity-90 active:scale-[0.98] dark:bg-zinc-100 dark:text-zinc-900">{t("tokens.resource.saved")}</button></div>
  </DialogShell>;
}

function DialogShell({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <MobileBackClose onBack={onClose} />
    <div className="relative max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-[26px] border border-zinc-200/90 bg-white/95 p-5 shadow-2xl backdrop-blur-2xl dark:border-zinc-700/80 dark:bg-zinc-950/95">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-indigo-500/70 via-violet-500/70 to-sky-400/70" />
      <div className="mb-5 flex items-center justify-between gap-3"><div className="flex items-center gap-2.5"><span className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-500/12 text-indigo-500 ring-1 ring-indigo-500/20"><ShieldCheck className="h-4 w-4" /></span><h3 className="font-semibold text-zinc-900 dark:text-zinc-100">{title}</h3></div><button type="button" onClick={onClose} className="rounded-xl p-1.5 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-600 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"><X className="h-4 w-4" /></button></div>
      {children}
    </div>
  </div>;
}
