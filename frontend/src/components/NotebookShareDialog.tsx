import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronRight,
  Copy,
  Crown,
  Link2,
  LockKeyhole,
  MessageCircle,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
  Trash2,
  Unlink,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { confirm } from "@/components/ui/confirm";
import UserPickerCombobox from "@/components/UserPickerCombobox";
import PermissionEmptyScene from "@/components/PermissionEmptyScene";
import "@/components/permission-dialog-playful.css";
import { useFolderUnlock } from "@/hooks/useFolderUnlock";
import { api } from "@/lib/api";
import {
  formatAppDateTime,
  localDateTimeInputToUtcIso,
  utcSqlToLocalDateTimeInput,
} from "@/lib/dateTime";
import { copyText } from "@/lib/clipboard";
import { buildPublicWebUrl } from "@/lib/publicWebOrigin";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
  notebookPermissionManagementApi,
  type NotebookPermissionSummary,
} from "@/lib/notebookPermissionManagementApi";
import {
  notebookPublicationApi,
  type ManagedPublicationComment,
  type NotebookDirectoryPermission,
  type NotebookPermissionOverride,
  type NotebookPublication,
  type NotebookPublicationAccessMode,
  type NotebookPublicationPermission,
} from "@/lib/notebookPublicationApi";
import type { Notebook, NotebookMember, NotebookShareLink, User, UserPublicInfo } from "@/types";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

interface Props {
  notebook: Pick<Notebook, "id" | "name" | "workspaceId"> & Partial<Pick<Notebook, "icon">>;
  onClose: () => void;
}

type View = "overview" | "scope" | "permissions";
type MemberRole = "viewer" | "editor";

type PublicationDraft = {
  accessMode: NotebookPublicationAccessMode;
  permission: NotebookPublicationPermission;
  secret: string;
  expiresAt: string;
  allowDownload: boolean;
  allowComment: boolean;
  allowEdit: boolean;
  allowReshare: boolean;
};

const bool = (value: number | boolean | undefined) => value === 1 || value === true;

function toLocalDateTime(value: string | null | undefined): string {
  return utcSqlToLocalDateTimeInput(value);
}

function memberName(member: Pick<NotebookMember, "displayName" | "username" | "userId">): string {
  return member.displayName || member.username || member.userId;
}

function memberSource(member: NotebookMember, t: TFunction): string {
  if (member.source === "invite_link") return t("notebookPermissions.memberInvite");
  if (member.source === "publication") return t("notebookPermissions.memberPublication");
  return t("notebookPermissions.memberDirect");
}

function Avatar({ member }: { member: NotebookMember }) {
  const name = memberName(member);
  return member.avatarUrl ? (
    <img src={member.avatarUrl} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover" />
  ) : (
    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent-primary/10 text-sm font-semibold text-accent-primary">
      {name.slice(0, 1).toUpperCase()}
    </div>
  );
}

function CapabilityToggle({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className={cn(
      "flex items-center gap-2 rounded-lg border border-app-border p-3 text-xs",
      disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
    )}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      {label}
    </label>
  );
}

export default function NotebookShareDialog({ notebook, onClose }: Props) {
  const { t } = useTranslation();
  const [view, setView] = useState<View>("overview");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [me, setMe] = useState<User | null>(null);
  const [summary, setSummary] = useState<NotebookPermissionSummary | null>(null);
  const [members, setMembers] = useState<NotebookMember[]>([]);
  const [invite, setInvite] = useState<NotebookShareLink | null>(null);
  const [publication, setPublication] = useState<NotebookPublication | null>(null);
  const [comments, setComments] = useState<ManagedPublicationComment[]>([]);
  const [overrides, setOverrides] = useState<NotebookPermissionOverride[]>([]);
  const [inheritsFromParent, setInheritsFromParent] = useState<string | null>(null);

  const [memberSearch, setMemberSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showAddMember, setShowAddMember] = useState(false);
  const [memberSelectedUser, setMemberSelectedUser] = useState<UserPublicInfo | null>(null);
  const [newMemberRole, setNewMemberRole] = useState<MemberRole>("viewer");

  const [transferOpen, setTransferOpen] = useState(false);
  const [transferTargetId, setTransferTargetId] = useState("");

  const [inviteRole, setInviteRole] = useState<MemberRole>("viewer");
  const [inviteMaxUses, setInviteMaxUses] = useState("");
  const [inviteExpiresAt, setInviteExpiresAt] = useState("");

  const [publicationDraft, setPublicationDraft] = useState<PublicationDraft>({
    accessMode: "link",
    permission: "read",
    secret: "",
    expiresAt: "",
    allowDownload: true,
    allowComment: false,
    allowEdit: false,
    allowReshare: false,
  });
  const { withFolderUnlock, folderUnlockDialog } = useFolderUnlock(t("notebookPermissions.unlockHint"));

  const [aclSelectedUser, setAclSelectedUser] = useState<UserPublicInfo | null>(null);
  const [aclPermission, setAclPermission] = useState<NotebookDirectoryPermission>("read");
  const [aclAllowDownload, setAclAllowDownload] = useState(true);
  const [aclAllowReshare, setAclAllowReshare] = useState(false);

  const owner = useMemo(() => members.find((member) => member.role === "owner") || null, [members]);
  const collaborators = useMemo(() => members.filter((member) => member.role !== "owner"), [members]);
  const filteredCollaborators = useMemo(() => {
    const keyword = memberSearch.trim().toLowerCase();
    if (!keyword) return collaborators;
    return collaborators.filter((member) =>
      [member.displayName, member.username, member.email]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(keyword)),
    );
  }, [collaborators, memberSearch]);

  const inviteUrl = useMemo(
    () => invite?.token ? buildPublicWebUrl(`/notebook-share/${invite.token}`) : "",
    [invite?.token],
  );
  const publicationUrl = useMemo(
    () => publication?.token && bool(publication.isActive)
      ? buildPublicWebUrl(`/public/${publication.token}`)
      : "",
    [publication?.token, publication?.isActive],
  );

  const publicationActive = Boolean(publication && bool(publication.isActive));
  const scopeMode: "private" | "invite" | "public" = publicationActive
    ? "public"
    : invite
      ? "invite"
      : "private";
  const scopeTitle = scopeMode === "public"
    ? t("notebookPermissions.publicScope")
    : scopeMode === "invite"
      ? t("notebookPermissions.inviteScope")
      : t("notebookPermissions.privateScope");
  const scopeDescription = scopeMode === "public"
    ? t("notebookPermissions.publicPermission", { permission: publication?.permission === "write" ? t("shareUi.signedInCanEdit") : publication?.permission === "comment" ? t("shareUi.canComment") : t("shareUi.viewOnly") })
    : scopeMode === "invite"
      ? t("notebookPermissions.invitePermission", { permission: invite?.role === "editor" ? t("notebookPermissions.canEdit") : t("shareUi.viewOnly") })
      : t("notebookPermissions.privateScopeDesc");
  const scopeTone = scopeMode === "public"
    ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
    : scopeMode === "invite"
      ? "bg-accent-primary/10 text-accent-primary"
      : "bg-app-hover text-tx-secondary";
  const copyUrl = publicationUrl || inviteUrl;
  const canTransfer = !notebook.workspaceId && owner?.userId === me?.id && collaborators.length > 0;
  const memberDisabledUserLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    members.forEach((member) => { labels[member.userId] = t("notebookPermissions.alreadyMember"); });
    if (me?.id) labels[me.id] = t("notebookPermissions.yourself");
    return labels;
  }, [me?.id, members, t]);
  const aclDisabledUserLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    if (me?.id) labels[me.id] = t("notebookPermissions.yourself");
    overrides.forEach((entry) => { labels[entry.userId] = t("notebookPermissions.alreadyOverride"); });
    return labels;
  }, [me?.id, overrides, t]);

  function applyInvite(next: NotebookShareLink | null) {
    setInvite(next);
    if (!next) return;
    setInviteRole(next.role);
    setInviteMaxUses(next.maxUses ? String(next.maxUses) : "");
    setInviteExpiresAt(toLocalDateTime(next.expiresAt));
  }

  function applyPublication(next: NotebookPublication | null) {
    setPublication(next);
    if (!next) return;
    setPublicationDraft({
      accessMode: next.accessMode,
      permission: next.permission,
      secret: "",
      expiresAt: toLocalDateTime(next.expiresAt),
      allowDownload: bool(next.allowDownload),
      allowComment: bool(next.allowComment),
      allowEdit: bool(next.allowEdit),
      allowReshare: bool(next.allowReshare),
    });
  }

  async function reload() {
    const [nextMe, nextSummary, nextInvite, nextPublication, nextOverrides] = await Promise.all([
      api.getMe(),
      notebookPermissionManagementApi.getSummary(notebook.id),
      api.getNotebookShareLink(notebook.id),
      notebookPublicationApi.getPublication(notebook.id),
      notebookPublicationApi.getPermissionOverrides(notebook.id),
    ]);
    setMe(nextMe);
    setSummary(nextSummary);
    setMembers(nextSummary.members);
    applyInvite(nextInvite);
    applyPublication(nextPublication);
    setOverrides(nextOverrides.direct);
    setInheritsFromParent(nextOverrides.inheritsFromParent);
    setSelectedIds(new Set());
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    reload()
      .catch((error: unknown) => !cancelled && toast.error((error instanceof Error && error.message) || t("notebookPermissions.loadFailed")))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [notebook.id]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (transferOpen) setTransferOpen(false);
      else onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, transferOpen]);

  async function copyLink(value: string, key = "overview") {
    if (!value) {
      toast.warning(t("notebookPermissions.linkDisabled"));
      return;
    }
    if (await copyText(value)) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 1600);
      toast.success(t("notebookPermissions.linkCopied"));
    } else {
      toast.error(t("common.copyFailed"));
    }
  }

  async function addMember() {
    if (!memberSelectedUser || saving) return;
    setSaving(true);
    try {
      await api.addNotebookMember(notebook.id, { userId: memberSelectedUser.id, role: newMemberRole });
      setShowAddMember(false);
      setMemberSelectedUser(null);
      toast.success(t("notebookPermissions.memberAdded"));
      await reload();
    } catch (error: any) {
      toast.error(error?.message || t("notebookPermissions.memberAddFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function setMemberRole(member: NotebookMember, role: MemberRole) {
    try {
      await api.updateNotebookMember(notebook.id, member.userId, { role });
      toast.success(t("notebookPermissions.memberUpdated"));
      await reload();
    } catch (error: any) {
      toast.error(error?.message || t("notebookPermissions.updateFailed"));
    }
  }

  async function removeMember(member: NotebookMember) {
    if (!await confirm({
      title: t("notebookPermissions.removeMemberTitle", { name: memberName(member) }),
      description: t("notebookPermissions.removeMemberDesc"),
      danger: true,
    })) return;
    try {
      await api.removeNotebookMember(notebook.id, member.userId);
      toast.success(t("notebookPermissions.memberRemoved"));
      await reload();
    } catch (error: any) {
      toast.error(error?.message || t("notebookPermissions.memberRemoveFailed"));
    }
  }

  function toggleMember(userId: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  }

  function toggleVisibleMembers() {
    const visibleIds = filteredCollaborators.map((member) => member.userId);
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
    setSelectedIds((current) => {
      const next = new Set(current);
      visibleIds.forEach((id) => allSelected ? next.delete(id) : next.add(id));
      return next;
    });
  }

  async function batchSetRole(role: MemberRole) {
    const targets = collaborators.filter((member) => selectedIds.has(member.userId));
    if (targets.length === 0) return;
    setSaving(true);
    try {
      await Promise.all(targets.map((member) =>
        api.updateNotebookMember(notebook.id, member.userId, { role }),
      ));
      toast.success(t("notebookPermissions.batchUpdated", { n: targets.length }));
      await reload();
    } catch (error: any) {
      toast.error(error?.message || t("notebookPermissions.batchUpdateFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function batchRemove() {
    const targets = collaborators.filter((member) => selectedIds.has(member.userId));
    if (targets.length === 0) return;
    if (!await confirm({
      title: t("notebookPermissions.batchRemoveTitle", { n: targets.length }),
      description: t("notebookPermissions.batchRemoveDesc"),
      danger: true,
    })) return;
    setSaving(true);
    try {
      await Promise.all(targets.map((member) => api.removeNotebookMember(notebook.id, member.userId)));
      toast.success(t("notebookPermissions.batchRemoved"));
      await reload();
    } catch (error: any) {
      toast.error(error?.message || t("notebookPermissions.batchRemoveFailed"));
    } finally {
      setSaving(false);
    }
  }

  function openTransfer() {
    if (!collaborators[0]) return;
    setTransferTargetId(collaborators[0].userId);
    setTransferOpen(true);
  }

  async function transferOwnership() {
    const target = collaborators.find((member) => member.userId === transferTargetId);
    if (!target) return;
    setSaving(true);
    try {
      const result = await notebookPermissionManagementApi.transferOwnership(notebook.id, target.userId);
      setTransferOpen(false);
      toast.success(t("notebookPermissions.ownerTransferred", { name: memberName(target) }));
      if (result.detachedFromParent) {
        toast.info(t("notebookPermissions.ownerRoot"));
      }
      await reload();
    } catch (error: any) {
      toast.error(error?.message || t("notebookPermissions.ownerTransferFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function saveInvite() {
    const maxUses = inviteMaxUses.trim() ? Number(inviteMaxUses) : null;
    if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1)) {
      toast.error(t("notebookPermissions.inviteCountInvalid"));
      return;
    }
    setSaving(true);
    try {
      const input = {
        role: inviteRole,
        maxUses,
        expiresAt: inviteExpiresAt ? localDateTimeInputToUtcIso(inviteExpiresAt) : null,
      };
      const next = invite
        ? await api.updateNotebookShareLink(notebook.id, input)
        : await api.createNotebookShareLink(notebook.id, input);
      applyInvite(next);
      toast.success(invite ? t("notebookPermissions.inviteSaved") : t("notebookPermissions.inviteEnabled"));
    } catch (error: any) {
      toast.error(error?.message || t("notebookPermissions.inviteSaveFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function rotateInvite() {
    if (!await confirm({ title: t("notebookPermissions.rotateInviteTitle"), description: t("notebookPermissions.rotateInviteDesc") })) return;
    applyInvite(await api.updateNotebookShareLink(notebook.id, { rotateToken: true }));
    toast.success(t("notebookPermissions.inviteRotated"));
  }

  async function resetInviteUses() {
    applyInvite(await api.updateNotebookShareLink(notebook.id, { resetUses: true }));
    toast.success(t("notebookPermissions.inviteUsesReset"));
  }

  async function revokeInvite() {
    if (!await confirm({
      title: t("notebookPermissions.revokeInviteTitle"),
      description: t("notebookPermissions.revokeInviteDesc"),
      danger: true,
    })) return;
    await api.deleteNotebookShareLink(notebook.id);
    applyInvite(null);
    toast.success(t("notebookPermissions.inviteRevoked"));
    await reload();
  }

  async function savePublication() {
    if (
      (publicationDraft.accessMode === "code" || publicationDraft.accessMode === "password") &&
      !publication?.hasSecret &&
      !publicationDraft.secret.trim()
    ) {
      toast.error(t("notebookPermissions.secretRequired"));
      return;
    }
    setSaving(true);
    try {
      const next = await withFolderUnlock(() => notebookPublicationApi.savePublication(notebook.id, {
        accessMode: publicationDraft.accessMode,
        permission: publicationDraft.permission,
        secret: publicationDraft.secret.trim() || undefined,
        expiresAt: publicationDraft.expiresAt
          ? localDateTimeInputToUtcIso(publicationDraft.expiresAt)
          : null,
        allowDownload: publicationDraft.allowDownload,
        allowComment: publicationDraft.allowComment,
        allowEdit: publicationDraft.allowEdit,
        allowReshare: publicationDraft.allowReshare,
      }));
      applyPublication(next);
      toast.success(t("notebookPermissions.publicationSaved"));
    } catch (error: any) {
      toast.error(error?.message || t("notebookPermissions.publicationSaveFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function revokePublication() {
    if (!await confirm({
      title: t("notebookPermissions.revokePublicationTitle"),
      description: t("notebookPermissions.revokePublicationDesc"),
      danger: true,
    })) return;
    await notebookPublicationApi.revokePublication(notebook.id);
    setPublication((current) => current ? { ...current, isActive: 0 } : current);
    setComments([]);
    toast.success(t("notebookPermissions.publicationRevoked"));
    await reload();
  }

  async function setPrivateScope() {
    if (scopeMode === "private") return;
    if (!await confirm({
      title: t("notebookPermissions.privateConfirmTitle"),
      description: t("notebookPermissions.privateConfirmDesc"),
    })) return;
    setSaving(true);
    try {
      if (invite) await api.deleteNotebookShareLink(notebook.id);
      if (publicationActive) await notebookPublicationApi.revokePublication(notebook.id);
      applyInvite(null);
      setPublication((current) => current ? { ...current, isActive: 0 } : null);
      toast.success(t("notebookPermissions.privateEnabled"));
      await reload();
    } catch (error: any) {
      toast.error(error?.message || t("notebookPermissions.scopeFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function loadComments() {
    if (!publicationActive) return setComments([]);
    try {
      setComments(await notebookPublicationApi.getManagedComments(notebook.id));
    } catch (error: any) {
      toast.error(error?.message || t("notebookPermissions.commentsLoadFailed"));
    }
  }

  async function moderateComment(
    comment: ManagedPublicationComment,
    input: { isResolved?: boolean; isHidden?: boolean },
  ) {
    await notebookPublicationApi.moderateComment(notebook.id, comment.id, input);
    await loadComments();
  }

  async function deleteComment(comment: ManagedPublicationComment) {
    if (!await confirm({ title: t("notebookPermissions.deleteCommentTitle"), description: t("notebookPermissions.irreversible"), danger: true })) return;
    await notebookPublicationApi.deleteManagedComment(notebook.id, comment.id);
    await loadComments();
  }

  async function addOverride() {
    if (!aclSelectedUser || saving) return;
    setSaving(true);
    try {
      await notebookPublicationApi.setPermissionOverride(notebook.id, aclSelectedUser.id, {
        permission: aclPermission,
        allowDownload: aclAllowDownload,
        allowReshare: aclAllowReshare,
      });
      setAclSelectedUser(null);
      toast.success(t("notebookPermissions.overrideAdded"));
      await reload();
    } catch (error: any) {
      toast.error(error?.message || t("notebookPermissions.overrideAddFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function updateOverride(entry: NotebookPermissionOverride, permission: NotebookDirectoryPermission) {
    try {
      await notebookPublicationApi.setPermissionOverride(notebook.id, entry.userId, {
        permission,
        allowDownload: bool(entry.allowDownload),
        allowReshare: bool(entry.allowReshare),
      });
      await reload();
    } catch (error: any) {
      toast.error(error?.message || t("notebookPermissions.updateFailed"));
    }
  }

  async function removeOverride(userId: string) {
    await notebookPublicationApi.removePermissionOverride(notebook.id, userId);
    await reload();
  }

  const headerTitle = view === "overview" ? t("notebookPermissions.title") : view === "scope" ? t("notebookPermissions.scope") : t("notebookPermissions.settings");

  return (
    <div
      className="nowen-perm-backdrop fixed inset-0 z-[100] flex items-end justify-center bg-black/45 backdrop-blur-sm sm:items-center sm:px-3 sm:py-5"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <MobileBackClose onBack={() => { if (transferOpen) setTransferOpen(false); else onClose(); }} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="notebook-share-dialog-title"
        className="nowen-perm-panel relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-app-border sm:max-h-[92vh] sm:max-w-[640px] sm:rounded-3xl"
      >
        <header className="nowen-perm-header flex items-center justify-between gap-3 px-5 pb-3 pt-5 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            {view !== "overview" ? (
              <button onClick={() => setView("overview")} className="nowen-perm-pill rounded-xl p-2 text-tx-secondary hover:bg-app-hover" aria-label={t("common.back")}>
                <ArrowLeft size={18} />
              </button>
            ) : (
              <div className="nowen-perm-emblem flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-accent-primary/10 text-lg text-accent-primary">
                {notebook.icon || <ShieldCheck size={19} />}
              </div>
            )}
            <div className="min-w-0">
              <h2 id="notebook-share-dialog-title" className="text-lg font-semibold text-tx-primary">{headerTitle}</h2>
              <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-tx-tertiary">
                <span className="truncate">{notebook.name}</span>
                <span className="shrink-0 rounded-full bg-app-hover px-1.5 py-px text-[10px]">{t("noteList.includeSubfolders")}</span>
              </p>
            </div>
          </div>
          <button onClick={onClose} className="nowen-perm-close rounded-full p-2 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary" aria-label={t("common.close")}>
            <X size={18} />
          </button>
        </header>

        <main className="min-h-0 flex-1 overflow-y-auto px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-6">
          {loading ? (
            <div className="py-24 text-center text-sm text-tx-tertiary">{t("notebookPermissions.loading")}</div>
          ) : view === "overview" ? (
            <div className="space-y-5 pt-1">
              <section>
                <h3 className="mb-2 text-xs font-medium text-tx-tertiary">{t("notebookPermissions.scope")}</h3>
                <div className="flex items-stretch gap-2">
                  <button onClick={() => setView("scope")} className="nowen-perm-card flex min-w-0 flex-1 items-center gap-3 rounded-2xl border border-app-border bg-app-hover/30 px-4 py-3 text-left">
                    <div className={cn("nowen-perm-tilt flex h-10 w-10 shrink-0 items-center justify-center rounded-xl", scopeTone)}>
                      {scopeMode === "private" ? <LockKeyhole size={18} /> : scopeMode === "invite" ? <Users size={18} /> : <ShieldCheck size={18} />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold text-tx-primary">{scopeTitle}</div>
                      <div className="mt-0.5 truncate text-xs text-tx-tertiary">{scopeDescription}</div>
                    </div>
                    <span className="hidden text-xs text-tx-tertiary sm:inline">{t("notebookPermissions.modify")}</span>
                    <ChevronRight size={16} className="nowen-perm-nudge shrink-0 text-tx-tertiary" />
                  </button>
                  {copyUrl && (
                    <button
                      onClick={() => copyLink(copyUrl, "overview")}
                      className={cn(
                        "nowen-perm-pill flex w-20 shrink-0 flex-col items-center justify-center gap-1 rounded-2xl text-xs font-medium",
                        copiedKey === "overview"
                          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          : "bg-accent-primary/10 text-accent-primary hover:bg-accent-primary/15",
                      )}
                    >
                      {copiedKey === "overview" ? (
                        <>
                          <Check size={17} className="nowen-perm-badge" />{t("common.copied")}
                        </>
                      ) : (
                        <>
                          <Link2 size={17} className="nowen-perm-tilt" />{t("notebookPermissions.copyLink")}
                        </>
                      )}
                    </button>
                  )}
                </div>
              </section>

              <section>
                <div className="mb-2 flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <h3 className="text-xs font-medium text-tx-tertiary">{t("notebookPermissions.allCollaborators")}</h3>
                    <span key={members.length} className="nowen-perm-badge rounded-full bg-accent-primary/10 px-1.5 font-mono text-[11px] tabular-nums text-accent-primary">{members.length}</span>
                  </div>
                  <button
                    onClick={() => {
                      setMemberSelectedUser(null);
                      setShowAddMember((current) => !current);
                    }}
                    aria-expanded={showAddMember}
                    className="nowen-perm-pill flex items-center gap-1 rounded-full bg-accent-primary px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-accent-primary/90"
                  >
                    <UserPlus size={14} className="nowen-perm-tilt" />{t("notebookPermissions.addCollaborator")}
                  </button>
                </div>

                {showAddMember && (
                  <div className="nowen-perm-drop mb-3 rounded-2xl border border-accent-primary/25 bg-accent-primary/[0.04] p-3">
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <div className="min-w-0 flex-1">
                        <UserPickerCombobox
                          value={memberSelectedUser}
                          onChange={setMemberSelectedUser}
                          disabledUserLabels={memberDisabledUserLabels}
                          placeholder={t("notebookPermissions.searchUser")}
                          autoFocus
                          idPrefix="notebook-member-user"
                        />
                      </div>
                      <select value={newMemberRole} onChange={(event) => setNewMemberRole(event.target.value as MemberRole)} className="h-10 rounded-xl border border-app-border bg-app-bg px-3 text-sm sm:w-28">
                        <option value="viewer">{t("notebookPermissions.canView")}</option>
                        <option value="editor">{t("notebookPermissions.canEdit")}</option>
                      </select>
                      <Button disabled={!memberSelectedUser || saving} onClick={() => void addMember()}>
                        {saving ? t("notebookPermissions.adding") : t("tasks.add")}
                      </Button>
                    </div>
                  </div>
                )}

                <div className="overflow-hidden rounded-2xl border border-app-border">
                  {owner && (
                    <div className="flex items-center gap-3 px-4 py-3">
                      <Avatar member={owner} />
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <span className="truncate text-sm font-medium text-tx-primary">{memberName(owner)}</span>
                        {owner.userId === me?.id && <span className="shrink-0 text-xs text-tx-tertiary">{t("notebookPermissions.myself")}</span>}
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                          <Crown size={11} />{t("notebookPermissions.owner")}
                        </span>
                      </div>
                      {canTransfer && (
                        <button onClick={openTransfer} className="shrink-0 text-xs font-medium text-tx-tertiary hover:text-accent-primary">{t("notebookPermissions.transferOwner")}</button>
                      )}
                    </div>
                  )}

                  {collaborators.length > 0 && (
                    <div className="flex h-10 items-center gap-3 border-t border-app-border bg-app-hover/25 px-4">
                      <input
                        type="checkbox"
                        checked={filteredCollaborators.length > 0 && filteredCollaborators.every((member) => selectedIds.has(member.userId))}
                        onChange={toggleVisibleMembers}
                        aria-label={t("notebookPermissions.selectAll")}
                      />
                      <span className="text-xs text-tx-secondary">{t("notebookPermissions.collaborators")}</span>
                      {collaborators.length >= 5 && (
                        <div className="ml-auto flex w-44 items-center gap-2 rounded-full bg-app-surface px-2.5 py-1">
                          <Search size={13} className="text-tx-tertiary" />
                          <input value={memberSearch} onChange={(event) => setMemberSearch(event.target.value)} placeholder={t("notebookPermissions.searchCollaborators")} className="min-w-0 flex-1 bg-transparent text-xs outline-none" />
                        </div>
                      )}
                    </div>
                  )}

                  {selectedIds.size > 0 && (
                    <div className="nowen-perm-drop flex flex-wrap items-center gap-2 border-t border-app-border bg-accent-primary/[0.05] px-4 py-2">
                      <span className="mr-auto text-xs text-tx-secondary">{t("notebookPermissions.selectedCount", { n: selectedIds.size })}</span>
                      <Button size="sm" variant="outline" disabled={saving} onClick={() => batchSetRole("viewer")}>{t("notebookPermissions.setViewer")}</Button>
                      <Button size="sm" variant="outline" disabled={saving} onClick={() => batchSetRole("editor")}>{t("notebookPermissions.setEditor")}</Button>
                      <Button size="sm" variant="outline" disabled={saving} className="text-red-500" onClick={batchRemove}>{t("workspaceMembers.remove")}</Button>
                    </div>
                  )}

                  {collaborators.length === 0 ? (
                    <div className="border-t border-app-border">
                      <PermissionEmptyScene
                        title={t("notebookPermissions.emptyTitle")}
                        hint={t("notebookPermissions.emptyHint")}
                      />
                    </div>
                  ) : filteredCollaborators.length === 0 ? (
                    <div className="border-t border-app-border px-4 py-8 text-center text-sm text-tx-tertiary">{t("notebookPermissions.noMatches")}</div>
                  ) : filteredCollaborators.map((member, index) => (
                    <div
                      key={member.userId}
                      className="nowen-perm-row flex items-center gap-3 border-t border-app-border px-4 py-2.5 hover:bg-app-hover/30"
                      style={{ animationDelay: `${Math.min(index, 10) * 30}ms` }}
                    >
                      <input type="checkbox" checked={selectedIds.has(member.userId)} onChange={() => toggleMember(member.userId)} aria-label={t("notebookPermissions.selectMember", { name: memberName(member) })} />
                      <Avatar member={member} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-tx-primary">{memberName(member)}</div>
                        <div className="mt-0.5 truncate text-[11px] text-tx-tertiary">{member.email || memberSource(member, t)}</div>
                      </div>
                      <select value={member.role} onChange={(event) => setMemberRole(member, event.target.value as MemberRole)} className="h-8 rounded-full border border-app-border bg-app-bg px-2.5 text-xs">
                        <option value="viewer">{t("notebookPermissions.canView")}</option>
                        <option value="editor">{t("notebookPermissions.canEdit")}</option>
                      </select>
                      <button onClick={() => removeMember(member)} className="rounded-full p-1.5 text-tx-tertiary hover:bg-red-500/10 hover:text-red-500" title={t("notebookPermissions.removeMember")} aria-label={t("notebookPermissions.removeNamed", { name: memberName(member) })}><Trash2 size={14} /></button>
                    </div>
                  ))}
                </div>
              </section>

              <button onClick={() => setView("permissions")} className="nowen-perm-card flex w-full items-center gap-2.5 rounded-xl border border-dashed border-app-border px-3.5 py-2.5 text-left">
                <Settings2 size={16} className="nowen-perm-tilt shrink-0 text-tx-tertiary" />
                <span className="shrink-0 text-sm text-tx-secondary">{t("notebookPermissions.settings")}</span>
                <span className="truncate text-xs text-tx-tertiary">{t("notebookPermissions.settingsSummary")}</span>
                <ChevronRight size={15} className="nowen-perm-nudge ml-auto shrink-0 text-tx-tertiary" />
              </button>
            </div>
          ) : view === "scope" ? (
            <div className="space-y-4">
              <section className={cn("nowen-perm-row rounded-2xl border p-4 transition-colors", scopeMode === "private" ? "border-accent-primary bg-accent-primary/[0.04]" : "border-app-border")}>
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-app-hover"><LockKeyhole size={19} /></div>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-semibold">{t("notebookPermissions.collaboratorsOnly")}</h3>
                    <p className="mt-1 text-xs text-tx-tertiary">{t("notebookPermissions.privateHint")}</p>
                  </div>
                  {scopeMode !== "private" && <Button size="sm" variant="outline" onClick={setPrivateScope} disabled={saving}>{t("notebookPermissions.setCurrentScope")}</Button>}
                </div>
              </section>

              <section className={cn("nowen-perm-row rounded-2xl border p-4 transition-colors", scopeMode === "invite" ? "border-accent-primary bg-accent-primary/[0.04]" : "border-app-border")}>
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-app-hover"><Users size={19} /></div>
                  <div><h3 className="text-sm font-semibold">{t("notebookPermissions.inviteScope")}</h3><p className="mt-1 text-xs text-tx-tertiary">{t("notebookPermissions.inviteHint")}</p></div>
                </div>
                <div className="mt-4 flex flex-wrap items-end gap-3">
                  <label className="min-w-[140px] flex-1 space-y-1">
                    <span className="text-xs text-tx-secondary">{t("notebookPermissions.joinPermission")}</span>
                    <select value={inviteRole} onChange={(event) => setInviteRole(event.target.value as MemberRole)} className="h-9 w-full rounded-xl border border-app-border bg-app-bg px-2.5 text-sm">
                      <option value="viewer">{t("notebookPermissions.canView")}</option>
                      <option value="editor">{t("notebookPermissions.canEdit")}</option>
                    </select>
                  </label>
                  <Button onClick={saveInvite} disabled={saving}>{invite ? t("notebookPermissions.saveInvite") : t("notebookPermissions.enableInvite")}</Button>
                </div>
                <details className="nowen-perm-details mt-3 rounded-xl border border-dashed border-app-border">
                  <summary className="flex cursor-pointer select-none items-center gap-1.5 px-3 py-2 text-xs text-tx-secondary hover:text-tx-primary">
                    <ChevronRight size={13} className="nowen-perm-caret text-tx-tertiary" />
                    {t("notebookPermissions.moreRestrictions")}
                    <span className="text-tx-tertiary">{t("notebookPermissions.inviteLimits")}</span>
                  </summary>
                  <div className="nowen-perm-drop grid gap-3 px-3 pb-3 sm:grid-cols-2">
                    <label className="space-y-1"><span className="text-xs text-tx-secondary">{t("notebookPermissions.maxMembers")}</span><Input type="number" min={1} value={inviteMaxUses} onChange={(event) => setInviteMaxUses(event.target.value)} placeholder={t("notebookPermissions.unlimited")} className="h-9" /></label>
                    <label className="space-y-1"><span className="text-xs text-tx-secondary">{t("notebookPermissions.expiresAt")}</span><Input type="datetime-local" value={inviteExpiresAt} onChange={(event) => setInviteExpiresAt(event.target.value)} className="h-9" /></label>
                  </div>
                </details>
                {invite && (
                  <div className="mt-3">
                    <div className="flex gap-2">
                      <Input readOnly value={inviteUrl} className="h-9 text-xs" />
                      <Button variant="outline" onClick={() => copyLink(inviteUrl, "invite")}>
                        {copiedKey === "invite" ? <Check size={14} className="mr-1 text-emerald-500" /> : <Copy size={14} className="mr-1" />}
                        {copiedKey === "invite" ? t("common.copied") : t("common.copy")}
                      </Button>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] text-tx-tertiary">{t("notebookPermissions.joined", { n: `${invite.useCount || 0}${invite.maxUses ? ` / ${invite.maxUses}` : ""}` })}</p>
                      <div className="flex flex-wrap gap-1.5">
                        <Button size="sm" variant="outline" onClick={resetInviteUses}><RotateCcw size={13} className="mr-1" />{t("shareUi.reset")}</Button>
                        <Button size="sm" variant="outline" onClick={rotateInvite}><RefreshCw size={13} className="mr-1" />{t("shareUi.replaceLink")}</Button>
                        <Button size="sm" variant="outline" className="text-red-500" onClick={revokeInvite}><Unlink size={13} className="mr-1" />{t("common.close")}</Button>
                      </div>
                    </div>
                  </div>
                )}
              </section>

              <section className={cn("nowen-perm-row rounded-2xl border p-4 transition-colors", scopeMode === "public" ? "border-accent-primary bg-accent-primary/[0.04]" : "border-app-border")}>
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-app-hover"><ShieldCheck size={19} /></div>
                  <div><h3 className="text-sm font-semibold">{t("notebookPermissions.publicScope")}</h3><p className="mt-1 text-xs text-tx-tertiary">{t("notebookPermissions.publicHint")}</p></div>
                </div>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1"><span className="text-xs text-tx-secondary">{t("notebookPermissions.accessMode")}</span><select value={publicationDraft.accessMode} onChange={(event) => setPublicationDraft((draft) => ({ ...draft, accessMode: event.target.value as NotebookPublicationAccessMode }))} className="h-10 w-full rounded-lg border border-app-border bg-app-bg px-3 text-sm"><option value="public">{t("notebookPermissions.publicAnybody")}</option><option value="link">{t("notebookPermissions.publicLinkOnly")}</option><option value="code">{t("notebookPermissions.accessCode")}</option><option value="password">{t("auditI18n.passwordProtected")}</option></select></label>
                  <label className="space-y-1"><span className="text-xs text-tx-secondary">{t("notebookPermissions.basePermission")}</span><select value={publicationDraft.permission} onChange={(event) => { const permission = event.target.value as NotebookPublicationPermission; setPublicationDraft((draft) => ({ ...draft, permission, allowComment: permission !== "read", allowEdit: permission === "write" })); }} className="h-10 w-full rounded-lg border border-app-border bg-app-bg px-3 text-sm"><option value="read">{t("notebookPermissions.canView")}</option><option value="comment">{t("notebookPermissions.canViewComment")}</option><option value="write">{t("shareUi.signedInCanEdit")}</option></select></label>
                </div>
                {(publicationDraft.accessMode === "code" || publicationDraft.accessMode === "password") && <label className="mt-3 block space-y-1"><span className="text-xs text-tx-secondary">{publicationDraft.accessMode === "code" ? t("notebookPermissions.accessCode") : t("auth.password")}</span><Input type={publicationDraft.accessMode === "password" ? "password" : "text"} value={publicationDraft.secret} onChange={(event) => setPublicationDraft((draft) => ({ ...draft, secret: event.target.value }))} placeholder={publication?.hasSecret ? t("notebookPermissions.keepSecret") : t("notebookPermissions.setSecret")} /></label>}
                <details className="nowen-perm-details mt-3 rounded-xl border border-dashed border-app-border">
                  <summary className="flex cursor-pointer select-none items-center gap-1.5 px-3 py-2 text-xs text-tx-secondary hover:text-tx-primary">
                    <ChevronRight size={13} className="nowen-perm-caret text-tx-tertiary" />
                    {t("notebookPermissions.moreOptions")}
                    <span className="text-tx-tertiary">{t("notebookPermissions.extraSettings")}</span>
                  </summary>
                  <div className="nowen-perm-drop space-y-3 px-3 pb-3">
                    <label className="block space-y-1"><span className="text-xs text-tx-secondary">{t("notebookPermissions.expiresAt")}</span><Input type="datetime-local" value={publicationDraft.expiresAt} onChange={(event) => setPublicationDraft((draft) => ({ ...draft, expiresAt: event.target.value }))} /></label>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <CapabilityToggle checked={publicationDraft.allowDownload} label={t("notebookPermissions.allowAttachmentDownload")} onChange={(checked) => setPublicationDraft((draft) => ({ ...draft, allowDownload: checked }))} />
                      <CapabilityToggle checked={publicationDraft.allowComment} label={t("notebookPermissions.allowGuestComment")} onChange={(checked) => setPublicationDraft((draft) => ({ ...draft, allowComment: checked }))} />
                      <CapabilityToggle checked={publicationDraft.allowEdit} disabled={publicationDraft.permission !== "write"} label={t("notebookPermissions.allowSignedInEdit")} onChange={(checked) => setPublicationDraft((draft) => ({ ...draft, allowEdit: checked }))} />
                      <CapabilityToggle checked={publicationDraft.allowReshare} label={t("notebookPermissions.allowReshare")} onChange={(checked) => setPublicationDraft((draft) => ({ ...draft, allowReshare: checked }))} />
                    </div>
                  </div>
                </details>
                {publicationUrl && (
                  <div className="mt-3 flex gap-2">
                    <Input readOnly value={publicationUrl} className="text-xs" />
                    <Button variant="outline" onClick={() => copyLink(publicationUrl, "public")}>
                      {copiedKey === "public" ? <Check size={14} className="mr-1 text-emerald-500" /> : <Copy size={14} className="mr-1" />}
                      {copiedKey === "public" ? t("common.copied") : t("common.copy")}
                    </Button>
                  </div>
                )}
                <div className="mt-4 flex justify-end gap-2">{publicationActive && <Button variant="outline" className="text-red-500" onClick={revokePublication}>{t("notebookPermissions.disablePublication")}</Button>}<Button onClick={savePublication} disabled={saving}>{publicationActive ? t("notebookPermissions.savePublication") : t("notebookPermissions.enablePublication")}</Button></div>
              </section>

              {publicationActive && (
                <section>
                  <div className="mb-2 flex items-center justify-between"><div className="flex items-center gap-2 text-sm font-semibold"><MessageCircle size={15} />{t("notebookPermissions.manageComments")}</div><Button size="sm" variant="ghost" onClick={loadComments}><RefreshCw size={13} /></Button></div>
                  <div className="divide-y divide-app-border overflow-hidden rounded-xl border border-app-border">
                    {comments.length === 0 ? <div className="p-6 text-center text-sm text-tx-tertiary">{t("notebookPermissions.loadComments")}</div> : comments.map((comment) => (
                      <div key={comment.id} className={cn("p-3", bool(comment.isHidden) && "opacity-60")}>
                        <div className="flex items-center justify-between gap-3"><div className="text-xs font-medium">{comment.nickname} · {comment.noteTitle}</div><div className="text-[10px] text-tx-tertiary">{formatAppDateTime(comment.createdAt)}</div></div>
                        <p className="mt-1 whitespace-pre-wrap text-sm">{comment.content}</p>
                        <div className="mt-2 flex gap-2"><Button size="sm" variant="outline" onClick={() => moderateComment(comment, { isResolved: !bool(comment.isResolved) })}>{bool(comment.isResolved) ? t("notebookPermissions.unresolve") : t("notebookPermissions.resolve")}</Button><Button size="sm" variant="outline" onClick={() => moderateComment(comment, { isHidden: !bool(comment.isHidden) })}>{bool(comment.isHidden) ? t("notebookPermissions.showComment") : t("workspaceLayout.rail.hidden")}</Button><Button size="sm" variant="outline" className="text-red-500" onClick={() => deleteComment(comment)}><Trash2 size={13} /></Button></div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          ) : (
            <div className="space-y-5">
              <section className="rounded-xl border border-app-border bg-app-hover/20 p-4">
                <div className="flex items-start gap-3"><AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-500" /><div><h3 className="text-sm font-semibold">{t("notebookPermissions.inheritanceTitle")}</h3><p className="mt-1 text-xs leading-5 text-tx-tertiary">{t("notebookPermissions.inheritanceDesc")} {inheritsFromParent ? t("notebookPermissions.inheritsParent") : t("notebookPermissions.inheritanceRoot")}</p></div></div>
              </section>
              <section>
                <div className="grid gap-2 sm:grid-cols-[140px_1fr_auto]">
                  <select value={aclPermission} onChange={(event) => setAclPermission(event.target.value as NotebookDirectoryPermission)} className="h-10 rounded-lg border border-app-border bg-app-bg px-2 text-sm">
                    <option value="none">{t("notebookPermissions.invisible")}</option>
                    <option value="read">{t("notebookPermissions.canView")}</option>
                    <option value="comment">{t("shareUi.canComment")}</option>
                    <option value="write">{t("notebookPermissions.canEdit")}</option>
                    <option value="manage">{t("notebookPermissions.canManage")}</option>
                  </select>
                  <UserPickerCombobox
                    value={aclSelectedUser}
                    onChange={setAclSelectedUser}
                    disabledUserLabels={aclDisabledUserLabels}
                    placeholder={t("notebookPermissions.searchOverride")}
                    idPrefix="notebook-acl-user"
                  />
                  <Button disabled={!aclSelectedUser || saving} onClick={() => void addOverride()}>
                    {saving ? t("notebookPermissions.adding") : t("tasks.add")}
                  </Button>
                </div>
                <div className="mt-2 flex gap-4 text-xs"><label className="flex items-center gap-1.5"><input type="checkbox" checked={aclAllowDownload} onChange={(event) => setAclAllowDownload(event.target.checked)} />{t("notebookPermissions.allowDownload")}</label><label className="flex items-center gap-1.5"><input type="checkbox" checked={aclAllowReshare} onChange={(event) => setAclAllowReshare(event.target.checked)} />{t("notebookPermissions.allowReshare")}</label></div>
              </section>
              <section>
                <div className="mb-2 text-sm font-semibold">{t("notebookPermissions.overrideRules")}</div>
                <div className="divide-y divide-app-border overflow-hidden rounded-xl border border-app-border">
                  {overrides.length === 0 ? <div className="p-8 text-center text-sm text-tx-tertiary">{t("notebookPermissions.noOverrides")}</div> : overrides.map((entry) => (
                    <div key={entry.userId} className="flex items-center gap-3 px-3 py-3"><div className="min-w-0 flex-1"><div className="truncate text-sm">{entry.displayName || entry.username}</div><div className="text-[11px] text-tx-tertiary">{bool(entry.allowDownload) ? t("notebookPermissions.canDownload") : t("notebookPermissions.cannotDownload")} · {bool(entry.allowReshare) ? t("notebookPermissions.canReshare") : t("notebookPermissions.cannotReshare")}</div></div><select value={entry.permission} onChange={(event) => updateOverride(entry, event.target.value as NotebookDirectoryPermission)} className="h-8 rounded border border-app-border bg-app-bg px-2 text-xs"><option value="none">{t("notebookPermissions.invisible")}</option><option value="read">{t("notebookPermissions.canView")}</option><option value="comment">{t("shareUi.canComment")}</option><option value="write">{t("notebookPermissions.canEdit")}</option><option value="manage">{t("notebookPermissions.canManage")}</option></select><button onClick={() => removeOverride(entry.userId)} className="rounded p-1.5 text-red-500 hover:bg-red-500/10"><Trash2 size={14} /></button></div>
                  ))}
                </div>
              </section>
            </div>
          )}
        </main>

        {transferOpen && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/45 px-5 backdrop-blur-sm">
            <div className="w-full max-w-md rounded-2xl border border-app-border bg-app-surface p-5 shadow-2xl">
              <div className="flex items-start gap-3"><div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-600"><Crown size={20} /></div><div><h3 className="text-base font-semibold">{t("notebookPermissions.transferOwner")}</h3><p className="mt-1 text-xs leading-5 text-tx-tertiary">{t("notebookPermissions.transferOwnerDesc")}</p></div></div>
              <label className="mt-4 block space-y-1.5"><span className="text-xs text-tx-secondary">{t("notebookPermissions.transferRecipient")}</span><select value={transferTargetId} onChange={(event) => setTransferTargetId(event.target.value)} className="h-10 w-full rounded-lg border border-app-border bg-app-bg px-3 text-sm">{collaborators.map((member) => <option key={member.userId} value={member.userId}>{memberName(member)}</option>)}</select></label>
              <div className="mt-5 flex justify-end gap-2"><Button variant="outline" onClick={() => setTransferOpen(false)} disabled={saving}>{t("common.cancel")}</Button><Button onClick={transferOwnership} disabled={!transferTargetId || saving} className="bg-amber-600 hover:bg-amber-700">{saving ? t("notebookPermissions.transferring") : t("notebookPermissions.confirmTransfer")}</Button></div>
            </div>
          </div>
        )}
      </div>
      {folderUnlockDialog}
    </div>
  );
}
