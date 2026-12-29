/**
 * MembersPanel - 工作区成员与邀请管理面板（Phase 1）
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { Copy, Trash2, Plus, ChevronDown, UserPlus, Link2, Crown, Search, Loader2, Users, Activity, RefreshCw, X, Download } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, getBaseUrl } from "@/lib/api";
import { getToken } from "@/lib/api/client";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { formatAppDate, formatAppDateTime } from "@/lib/dateTime";
import {
  Workspace,
  WorkspaceMember,
  WorkspaceInvite,
  WorkspaceGroup,
  WorkspaceActivityCategory,
  WorkspaceActivityItem,
  WorkspaceActivityFilters,
  WorkspaceRole,
  WorkspaceFeatures,
  WORKSPACE_FEATURE_META,
  type UserPublicInfo,
} from "@/types";
import { Modal } from "@/components/WorkspaceSwitcher";
import WorkspaceTeamOverview from "@/components/WorkspaceTeamOverview";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { confirm as confirmDialog } from "@/components/ui/confirm";

const ROLE_BADGE_CLASS: Record<WorkspaceRole, string> = {
  owner: "bg-amber-500/20 text-amber-600 dark:text-amber-400",
  admin: "bg-purple-500/20 text-purple-600 dark:text-purple-400",
  editor: "bg-blue-500/20 text-blue-600 dark:text-blue-400",
  commenter: "bg-green-500/20 text-green-600 dark:text-green-400",
  viewer: "bg-slate-500/20 text-slate-600 dark:text-slate-400",
};

const ACTIVITY_CATEGORY_META: Record<
  Exclude<WorkspaceActivityCategory, "all">,
  { label: string; badgeClass: string }
> = {
  docs: { label: "docs", badgeClass: "bg-blue-500/15 text-blue-600 dark:text-blue-400" },
  issues: { label: "issues", badgeClass: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" },
  members: { label: "members", badgeClass: "bg-purple-500/15 text-purple-600 dark:text-purple-400" },
  permissions: { label: "permissions", badgeClass: "bg-amber-500/15 text-amber-600 dark:text-amber-400" },
};

type TeamTab = "overview" | "members" | "groups" | "activity" | "invites" | "features";
const MEMBER_PAGE_SIZE = 20;
const filterPrefix = "workspaceMembers.panel.memberFilter";
const activityFilterPrefix = "workspaceMembers.panel.activityFilter";

function nextUtcDay(date: string): string | undefined {
  if (!date) return undefined;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime())) return undefined;
  parsed.setUTCDate(parsed.getUTCDate() + 1);
  return parsed.toISOString().slice(0, 10);
}

interface Props {
  workspaceId: string;
  onClose: () => void;
  initialTab?: "overview" | "members";
}

export default function MembersPanel(props: Props) {
  // Scope changes remount the panel: never retain the previous team's records/focus.
  return <MembersPanelContent key={props.workspaceId} {...props} />;
}

function MembersPanelContent({ workspaceId, onClose, initialTab = "members" }: Props) {
  const { t, i18n } = useTranslation();
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [invites, setInvites] = useState<WorkspaceInvite[]>([]);
  const [groups, setGroups] = useState<WorkspaceGroup[]>([]);
  const [features, setFeatures] = useState<WorkspaceFeatures | null>(null);
  const [tab, setTab] = useState<TeamTab>(initialTab);
  const [groupsAvailable, setGroupsAvailable] = useState(false);
  const [memberQuery, setMemberQuery] = useState("");
  const [memberRoleFilter, setMemberRoleFilter] = useState<WorkspaceRole | "all">("all");
  const [memberGroupFilter, setMemberGroupFilter] = useState("all");
  const [memberPage, setMemberPage] = useState(1);
  const [loadFailed, setLoadFailed] = useState(false);
  const loadRevision = useRef(0);
  const activityRevision = useRef(0);
  const rolesUpdating = useRef(new Set<string>());
  const [loading, setLoading] = useState(true);
  const [showCreateInvite, setShowCreateInvite] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string>("");
  const [showAddMember, setShowAddMember] = useState(false);
  const [userQuery, setUserQuery] = useState("");
  const [userCandidates, setUserCandidates] = useState<UserPublicInfo[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [addRole, setAddRole] = useState<WorkspaceRole>("editor");
  const [addingUserId, setAddingUserId] = useState<string | null>(null);

  // P2：用户组状态
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupDesc, setNewGroupDesc] = useState("");
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [groupMemberDraft, setGroupMemberDraft] = useState<Record<string, string>>({});
  const [busyGroupId, setBusyGroupId] = useState<string | null>(null);

  // P2：空间动态流状态
  const [activityCategory, setActivityCategory] = useState<WorkspaceActivityCategory>("all");
  const [activityItems, setActivityItems] = useState<WorkspaceActivityItem[]>([]);
  const [activityActors, setActivityActors] = useState<Record<string, string>>({});
  const [canViewPermissions, setCanViewPermissions] = useState(false);
  const [activityLoading, setActivityLoading] = useState(false);
  const [auditExportAvailable, setAuditExportAvailable] = useState(false);
  const [auditExporting, setAuditExporting] = useState(false);
  const [activityFailed, setActivityFailed] = useState(false);
  const [activityActor, setActivityActor] = useState("");
  const [activitySince, setActivitySince] = useState("");
  const [activityThrough, setActivityThrough] = useState("");
  const [activityNextOffset, setActivityNextOffset] = useState<number | null>(null);
  const [advancedActivity, setAdvancedActivity] = useState(false);
  const dateRangeInvalid = Boolean(activitySince && activityThrough && activitySince > activityThrough);

  const locale = i18n.resolvedLanguage || i18n.language;
  const isManager = workspace?.role === "owner" || workspace?.role === "admin";
  // 功能开关与管理员治理：按后端约束，仅 owner 可改；admin 可见但受同级保护约束。
  const isOwner = workspace?.role === "owner";

  const groupedUsers = useMemo(() => {
    const ids = new Set<string>();
    for (const group of groups) for (const member of group.members) ids.add(member.userId);
    return ids;
  }, [groups]);
  const filteredMembers = useMemo(() => {
    const query = memberQuery.trim().normalize("NFKC").toLowerCase();
    const selected = groups.find((group) => `group:${group.id}` === memberGroupFilter);
    const selectedUsers = new Set(selected?.members.map((member) => member.userId) ?? []);
    return members.filter((member) => {
      if (memberRoleFilter !== "all" && member.role !== memberRoleFilter) return false;
      if (groupsAvailable && memberGroupFilter === "ungrouped" && groupedUsers.has(member.userId)) return false;
      if (groupsAvailable && memberGroupFilter.startsWith("group:") && !selectedUsers.has(member.userId)) return false;
      return !query || [member.username, member.email].some((value) =>
        value?.normalize("NFKC").toLowerCase().includes(query));
    });
  }, [members, groups, groupedUsers, groupsAvailable, memberQuery, memberRoleFilter, memberGroupFilter]);
  const pageCount = Math.max(1, Math.ceil(filteredMembers.length / MEMBER_PAGE_SIZE));
  const visiblePage = Math.min(memberPage, pageCount);
  const visibleMembers = filteredMembers.slice((visiblePage - 1) * MEMBER_PAGE_SIZE, visiblePage * MEMBER_PAGE_SIZE);

  useEffect(() => {
    if (!groupsAvailable || (memberGroupFilter.startsWith("group:") &&
      !groups.some((group) => `group:${group.id}` === memberGroupFilter))) {
      setMemberGroupFilter("all");
      setMemberPage(1);
    }
  }, [groups, groupsAvailable, memberGroupFilter]);

  const loadAll = async () => {
    const revision = ++loadRevision.current;
    const isCurrent = () => revision === loadRevision.current;
    setLoading(true);
    setLoadFailed(false);
    try {
      const [ws, mem, me, grp] = await Promise.all([
        api.getWorkspace(workspaceId),
        api.getWorkspaceMembers(workspaceId),
        api.getMe().catch(() => null),
        api.getWorkspaceGroups(workspaceId).catch(() => null),
      ]);
      if (!isCurrent()) return;
      if (ws.id !== workspaceId) throw new Error("WORKSPACE_SCOPE_MISMATCH");
      setWorkspace(ws);
      setMembers(mem.filter((member) => member.workspaceId === workspaceId));
      setGroups((grp ?? []).filter((group) => group.workspaceId === workspaceId));
      setGroupsAvailable(grp !== null);
      setCurrentUserId(me?.id ?? "");
      setInvites([]);
      setFeatures(null);
      // All authorized roles can read module visibility. Only the owner can change it.
      const featureResult = await api.getWorkspaceFeatures(workspaceId).catch(() => null);
      if (!isCurrent()) return;
      setFeatures(featureResult);
      // 只有管理员才能看邀请码
      if (ws.role === "owner" || ws.role === "admin") {
        try {
          const inv = await api.getWorkspaceInvites(workspaceId);
          if (isCurrent()) setInvites(inv);
        } catch {
          // 不阻断成员管理
        }
      }
    } catch (e: any) {
      if (isCurrent()) {
        setWorkspace(null);
        setMembers([]);
        setGroups([]);
        setGroupsAvailable(false);
        setFeatures(null);
        setInvites([]);
        setCurrentUserId("");
        setLoadFailed(true);
        toast.error(t("workspaceMembers.loadFailed"));
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  };

  const exportActivity = async () => {
    if (!isManager || !auditExportAvailable || auditExporting || dateRangeInvalid) return;
    const revision = activityRevision.current;
    const scope = getOfflineQueueStorageKey();
    const base = getBaseUrl();
    const token = getToken();
    const isCurrent = () => revision === activityRevision.current && scope === getOfflineQueueStorageKey()
      && base === getBaseUrl() && token === getToken();
    setAuditExporting(true);
    try {
      const result = await api.exportWorkspaceActivity(workspaceId, activityCategory, {
        actorId: activityActor || undefined, since: activitySince || undefined,
        until: nextUtcDay(activityThrough),
      });
      if (!isCurrent()) return;
      if (typeof result.csv !== "string") throw new Error("WORKSPACE_AUDIT_EXPORT_UNAVAILABLE");
      const { saveGeneratedFile } = await import("@/lib/generatedFileDownload");
      if (!isCurrent()) return;
      const saved = await saveGeneratedFile(new Blob([result.csv], { type: "text/csv;charset=utf-8" }), "workspace-audit.csv");
      if (saved === true && isCurrent()) toast.success(t(`${activityFilterPrefix}.exportSuccess`));
    } catch (error) {
      if (isCurrent()) toast.error(t(`${activityFilterPrefix}.${(error as {code?: string})?.code === "WORKSPACE_AUDIT_EXPORT_LIMIT" ? "exportLimit" : "exportFailed"}`));
    } finally {
      setAuditExporting(false);
    }
  };

  const loadActivity = async (category: WorkspaceActivityCategory = activityCategory, offset?: number) => {
    const revision = ++activityRevision.current;
    const profile = getOfflineQueueStorageKey();
    const base = getBaseUrl();
    const token = getToken();
    const isCurrent = () => revision === activityRevision.current && profile === getOfflineQueueStorageKey()
      && base === getBaseUrl() && token === getToken();
    const append = offset !== undefined && offset > 0;
    if (!append) {
      setActivityItems([]);
      setActivityNextOffset(null);
    }
    setActivityFailed(false);
    if (dateRangeInvalid) { setActivityLoading(false); return; }
    setActivityLoading(true);
    try {
      const filter: WorkspaceActivityFilters = {
        ...(append ? { offset } : {}),
        ...(activityActor ? { actorId: activityActor } : {}),
        ...(activitySince ? { since: activitySince } : {}),
        ...(activityThrough ? { until: nextUtcDay(activityThrough) } : {}),
      };
      const res = Object.keys(filter).length
        ? await api.getWorkspaceActivity(workspaceId, category, 40, filter)
        : await api.getWorkspaceActivity(workspaceId, category, 40);
      if (isCurrent()) {
        const supportsFilters = typeof res.hasMore === "boolean";
        setAdvancedActivity(supportsFilters);
        if (!supportsFilters && Object.keys(filter).length) {
          // Server may have changed to an older version; don't present ignored filters as applied.
          setActivityItems([]);
          setActivityNextOffset(null);
          setActivityActor(""); setActivitySince(""); setActivityThrough("");
          return;
        }
        setActivityItems((previous) => append
          ? [...new Map([...previous, ...(res.items || [])].map((item) => [item.id, item])).values()]
          : res.items || []);
        // Actors are taken only from records that passed the server's visibility
        // check; retain discovered former members when narrowing the filter.
        setActivityActors(previous => {
          const next = { ...previous };
          for (const item of res.items || []) if (item.actorId) next[item.actorId] = item.actorName;
          return next;
        });
        setActivityNextOffset(res.hasMore && typeof res.nextOffset === "number" && res.nextOffset > (offset ?? 0) ? res.nextOffset : null);
        setCanViewPermissions(Boolean(res.canViewPermissions));
        setAuditExportAvailable(res.canExport === true);
      }
    } catch {
      if (isCurrent()) {
        if (!append) { setActivityItems([]); setCanViewPermissions(false); setAuditExportAvailable(false); }
        setActivityFailed(true);
        toast.error(t("workspaceMembers.panel.activityFailed"));
      }
    } finally {
      if (isCurrent()) setActivityLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
    return () => { loadRevision.current += 1; activityRevision.current += 1; };
  }, [workspaceId]);

  useEffect(() => {
    if (tab !== "activity") return;
    void loadActivity(activityCategory);
  }, [tab, activityCategory, workspaceId, activityActor, activitySince, activityThrough]);

  // 站内搜索候选用户（自动过滤已在工作区中的成员）
  useEffect(() => {
    if (!showAddMember) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setSearchingUsers(true);
      api
        .searchUsers(userQuery.trim() || undefined)
        .then((users) => {
          if (cancelled) return;
          const existingIds = new Set(members.map((m) => m.userId));
          setUserCandidates(users.filter((u) => !existingIds.has(u.id)));
        })
        .catch(() => {
          if (!cancelled) setUserCandidates([]);
        })
        .finally(() => {
          if (!cancelled) setSearchingUsers(false);
        });
    }, userQuery.trim() ? 220 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [showAddMember, userQuery, members]);

  const handleAddMember = async (user: UserPublicInfo) => {
    setAddingUserId(user.id);
    try {
      await api.addWorkspaceMember(workspaceId, { userId: user.id, role: addRole });
      toast.success(t("workspaceMembers.panel.memberAdded", { username: user.displayName || user.username }));
      setUserQuery("");
      await loadAll();
    } catch (e: any) {
      toast.error(e.message || t("workspaceMembers.panel.memberAddFailed"));
    } finally {
      setAddingUserId(null);
    }
  };

  const handleTransferOwner = async (target: WorkspaceMember) => {
    const ok = await confirmDialog({
      title: t("workspaceMembers.panel.transferTitle", { username: target.username }),
      description: t("workspaceMembers.panel.transferDesc"),
      confirmText: t("workspaceMembers.panel.transferConfirm"),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.transferWorkspaceOwner(workspaceId, target.userId);
      toast.success(t("workspaceMembers.panel.transferSuccess", { username: target.username }));
      await loadAll();
    } catch (e: any) {
      toast.error(e.message || t("workspaceMembers.panel.transferFailed"));
    }
  };

  const handleRoleChange = async (userId: string, role: WorkspaceRole) => {
    const target = members.find((member) => member.userId === userId);
    if (!target || target.role === role || target.userId === currentUserId || target.role === "owner" ||
      !isManager || (!isOwner && (target.role === "admin" || role === "admin")) ||
      rolesUpdating.current.has(userId)) return;
    const revision = loadRevision.current;
    rolesUpdating.current.add(userId);
    try {
      const ok = await confirmDialog({
        title: t(`${filterPrefix}.confirmRole`, { name: target.username }),
        description: t(`${filterPrefix}.roleChange`, {
          before: t(`workspaceMembers.roles.${target.role}`),
          after: t(`workspaceMembers.roles.${role}`),
        }),
        confirmText: t(`${filterPrefix}.confirm`),
      });
      if (!ok || revision !== loadRevision.current) return;
      await api.updateWorkspaceMember(workspaceId, userId, role);
      toast.success(t("workspaceMembers.roleUpdated"));
      void loadAll();
    } catch (e: any) {
      toast.error(e.message || t("workspaceMembers.updateFailed"));
    } finally {
      rolesUpdating.current.delete(userId);
    }
  };

  const handleRemove = async (userId: string, username: string) => {
    const ok = await confirmDialog({
      title: t("workspaceMembers.removeConfirm", { username }),
      confirmText: t("workspaceMembers.remove"),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.removeWorkspaceMember(workspaceId, userId);
      toast.success(t("workspaceMembers.removed"));
      loadAll();
    } catch (e: any) {
      toast.error(e.message || t("workspaceMembers.removeFailed"));
    }
  };

  const handleDeleteInvite = async (inviteId: string) => {
    const ok = await confirmDialog({
      title: t("workspaceMembers.revokeInviteConfirm"),
      confirmText: t("workspaceMembers.revoke"),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteWorkspaceInvite(workspaceId, inviteId);
      toast.success(t("workspaceMembers.inviteRevoked"));
      loadAll();
    } catch (e) {
      toast.error((e instanceof Error && e.message) || t("workspaceMembers.actionFailed"));
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newGroupName.trim();
    if (!name || creatingGroup) return;
    setCreatingGroup(true);
    try {
      await api.createWorkspaceGroup(workspaceId, {
        name,
        description: newGroupDesc.trim() || undefined,
      });
      setNewGroupName("");
      setNewGroupDesc("");
      toast.success(t("workspaceMembers.panel.groupCreated", { name }));
      const next = await api.getWorkspaceGroups(workspaceId);
      setGroups(next);
    } catch (err) {
      toast.error((err instanceof Error && err.message) || t("workspaceMembers.panel.groupCreateFailed"));
    } finally {
      setCreatingGroup(false);
    }
  };

  const handleDeleteGroup = async (group: WorkspaceGroup) => {
    const ok = await confirmDialog({
      title: t("workspaceMembers.panel.deleteGroupTitle", { name: group.name }),
      description: t("workspaceMembers.panel.deleteGroupDesc"),
      confirmText: t("workspaceMembers.panel.deleteGroup"),
      danger: true,
    });
    if (!ok) return;
    setBusyGroupId(group.id);
    try {
      await api.deleteWorkspaceGroup(workspaceId, group.id);
      toast.success(t("workspaceMembers.panel.groupDeleted", { name: group.name }));
      setGroups((prev) => prev.filter((g) => g.id !== group.id));
    } catch (err) {
      toast.error((err instanceof Error && err.message) || t("workspaceMembers.panel.groupDeleteFailed"));
    } finally {
      setBusyGroupId(null);
    }
  };

  const handleAddGroupMember = async (group: WorkspaceGroup) => {
    const targetUserId = groupMemberDraft[group.id];
    if (!targetUserId || busyGroupId) return;
    setBusyGroupId(group.id);
    try {
      await api.addWorkspaceGroupMember(workspaceId, group.id, targetUserId);
      setGroupMemberDraft((prev) => ({ ...prev, [group.id]: "" }));
      const next = await api.getWorkspaceGroups(workspaceId);
      setGroups(next);
      toast.success(t("workspaceMembers.panel.groupJoined", { name: group.name }));
    } catch (err) {
      toast.error((err instanceof Error && err.message) || t("workspaceMembers.panel.groupAddFailed"));
    } finally {
      setBusyGroupId(null);
    }
  };

  const handleRemoveGroupMember = async (group: WorkspaceGroup, userId: string, label: string) => {
    if (busyGroupId) return;
    setBusyGroupId(group.id);
    try {
      await api.removeWorkspaceGroupMember(workspaceId, group.id, userId);
      const next = await api.getWorkspaceGroups(workspaceId);
      setGroups(next);
      toast.success(t("workspaceMembers.panel.groupRemoved", { label, name: group.name }));
    } catch (err) {
      toast.error((err instanceof Error && err.message) || t("workspaceMembers.panel.groupRemoveFailed"));
    } finally {
      setBusyGroupId(null);
    }
  };

  // 功能开关：乐观更新 + 失败回滚。
  //   - owner 勾选时立即本地生效（侧边栏通过事件广播同步）
  //   - 后端失败则回滚 UI 并 toast
  //   - 广播自定义事件 'nowen:workspace-features-changed'，由侧边栏/路由守卫订阅
  const handleToggleFeature = async (key: keyof WorkspaceFeatures, value: boolean) => {
    if (!features || !isOwner) return;
    const prev = features;
    const next: WorkspaceFeatures = { ...features, [key]: value };
    setFeatures(next);
    try {
      const saved = await api.updateWorkspaceFeatures(workspaceId, { [key]: value });
      setFeatures(saved);
      window.dispatchEvent(
        new CustomEvent("nowen:workspace-features-changed", {
          detail: { workspaceId, features: saved },
        }),
      );
    } catch (e) {
      setFeatures(prev);
      toast.error((e instanceof Error && e.message) || t("workspaceMembers.saveFailed"));
    }
  };

  return (
    <Modal
      title={workspace ? `${workspace.icon} ${workspace.name}` : t("workspaceMembers.workspace")}
      onClose={onClose}
      widthClass="max-w-2xl"
      heightClass="h-[80vh]"
    >
      {loading ? (
        <div className="py-8 text-center text-muted-foreground">{t("workspaceMembers.loading")}</div>
      ) : loadFailed || !workspace ? (
        <div className="py-8 text-center space-y-3">
          <p role="alert" className="text-sm text-destructive">{t("workspaceMembers.loadFailed")}</p>
          <Button type="button" variant="outline" onClick={() => void loadAll()}>{t("workspaceMembers.panel.teamOverview.refresh")}</Button>
        </div>
      ) : (
        <div className="flex flex-col h-full min-h-0">
          <div className="flex flex-wrap gap-1 mb-4 border-b border-border shrink-0" role="tablist" aria-label={t("workspaceMembers.panel.tabList")}>
            <TabBtn active={tab === "overview"} onClick={() => setTab("overview")}>
              {t("workspaceMembers.panel.teamOverview.title")}
            </TabBtn>
            <TabBtn active={tab === "members"} onClick={() => setTab("members")}>
              {t("workspaceMembers.membersCount", { count: members.length })}
            </TabBtn>
            <TabBtn active={tab === "groups"} onClick={() => setTab("groups")}>
              {t("workspaceMembers.panel.groupCount", { count: groups.length })}
            </TabBtn>
            <TabBtn active={tab === "activity"} onClick={() => setTab("activity")}>
              {t("workspaceMembers.panel.activity")}
            </TabBtn>
            {isManager && (
              <TabBtn active={tab === "invites"} onClick={() => setTab("invites")}>
                {t("workspaceMembers.invitesCount", { count: invites.length })}
              </TabBtn>
            )}
            {isManager && (
              <TabBtn active={tab === "features"} onClick={() => setTab("features")}>
                {t("workspaceMembers.featureModules")}
              </TabBtn>
            )}
          </div>

          {tab === "overview" && <WorkspaceTeamOverview workspace={workspace} features={features} currentUserId={currentUserId}
            memberCount={members.length} groupCount={groupsAvailable ? groups.length : undefined} onClose={onClose} />}

          {tab === "members" && (
            <div className="flex flex-col flex-1 min-h-0 space-y-2">
              {isManager && (
                <div className="shrink-0 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      {t("workspaceMembers.panel.addHelp")}
                    </span>
                    <Button
                      size="sm"
                      variant={showAddMember ? "outline" : "default"}
                      onClick={() => setShowAddMember((prev) => !prev)}
                      aria-expanded={showAddMember}
                    >
                      <UserPlus className="w-4 h-4 mr-1" />
                      {showAddMember ? t("workspaceMembers.panel.collapseAdd") : t("workspaceMembers.panel.addMember")}
                    </Button>
                  </div>

                  {showAddMember && (
                    <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="relative flex-1 min-w-[180px]">
                          <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                          <Input
                            value={userQuery}
                            onChange={(e) => setUserQuery(e.target.value)}
                            placeholder={t("workspaceMembers.panel.searchPlaceholder")}
                            aria-label={t("workspaceMembers.panel.searchUsers")}
                            className="pl-8 h-8 text-xs"
                          />
                        </div>
                        <select
                          aria-label={t("workspaceMembers.panel.newRole")}
                          value={addRole}
                          onChange={(e) => setAddRole(e.target.value as WorkspaceRole)}
                          className="h-8 rounded-md border border-border bg-background px-2 text-xs"
                        >
                          {isOwner && <option value="admin">{t("workspaceMembers.roles.admin")}</option>}
                          <option value="editor">{t("workspaceMembers.roles.editor")}</option>
                          <option value="commenter">{t("workspaceMembers.roles.commenter")}</option>
                          <option value="viewer">{t("workspaceMembers.roles.viewer")}</option>
                        </select>
                      </div>
                      <div className="max-h-36 overflow-auto space-y-1">
                        {searchingUsers ? (
                          <div className="flex items-center justify-center gap-1.5 py-3 text-xs text-muted-foreground">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            {t("workspaceMembers.panel.searching")}
                          </div>
                        ) : userCandidates.length === 0 ? (
                          <div className="py-2 text-center text-xs text-muted-foreground">
                            {t("workspaceMembers.panel.noCandidates")}
                          </div>
                        ) : (
                          userCandidates.map((candidate) => (
                            <div
                              key={candidate.id}
                              className="flex items-center justify-between gap-2 rounded px-2 py-1.5 hover:bg-accent/60"
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-medium truncate">
                                  {candidate.displayName || candidate.username}
                                </div>
                                <div className="text-[11px] text-muted-foreground truncate">
                                  @{candidate.username}
                                </div>
                              </div>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={addingUserId === candidate.id}
                                onClick={() => void handleAddMember(candidate)}
                                className="h-7 px-2.5 text-xs shrink-0"
                              >
                                {addingUserId === candidate.id ? t("workspaceMembers.panel.adding") : t("workspaceMembers.panel.add")}
                              </Button>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="shrink-0 space-y-2 rounded-lg border border-border p-2 bg-muted/15">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <Input value={memberQuery} onChange={(event) => { setMemberQuery(event.target.value); setMemberPage(1); }}
                      placeholder={t(`${filterPrefix}.search`)} aria-label={t(`${filterPrefix}.search`)} className="pl-8 h-8 text-xs" />
                  </div>
                  <select aria-label={t(`${filterPrefix}.role`)} className="h-8 rounded-md border border-border bg-background px-2 text-xs"
                    value={memberRoleFilter} onChange={(event) => { setMemberRoleFilter(event.target.value as WorkspaceRole | "all"); setMemberPage(1); }}>
                    <option value="all">{t(`${filterPrefix}.allRoles`)}</option>
                    {(Object.keys(ROLE_BADGE_CLASS) as WorkspaceRole[]).map((role) => <option key={role} value={role}>{t(`workspaceMembers.roles.${role}`)}</option>)}
                  </select>
                  {groupsAvailable && <select aria-label={t(`${filterPrefix}.group`)} className="h-8 rounded-md border border-border bg-background px-2 text-xs"
                    value={memberGroupFilter} onChange={(event) => { setMemberGroupFilter(event.target.value); setMemberPage(1); }}>
                    <option value="all">{t(`${filterPrefix}.allGroups`)}</option>
                    <option value="ungrouped">{t(`${filterPrefix}.ungrouped`)}</option>
                    {groups.map((group) => <option key={group.id} value={`group:${group.id}`}>{group.name}</option>)}
                  </select>}
                </div>
                <div className="flex justify-between gap-2 items-center">
                  <span aria-live="polite" className="text-xs text-muted-foreground">{t(`${filterPrefix}.results`, { count: filteredMembers.length, total: members.length })}</span>
                  <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => {
                    setMemberQuery(""); setMemberRoleFilter("all"); setMemberGroupFilter("all"); setMemberPage(1);
                  }}>{t(`${filterPrefix}.reset`)}</Button>
                </div>
              </div>
              <div className="space-y-1 flex-1 min-h-0 overflow-auto">
                {visibleMembers.length === 0 && <p role="status" className="text-center py-6 text-xs text-muted-foreground">{t(`${filterPrefix}.empty`)}</p>}
                {visibleMembers.map((m) => {
                  const joinedDate = formatAppDate(m.joinedAt, undefined, undefined, locale);
                  const isSelf = m.userId === currentUserId;
                  const canEditTarget =
                    isManager &&
                    !isSelf &&
                    m.role !== "owner" &&
                    (isOwner || m.role !== "admin");
                  return (
                    <div
                      key={m.userId}
                      className="flex items-center gap-3 p-2 rounded hover:bg-accent/50"
                    >
                      <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center text-sm font-semibold">
                        {m.username.slice(0, 2).toUpperCase()}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium truncate">
                          {m.username}
                          {isSelf && <span className="ml-1.5 text-xs text-muted-foreground">{t("workspaceMembers.panel.me")}</span>}
                        </div>
                        <div className="text-xs text-muted-foreground truncate">
                          {m.email || t("workspaceMembers.noEmail")} · {t("workspaceMembers.joinedAt", { date: joinedDate })}
                        </div>
                      </div>
                      {canEditTarget ? (
                        <RoleSelect
                          value={m.role}
                          allowAdminOption={isOwner}
                          onChange={(role) => handleRoleChange(m.userId, role)}
                        />
                      ) : (
                        <span
                          className={cn(
                            "px-2 py-0.5 rounded text-xs font-medium",
                            ROLE_BADGE_CLASS[m.role],
                          )}
                        >
                          {t(`workspaceMembers.roles.${m.role}`)}
                        </span>
                      )}
                      {isOwner && !isSelf && m.role !== "owner" && (
                        <button
                          type="button"
                          onClick={() => void handleTransferOwner(m)}
                          className="p-1.5 rounded hover:bg-amber-500/15 text-amber-600 dark:text-amber-400"
                          title={t("workspaceMembers.panel.transferTo", { username: m.username })}
                          aria-label={t("workspaceMembers.panel.transferTo", { username: m.username })}
                        >
                          <Crown className="w-4 h-4" />
                        </button>
                      )}
                      {canEditTarget && (
                        <button
                          type="button"
                          onClick={() => handleRemove(m.userId, m.username)}
                          className="p-1.5 rounded hover:bg-destructive/10 text-destructive"
                          title={t("workspaceMembers.removeMember")}
                          aria-label={t("workspaceMembers.panel.removeMember", { username: m.username })}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              {pageCount > 1 && <div className="shrink-0 flex items-center justify-center gap-3 text-xs text-muted-foreground">
                <Button type="button" variant="outline" size="sm" disabled={visiblePage <= 1} onClick={() => setMemberPage(visiblePage - 1)}>{t(`${filterPrefix}.previous`)}</Button>
                <span aria-live="polite">{t(`${filterPrefix}.page`, { page: visiblePage, total: pageCount })}</span>
                <Button type="button" variant="outline" size="sm" disabled={visiblePage >= pageCount} onClick={() => setMemberPage(visiblePage + 1)}>{t(`${filterPrefix}.next`)}</Button>
              </div>}
            </div>
          )}

          {tab === "groups" && (
            <div className="flex flex-col flex-1 min-h-0 space-y-3">
              <p className="text-xs text-muted-foreground shrink-0">
                {t("workspaceMembers.panel.groupHelp")}
              </p>
              {isManager && (
                <form
                  onSubmit={(e) => void handleCreateGroup(e)}
                  className="shrink-0 rounded-lg border border-border bg-muted/30 p-3 flex flex-wrap items-center gap-2"
                >
                  <Input
                    value={newGroupName}
                    onChange={(e) => setNewGroupName(e.target.value)}
                    placeholder={t("workspaceMembers.panel.groupPlaceholder")}
                    aria-label={t("workspaceMembers.panel.newGroupName")}
                    maxLength={60}
                    className="h-8 text-xs flex-1 min-w-[160px]"
                  />
                  <Input
                    value={newGroupDesc}
                    onChange={(e) => setNewGroupDesc(e.target.value)}
                    placeholder={t("workspaceMembers.panel.descriptionPlaceholder")}
                    aria-label={t("workspaceMembers.panel.groupDescription")}
                    maxLength={200}
                    className="h-8 text-xs flex-1 min-w-[140px]"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={!newGroupName.trim() || creatingGroup}
                    className="h-8 px-3 text-xs shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5 mr-1" />
                    {creatingGroup ? t("workspaceMembers.panel.creating") : t("workspaceMembers.panel.newGroup")}
                  </Button>
                </form>
              )}

              <div className="space-y-2.5 flex-1 min-h-0 overflow-auto">
                {groups.length === 0 ? (
                  <div className="py-10 text-center text-sm text-muted-foreground" role="status">
                    <Users className="w-6 h-6 mx-auto mb-2 opacity-50" />
                    {t(isManager ? "workspaceMembers.panel.noGroupsManager" : "workspaceMembers.panel.noGroups")}
                  </div>
                ) : (
                  groups.map((group) => {
                    const existingIds = new Set(group.members.map((m) => m.userId));
                    const availableMembers = members.filter((m) => !existingIds.has(m.userId));
                    const selectedDraft = groupMemberDraft[group.id] || "";
                    const isBusy = busyGroupId === group.id;
                    return (
                      <div
                        key={group.id}
                        className="rounded-lg border border-border p-3 space-y-2.5 bg-background/60"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium truncate">{group.name}</span>
                              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                                {t("workspaceMembers.panel.groupMembers", { count: group.memberCount })}
                              </span>
                            </div>
                            {group.description && (
                              <p className="text-xs text-muted-foreground mt-0.5">{group.description}</p>
                            )}
                          </div>
                          {isManager && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDeleteGroup(group)}
                              className="p-1.5 rounded hover:bg-destructive/10 text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive disabled:opacity-40"
                              title={t("workspaceMembers.panel.deleteGroupNamed", { name: group.name })}
                              aria-label={t("workspaceMembers.panel.deleteGroupNamed", { name: group.name })}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          {group.members.length === 0 ? (
                            <span className="text-xs text-muted-foreground">{t("workspaceMembers.panel.noMembers")}</span>
                          ) : (
                            group.members.map((gm) => {
                              const label = gm.displayName || gm.username;
                              return (
                                <span
                                  key={gm.userId}
                                  className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2.5 py-0.5 text-xs"
                                >
                                  <span>{label}</span>
                                  {isManager && (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => void handleRemoveGroupMember(group, gm.userId, label)}
                                      className="rounded-full p-0.5 hover:bg-destructive/15 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                                      aria-label={t("workspaceMembers.panel.removeMemberFromGroup", { label, name: group.name })}
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  )}
                                </span>
                              );
                            })
                          )}
                        </div>

                        {isManager && (
                          <div className="flex items-center gap-2 pt-1 border-t border-border/60">
                            <select
                              aria-label={t("workspaceMembers.panel.chooseGroupMember", { name: group.name })}
                              value={selectedDraft}
                              disabled={isBusy || availableMembers.length === 0}
                              onChange={(e) =>
                                setGroupMemberDraft((prev) => ({ ...prev, [group.id]: e.target.value }))
                              }
                              className="h-8 flex-1 rounded-md border border-border bg-background px-2 text-xs disabled:opacity-50"
                            >
                              <option value="">
                                {availableMembers.length === 0
                                  ? t("workspaceMembers.panel.allJoined")
                                  : t("workspaceMembers.panel.chooseMember")}
                              </option>
                              {availableMembers.map((m) => (
                                <option key={m.userId} value={m.userId}>
                                  {m.username}（{t(`workspaceMembers.roles.${m.role}`)}）
                                </option>
                              ))}
                            </select>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={!selectedDraft || isBusy}
                              onClick={() => void handleAddGroupMember(group)}
                              className="h-8 px-2.5 text-xs shrink-0"
                            >
                              {t("workspaceMembers.panel.joinGroup")}
                            </Button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {tab === "activity" && (
            <div className="flex flex-col flex-1 min-h-0 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("workspaceMembers.panel.filterActivity")}>
                  {(
                    [
                      { key: "all", label: t("workspaceMembers.panel.all") },
                      { key: "docs", label: t("workspaceMembers.panel.docs") },
                      { key: "issues", label: t("workspaceMembers.panel.issues") },
                      { key: "members", label: t("workspaceMembers.panel.members") },
                      ...(canViewPermissions || isManager
                        ? [{ key: "permissions" as const, label: t("workspaceMembers.panel.permissions") }]
                        : []),
                    ] as Array<{ key: WorkspaceActivityCategory; label: string }>
                  ).map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      aria-pressed={activityCategory === item.key}
                      onClick={() => setActivityCategory(item.key)}
                      className={cn(
                        "rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
                        activityCategory === item.key
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1.5">
                {isManager && auditExportAvailable && <Button type="button" size="sm" variant="outline"
                  disabled={auditExporting || activityLoading || dateRangeInvalid}
                  className="h-7 px-2.5 text-xs" onClick={() => void exportActivity()}>
                  <Download className="w-3.5 h-3.5 mr-1" />
                  {t(`${activityFilterPrefix}.exportCsv`)}
                </Button>}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={activityLoading}
                  onClick={() => void loadActivity(activityCategory)}
                  className="h-7 px-2.5 text-xs"
                  aria-label={t("workspaceMembers.panel.refreshActivity")}
                >
                  <RefreshCw className={cn("w-3.5 h-3.5 mr-1", activityLoading && "animate-spin")} />
                  {t("workspaceMembers.panel.refresh")}
                </Button>
                </div>
              </div>
              {isManager && auditExportAvailable && <p className="text-xs text-muted-foreground">{t(`${activityFilterPrefix}.historyNotice`)}</p>}

              {advancedActivity && <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 shrink-0">
                <label className="text-xs text-muted-foreground space-y-1">{t(`${activityFilterPrefix}.actor`)}
                  <select className="w-full h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground" value={activityActor} onChange={(event) => setActivityActor(event.target.value)}>
                    <option value="">{t(`${activityFilterPrefix}.allActors`)}</option>
                    {[...new Map([...Object.entries(activityActors), ...members.map(member => [member.userId, member.username] as const)]).entries()].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                  </select>
                </label>
                <label className="text-xs text-muted-foreground space-y-1">{t(`${activityFilterPrefix}.since`)}
                  <input type="date" className="w-full h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground" value={activitySince} max={activityThrough || undefined} onChange={(event) => setActivitySince(event.target.value)} />
                </label>
                <label className="text-xs text-muted-foreground space-y-1">{t(`${activityFilterPrefix}.through`)}
                  <input type="date" className="w-full h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground" min={activitySince || undefined} value={activityThrough} onChange={(event) => setActivityThrough(event.target.value)} />
                </label>
                {(activityActor || activitySince || activityThrough) && <Button type="button" variant="ghost" size="sm" className="h-8 text-xs" onClick={() => { setActivityActor(""); setActivitySince(""); setActivityThrough(""); }}>{t(`${filterPrefix}.reset`)}</Button>}
              </div>}
              {dateRangeInvalid && <p role="alert" className="text-xs text-destructive">{t(`${activityFilterPrefix}.invalidRange`)}</p>}
              <div className="space-y-1.5 flex-1 min-h-0 overflow-auto">
                {activityLoading && !activityItems.length ? (
                  <div className="py-10 flex items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    {t("workspaceMembers.panel.activityLoading")}
                  </div>
                ) : activityFailed && !activityItems.length ? (
                  <p role="alert" className="text-center py-4 text-xs text-destructive">{t("workspaceMembers.panel.activityFailed")}</p>
                ) : dateRangeInvalid ? null : activityItems.length === 0 ? (
                  <div className="py-10 text-center text-sm text-muted-foreground" role="status">
                    <Activity className="w-6 h-6 mx-auto mb-2 opacity-50" />
                    {t("workspaceMembers.panel.noActivity")}
                  </div>
                ) : (
                  activityItems.map((item) => {
                    const meta = ACTIVITY_CATEGORY_META[item.category];
                    return (
                      <div
                        key={item.id}
                        className="flex items-start gap-2.5 rounded-lg border border-border/70 p-2.5 text-xs"
                      >
                        <span
                          className={cn(
                            "mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium",
                            meta.badgeClass,
                          )}
                        >
                          {t(`workspaceMembers.panel.${meta.label}`)}
                        </span>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="leading-5">
                            <span className="font-medium text-foreground">{item.actorName}</span>{" "}
                            <span className="text-muted-foreground">{item.actionCode ? t(`workspaceMembers.panel.activityActions.${item.actionCode}`, { defaultValue: item.action }) : item.action}</span>{" "}
                            <span className="font-medium text-foreground">「{item.targetTitle}」</span>
                          </div>
                          {item.detail && (
                            <div className="text-[11px] text-muted-foreground">{item.category === "members" && item.detail.split(" → ").every(role => role in ROLE_BADGE_CLASS)
                              ? item.detail.split(" → ").map(role => t(`workspaceMembers.roles.${role}`)).join(" → ")
                              : item.detail}</div>
                          )}
                        </div>
                        <time className="shrink-0 text-[11px] text-muted-foreground whitespace-nowrap">
                          {formatAppDateTime(item.createdAt, undefined, undefined, locale)}
                        </time>
                      </div>
                    );
                  })
                )}
                {activityFailed && activityItems.length > 0 && <p role="alert" className="text-xs text-destructive">{t("workspaceMembers.panel.activityFailed")}</p>}
              </div>
              {activityNextOffset !== null && !dateRangeInvalid && <Button type="button" variant="outline" size="sm" className="shrink-0 h-8" disabled={activityLoading}
                onClick={() => void loadActivity(activityCategory, activityNextOffset)}>{t(`${activityFilterPrefix}.loadMore`)}</Button>}
            </div>
          )}

          {tab === "invites" && isManager && (
            <div className="flex flex-col flex-1 min-h-0 space-y-3">
              <div className="flex justify-end shrink-0">
                <Button size="sm" onClick={() => setShowCreateInvite(true)}>
                  <Plus className="w-4 h-4 mr-1" />
                  {t("workspaceMembers.createInvite")}
                </Button>
              </div>
              <div className="space-y-2 flex-1 min-h-0 overflow-auto">
                {invites.length === 0 && (
                  <div className="text-center text-sm text-muted-foreground py-8">
                    {t("workspaceMembers.noInvites")}
                  </div>
                )}
                {invites.map((inv) => (
                  <InviteItem
                    key={inv.id}
                    invite={inv}
                    onDelete={() => handleDeleteInvite(inv.id)}
                  />
                ))}
              </div>
            </div>
          )}

          {tab === "features" && isManager && (
            <div className="space-y-3 flex-1 min-h-0 overflow-auto">
              {!features ? (
                <div className="text-center text-sm text-muted-foreground py-8">
                  {t("workspaceMembers.featuresUnavailable")}
                </div>
              ) : (
                <>
                  <p className="text-xs text-muted-foreground">
                    {t("workspaceMembers.featureDisabledDesc")}
                    {!isOwner && (
                      <span className="ml-1 text-amber-600 dark:text-amber-400">
                        {t("workspaceMembers.ownerOnly")}
                      </span>
                    )}
                  </p>
                  <div className="space-y-1">
                    {WORKSPACE_FEATURE_META.map((meta) => (
                      <FeatureRow
                        key={meta.key}
                        label={t(`workspaceMembers.features.${meta.key}.label`)}
                        description={t(`workspaceMembers.features.${meta.key}.description`)}
                        enabled={features[meta.key]}
                        disabled={!isOwner}
                        onToggle={(v) => handleToggleFeature(meta.key, v)}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {showCreateInvite && (
        <CreateInviteDialog
          workspaceId={workspaceId}
          allowAdminRole={isOwner}
          onClose={() => setShowCreateInvite(false)}
          onCreated={() => {
            setShowCreateInvite(false);
            loadAll();
          }}
        />
      )}
    </Modal>
  );
}

function TabBtn({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "px-3 py-1.5 text-sm border-b-2 transition-colors -mb-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-t",
        active
          ? "border-primary text-primary font-medium"
          : "border-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function RoleSelect({
  value,
  allowAdminOption = true,
  onChange,
}: {
  value: WorkspaceRole;
  allowAdminOption?: boolean;
  onChange: (v: WorkspaceRole) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<
    { top: number; left: number; placement: "bottom" | "top" } | null
  >(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const options: WorkspaceRole[] = allowAdminOption
    ? ["admin", "editor", "commenter", "viewer"]
    : ["editor", "commenter", "viewer"];

  const MENU_MIN_WIDTH = 100;
  const MENU_EST_HEIGHT = 120;

  const computePos = () => {
    const btn = btnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const spaceBelow = vh - rect.bottom;
    const spaceAbove = rect.top;
    const placement: "bottom" | "top" =
      spaceBelow < MENU_EST_HEIGHT + 12 && spaceAbove > spaceBelow ? "top" : "bottom";
    const width = Math.max(MENU_MIN_WIDTH, rect.width);
    let left = rect.right - width;
    if (left < 8) left = 8;
    if (left + width > vw - 8) left = vw - width - 8;
    const top = placement === "bottom" ? rect.bottom + 4 : rect.top - 4 - MENU_EST_HEIGHT;
    setPos({ top, left, placement });
  };

  useMobileBackClose(open, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    computePos();
    const handleDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target)) return;
      if (btnRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const handleClose = () => setOpen(false);
    document.addEventListener("mousedown", handleDown);
    document.addEventListener("touchstart", handleDown, { passive: true });
    document.addEventListener("keydown", handleKey);
    window.addEventListener("scroll", handleClose, true);
    window.addEventListener("resize", handleClose);
    return () => {
      document.removeEventListener("mousedown", handleDown);
      document.removeEventListener("touchstart", handleDown);
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("scroll", handleClose, true);
      window.removeEventListener("resize", handleClose);
    };
  }, [open]);

  return (
    <>
      <button
        ref={btnRef}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "px-2 py-0.5 rounded text-xs font-medium flex items-center gap-1",
          ROLE_BADGE_CLASS[value],
        )}
      >
        {t(`workspaceMembers.roles.${value}`)}
        <ChevronDown className="w-3 h-3" />
      </button>
      {open && pos &&
        createPortal(
          <AnimatePresence>
            <motion.div
              ref={menuRef}
              initial={{ opacity: 0, y: pos.placement === "bottom" ? -4 : 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: pos.placement === "bottom" ? -4 : 4 }}
              style={{ top: pos.top, left: pos.left, minWidth: MENU_MIN_WIDTH }}
              className="fixed z-[200] bg-popover border border-border rounded shadow-lg py-1"
              onMouseDown={(e) => e.stopPropagation()}
            >
              {options.map((r) => (
                <button
                  key={r}
                  onClick={() => {
                    onChange(r);
                    setOpen(false);
                  }}
                  className="w-full text-left px-3 py-1.5 text-xs hover:bg-accent"
                >
                  {t(`workspaceMembers.roles.${r}`)}
                </button>
              ))}
            </motion.div>
          </AnimatePresence>,
          document.body,
        )}
    </>
  );
}

function InviteItem({
  invite,
  onDelete,
}: {
  invite: WorkspaceInvite;
  onDelete: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language;
  const expired =
    !!invite.expiresAt && new Date(invite.expiresAt).getTime() < Date.now();
  const exhausted = invite.maxUses > 0 && invite.useCount >= invite.maxUses;
  const invalid = expired || exhausted;

  const copyCode = () => {
    navigator.clipboard.writeText(invite.code);
    toast.success(t("workspaceMembers.inviteCopied"));
  };

  const copyInviteLink = () => {
    const link = `${window.location.origin}/?joinWorkspace=${encodeURIComponent(invite.code)}`;
    navigator.clipboard.writeText(link);
    toast.success(t("workspaceMembers.panel.inviteLinkCopied"));
  };

  return (
    <div
      className={cn(
        "flex items-center gap-3 p-3 rounded border border-border",
        invalid && "opacity-60",
      )}
    >
      <code
        className={cn(
          "px-2 py-1 rounded font-mono text-sm cursor-pointer bg-muted hover:bg-accent",
        )}
        onClick={copyCode}
        title={t("workspaceMembers.clickToCopy")}
      >
        {invite.code}
      </code>
      <div className="flex-1 min-w-0 text-xs text-muted-foreground">
        <div>
          {t("workspaceMembers.role")}：<span className="font-medium text-foreground">{t(`workspaceMembers.roles.${invite.role}`)}</span>
          {" · "}
          {t("workspaceMembers.uses", { used: invite.useCount, max: invite.maxUses || "∞" })}
        </div>
        <div>
          {invite.expiresAt
            ? t("workspaceMembers.validUntil", { date: formatAppDateTime(invite.expiresAt, undefined, undefined, locale) })
            : t("workspaceMembers.permanent")}
          {expired && <span className="text-destructive ml-2">{t("workspaceMembers.expired")}</span>}
          {exhausted && <span className="text-destructive ml-2">{t("workspaceMembers.exhausted")}</span>}
        </div>
      </div>
      <button
        type="button"
        onClick={copyInviteLink}
        className="p-1.5 rounded hover:bg-accent"
        title={t("workspaceMembers.panel.copyInviteLink")}
        aria-label={t("workspaceMembers.panel.copyInviteLink")}
      >
        <Link2 className="w-4 h-4" />
      </button>
      <button
        type="button"
        onClick={copyCode}
        className="p-1.5 rounded hover:bg-accent"
        title={t("workspaceMembers.copy")}
        aria-label={t("workspaceMembers.copy")}
      >
        <Copy className="w-4 h-4" />
      </button>
      <button
        onClick={onDelete}
        className="p-1.5 rounded hover:bg-destructive/10 text-destructive"
        title={t("workspaceMembers.revoke")}
      >
        <Trash2 className="w-4 h-4" />
      </button>
    </div>
  );
}

function FeatureRow({
  label,
  description,
  enabled,
  disabled,
  onToggle,
}: {
  label: string;
  description: string;
  enabled: boolean;
  disabled: boolean;
  onToggle: (v: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "flex items-center gap-3 p-3 rounded border border-border",
        disabled && "opacity-80",
      )}
    >
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium">{label}</div>
        <div className="text-xs text-muted-foreground">{description}</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        disabled={disabled}
        onClick={() => !disabled && onToggle(!enabled)}
        className={cn(
          "relative h-5 w-9 shrink-0 rounded-full transition-colors",
          enabled ? "bg-primary" : "bg-muted",
          disabled ? "cursor-not-allowed" : "cursor-pointer",
        )}
        title={disabled ? t("workspaceMembers.ownerOnly") : undefined}
      >
        <span
          className={cn(
            "absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-background shadow transition-transform",
            enabled && "translate-x-4",
          )}
        />
      </button>
    </div>
  );
}

function CreateInviteDialog({
  workspaceId,
  allowAdminRole = true,
  onClose,
  onCreated,
}: {
  workspaceId: string;
  allowAdminRole?: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { t } = useTranslation();
  const [role, setRole] = useState<WorkspaceRole>("editor");
  const [maxUses, setMaxUses] = useState(10);
  const [expireDays, setExpireDays] = useState(7);
  const [loading, setLoading] = useState(false);

  const handleCreate = async () => {
    setLoading(true);
    try {
      const expiresAt =
        expireDays > 0
          ? new Date(Date.now() + expireDays * 24 * 3600 * 1000).toISOString()
          : undefined;
      await api.createWorkspaceInvite(workspaceId, {
        role,
        maxUses: maxUses || 10,
        expiresAt,
      });
      toast.success(t("workspaceMembers.inviteGenerated"));
      onCreated();
    } catch (e) {
      toast.error((e instanceof Error && e.message) || t("workspaceMembers.createFailed"));
    } finally {
      setLoading(false);
    }
  };

  const roleOptions: WorkspaceRole[] = allowAdminRole
    ? ["admin", "editor", "commenter", "viewer"]
    : ["editor", "commenter", "viewer"];

  return (
    <Modal title={t("workspaceMembers.createInviteTitle")} onClose={onClose}>
      <div className="space-y-3">
        <div>
          <label className="text-sm mb-1 block">{t("workspaceMembers.role")}</label>
          <div className="flex gap-2 flex-wrap">
            {roleOptions.map((r) => (
              <button
                key={r}
                onClick={() => setRole(r)}
                className={cn(
                  "px-3 py-1 rounded text-sm border transition-colors",
                  role === r
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-background border-border hover:bg-accent",
                )}
              >
                {t(`workspaceMembers.roles.${r}`)}
              </button>
            ))}
          </div>
        </div>
        <div>
          <label className="text-sm mb-1 block">{t("workspaceMembers.maxUses")}</label>
          <Input
            type="number"
            min={1}
            value={maxUses}
            onChange={(e) => setMaxUses(parseInt(e.target.value) || 0)}
          />
        </div>
        <div>
          <label className="text-sm mb-1 block">{t("workspaceMembers.expiryDays")}</label>
          <Input
            type="number"
            min={0}
            value={expireDays}
            onChange={(e) => setExpireDays(parseInt(e.target.value) || 0)}
            placeholder={t("workspaceMembers.permanentPlaceholder")}
          />
          <p className="text-xs text-muted-foreground mt-1">{t("workspaceMembers.permanentHint")}</p>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={onClose} disabled={loading}>
            {t("workspaceMembers.cancel")}
          </Button>
          <Button onClick={handleCreate} disabled={loading}>
            {loading ? t("workspaceMembers.creating") : t("workspaceMembers.generateInvite")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
