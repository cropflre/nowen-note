import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Check, ChevronRight, Loader2, LockKeyhole, Search, ShieldCheck, Stethoscope, Trash2, UserPlus, Users, X } from "lucide-react";

import PermissionEmptyScene from "@/components/PermissionEmptyScene";
import "@/components/permission-dialog-playful.css";
import { confirm } from "@/components/ui/confirm";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { api } from "@/lib/api";
import {
  knowledgeTreeApi,
  type EffectiveKnowledgeAccess,
  type KnowledgeAccessMode,
  type KnowledgeEffectivePermissionDiagnosis,
  type KnowledgeGroupPermission,
  type KnowledgePermissionRow,
  type KnowledgeRolePreset,
  type KnowledgeTreeNode,
} from "@/lib/knowledgeTreeApi";
import { toast } from "@/lib/toast";
import type { UserPublicInfo, WorkspaceGroup, WorkspaceMember } from "@/types";

const ROLE_OPTIONS: KnowledgeRolePreset[] = [
  "readonly",
  "editor",
  "maintainer",
  "admin",
  "deny",
];

const CAPABILITY_ITEMS: Array<keyof EffectiveKnowledgeAccess["capabilities"]> = [
  "canView", "canComment", "canCreate", "canEdit", "canMove", "canDelete", "canManageMembers", "canReshare",
];

interface Props {
  node: KnowledgeTreeNode;
  onClose: () => void;
  onChanged: (reason: string) => void;
}

function userName(user: UserPublicInfo): string {
  return user.displayName || user.username;
}

export default function KnowledgeTreePermissionsDialog({ node, onClose, onChanged }: Props) {
  const { t } = useTranslation();
  const roleLabel = (role: EffectiveKnowledgeAccess["rolePreset"]) => t(`knowledgeTreePermissions.roles.${role}`);
  const roleDescription = (role: KnowledgeRolePreset) => t(`knowledgeTreePermissions.roleDescriptions.${role}`);
  const memberName = (row: KnowledgePermissionRow) => row.displayName || row.username || row.email || t("knowledgeTreePermissions.unknownMember");
  const [rows, setRows] = useState<KnowledgePermissionRow[]>([]);
  const [groupRules, setGroupRules] = useState<KnowledgeGroupPermission[]>([]);
  const [supportsGroupRules, setSupportsGroupRules] = useState(false);
  const [inheritsFromParent, setInheritsFromParent] = useState<string | null>(null);
  const [accessMode, setAccessMode] = useState<KnowledgeAccessMode>("inherit");
  const [isExplicit, setIsExplicit] = useState(false);
  const [currentUser, setCurrentUser] = useState<{ id: string; username: string } | null>(null);
  const [currentUserAccess, setCurrentUserAccess] = useState<EffectiveKnowledgeAccess | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [memberSearch, setMemberSearch] = useState("");

  const [showAddMember, setShowAddMember] = useState(false);
  const [userQuery, setUserQuery] = useState("");
  const [userCandidates, setUserCandidates] = useState<UserPublicInfo[]>([]);
  const [selectedUser, setSelectedUser] = useState<UserPublicInfo | null>(null);
  const [candidateLoading, setCandidateLoading] = useState(false);
  const [candidateOpen, setCandidateOpen] = useState(false);
  const [activeCandidateIndex, setActiveCandidateIndex] = useState(-1);
  const [focusUserPicker, setFocusUserPicker] = useState(false);
  const [role, setRole] = useState<KnowledgeRolePreset>("readonly");

  // P2：按工作区用户组批量授权 & 成员生效权限诊断
  const [workspaceGroups, setWorkspaceGroups] = useState<WorkspaceGroup[]>([]);
  const [workspaceMembers, setWorkspaceMembers] = useState<WorkspaceMember[]>([]);
  const [showGroupGrant, setShowGroupGrant] = useState(false);
  const [selectedGroupId, setSelectedGroupId] = useState("");
  const [groupRole, setGroupRole] = useState<KnowledgeRolePreset>("editor");
  const [showDiagnosis, setShowDiagnosis] = useState(false);
  const [diagUserId, setDiagUserId] = useState("");
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagnosis, setDiagnosis] = useState<KnowledgeEffectivePermissionDiagnosis | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const [response, me, groupsRes, membersRes] = await Promise.all([
        knowledgeTreeApi.getPermissions(node.id),
        api.getMe(),
        node.workspaceId ? api.getWorkspaceGroups(node.workspaceId).catch(() => [] as WorkspaceGroup[]) : Promise.resolve([] as WorkspaceGroup[]),
        node.workspaceId ? api.getWorkspaceMembers(node.workspaceId).catch(() => [] as WorkspaceMember[]) : Promise.resolve([] as WorkspaceMember[]),
      ]);
      setRows(response.direct);
      setGroupRules(response.groups ?? []);
      setSupportsGroupRules(Array.isArray(response.groups));
      setInheritsFromParent(response.inheritsFromParent);
      setAccessMode(response.accessMode);
      setIsExplicit(response.isExplicit === true);
      setCurrentUserAccess(response.currentUserAccess);
      setCurrentUser({ id: me.id, username: me.username });
      setWorkspaceGroups(groupsRes);
      setWorkspaceMembers(membersRes);
      if (response.currentUserAccess.source === "owner" && !response.currentUserAccess.capabilities.canManageMembers) {
        console.error("[KnowledgeTreePermissionsDialog] owner access invariant violated", {
          nodeId: node.id,
          access: response.currentUserAccess,
        });
      }
    } catch (error: any) {
      setCurrentUserAccess(null);
      toast.error(error?.message || t("knowledgeTreePermissions.readFailed"));
    } finally {
      setLoading(false);
    }
  }, [node.id, node.workspaceId, t]);

  useEffect(() => { void reload(); }, [reload]);

  useEffect(() => {
    if (!showDiagnosis || !diagUserId) {
      setDiagnosis(null);
      return;
    }
    let cancelled = false;
    setDiagLoading(true);
    knowledgeTreeApi
      .getEffectivePermission(node.id, diagUserId)
      .then((res) => {
        if (!cancelled) setDiagnosis(res);
      })
      .catch((error: any) => {
        if (!cancelled) {
          setDiagnosis(null);
          toast.error(error?.message || t("knowledgeTreePermissions.diagFailed"));
        }
      })
      .finally(() => {
        if (!cancelled) setDiagLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [diagUserId, node.id, showDiagnosis, rows, groupRules, accessMode, t]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);
  useMobileBackClose(true, onClose);

  useEffect(() => {
    if (!showAddMember || selectedUser || !candidateOpen) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setCandidateLoading(true);
      api.searchUsers(userQuery.trim() || undefined)
        .then((users) => {
          if (cancelled) return;
          setUserCandidates(users.filter((user) => (
            user.id !== currentUser?.id && !rows.some((row) => row.userId === user.id)
          )));
        })
        .catch((error: unknown) => {
          if (!cancelled) toast.error((error instanceof Error && error.message) || t("knowledgeTreePermissions.searchFailed"));
        })
        .finally(() => { if (!cancelled) setCandidateLoading(false); });
    }, userQuery.trim() ? 250 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [candidateOpen, currentUser?.id, rows, selectedUser, showAddMember, userQuery, t]);

  const filteredRows = useMemo(() => {
    const query = memberSearch.trim().toLocaleLowerCase();
    if (!query) return rows;
    return rows.filter((row) => [
      row.displayName,
      row.username,
      row.email,
      t(`knowledgeTreePermissions.roles.${row.rolePreset}`),
    ].some((value) => value?.toLocaleLowerCase().includes(query)));
  }, [memberSearch, rows, t]);

  const allowRows = useMemo(
    () => rows.filter((row) => row.rolePreset !== "deny"),
    [rows],
  );
  const denyRows = useMemo(
    () => rows.filter((row) => row.rolePreset === "deny"),
    [rows],
  );
  const canManageMembers = currentUserAccess?.capabilities.canManageMembers === true;
  const managementDisabled = loading || savingKey !== null || !canManageMembers;

  const ensureCanManageMembers = () => {
    if (canManageMembers) return true;
    toast.error(t("knowledgeTreePermissions.noManage"));
    return false;
  };

  const changeAccessMode = async (nextMode: KnowledgeAccessMode) => {
    if (!ensureCanManageMembers() || nextMode === accessMode || savingKey) return;
    if (nextMode === "inherit") {
      const accepted = await confirm({
        title: t("knowledgeTreePermissions.restoreTitle"),
        description: inheritsFromParent
          ? t("knowledgeTreePermissions.restoreParentDesc")
          : t("knowledgeTreePermissions.restoreWorkspaceDesc"),
        confirmText: t("knowledgeTreePermissions.restoreConfirm"),
      });
      if (!accepted) return;
    }

    setSavingKey("access-mode");
    try {
      await knowledgeTreeApi.setAccessMode(node.id, nextMode);
      await reload();
      onChanged("permission-access-mode-updated");
      toast.success(nextMode === "restricted" ? t("knowledgeTreePermissions.restrictedSet") : t("knowledgeTreePermissions.inheritRestored"));
    } catch (error: any) {
      toast.error(error?.message || t("knowledgeTreePermissions.modeFailed"));
    } finally {
      setSavingKey(null);
    }
  };

  const grantGroup = async () => {
    if (!ensureCanManageMembers() || !selectedGroupId || savingKey) return;
    setSavingKey("grant-group");
    try {
      const res = await knowledgeTreeApi.grantGroupPermission(node.id, selectedGroupId, groupRole);
      setShowGroupGrant(false);
      setSelectedGroupId("");
      await reload();
      onChanged("permission-group-granted");
      toast.success(t("knowledgeTreePermissions.groupGranted", { group: res.groupName, count: res.appliedCount, role: roleLabel(groupRole) }));
    } catch (error: any) {
      toast.error(error?.message || t("knowledgeTreePermissions.groupFailed"));
    } finally {
      setSavingKey(null);
    }
  };

  const revokeGroup = async (rule: KnowledgeGroupPermission) => {
    if (!ensureCanManageMembers() || savingKey) return;
    const accepted = await confirm({
      title: t("knowledgeTreePermissions.groupRevokeTitle", { name: rule.groupName }),
      description: t("knowledgeTreePermissions.groupRevokeDescription", { name: rule.groupName }),
      confirmText: t("knowledgeTreePermissions.removeRuleConfirm"),
      danger: true,
    });
    if (!accepted) return;
    setSavingKey(`group:${rule.groupId}`);
    try {
      await knowledgeTreeApi.revokeGroupPermission(node.id, rule.groupId);
      await reload();
      onChanged("permission-group-revoked");
      toast.success(t("knowledgeTreePermissions.ruleRemoved"));
    } catch (error: any) {
      toast.error(error?.message || t("knowledgeTreePermissions.groupFailed"));
    } finally {
      setSavingKey(null);
    }
  };

  const addMember = async () => {
    if (!currentUser || !ensureCanManageMembers()) return;
    if (!selectedUser || savingKey) return;
    setSavingKey("add");
    try {
      await knowledgeTreeApi.setPermission(node.id, selectedUser.id, role);
      setSelectedUser(null);
      setUserQuery("");
      setUserCandidates([]);
      setCandidateOpen(false);
      setFocusUserPicker(false);
      setShowAddMember(false);
      await reload();
      onChanged(role === "deny" ? "permission-denied" : "permission-updated");
      toast.success(role === "deny" ? t("knowledgeTreePermissions.memberDenied") : t("knowledgeTreePermissions.permissionUpdated"));
    } catch (error) {
      const message = typeof error === "object" && error !== null && "message" in error && typeof error.message === "string" ? error.message : "";
      toast.error(message || t("knowledgeTreePermissions.permissionFailed"));
    } finally {
      setSavingKey(null);
    }
  };

  const updateMemberRole = async (row: KnowledgePermissionRow, nextRole: KnowledgeRolePreset) => {
    if (!ensureCanManageMembers() || row.rolePreset === nextRole || savingKey) return;
    if (row.userId === currentUser?.id) { toast.error(t("knowledgeTreePermissions.selfDenied")); return; }
    setSavingKey(row.userId);
    try {
      await knowledgeTreeApi.setPermission(node.id, row.userId, nextRole);
      await reload();
      onChanged(nextRole === "deny" ? "permission-denied" : "permission-role-updated");
      toast.success(nextRole === "deny" ? t("knowledgeTreePermissions.memberDenied") : t("knowledgeTreePermissions.roleUpdated"));
    } catch (error) {
      const message = typeof error === "object" && error !== null && "message" in error && typeof error.message === "string" ? error.message : "";
      toast.error(message || t("knowledgeTreePermissions.permissionFailed"));
    } finally {
      setSavingKey(null);
    }
  };

  const removeRule = async (row: KnowledgePermissionRow) => {
    if (!ensureCanManageMembers() || savingKey) return;
    if (row.userId === currentUser?.id) { toast.error(t("knowledgeTreePermissions.selfDenied")); return; }
    const name = memberName(row);
    const removesLastAutomaticAllow =
      row.rolePreset !== "deny"
      && accessMode === "restricted"
      && !isExplicit
      && allowRows.length === 1 && groupRules.length === 0;
    const accepted = await confirm({
      title: row.rolePreset === "deny"
        ? t("knowledgeTreePermissions.cancelDenyTitle")
        : (removesLastAutomaticAllow ? t("knowledgeTreePermissions.restoreTitle") : t("knowledgeTreePermissions.removeRuleTitle")),
      description: row.rolePreset === "deny"
        ? t("knowledgeTreePermissions.cancelDenyDesc", { name })
        : (removesLastAutomaticAllow
          ? t("knowledgeTreePermissions.restoreLastDesc", { name })
          : t("knowledgeTreePermissions.removeRuleDesc", { name })),
      confirmText: row.rolePreset === "deny" ? t("knowledgeTreePermissions.cancelDenyConfirm") : t("knowledgeTreePermissions.removeRuleConfirm"),
      danger: row.rolePreset !== "deny" && !removesLastAutomaticAllow,
    });
    if (!accepted) return;

    setSavingKey(row.userId);
    try {
      await knowledgeTreeApi.clearPermission(node.id, row.userId);
      await reload();
      onChanged("permission-rule-removed");
      toast.success(row.rolePreset === "deny" ? t("knowledgeTreePermissions.denyCancelled") : t("knowledgeTreePermissions.ruleRemoved"));
    } catch (error) {
      toast.error((error instanceof Error && error.message) || t("knowledgeTreePermissions.operationFailed"));
    } finally {
      setSavingKey(null);
    }
  };

  const policyTitle = accessMode === "restricted"
    ? t("knowledgeTreePermissions.restrictedTitle")
    : (inheritsFromParent ? t("knowledgeTreePermissions.inheritParentTitle") : t("knowledgeTreePermissions.inheritWorkspaceTitle"));
  const policyDescription = accessMode === "restricted"
    ? (allowRows.length === 0 && groupRules.length === 0
      ? t("knowledgeTreePermissions.emptyRestrictedDesc")
      : t("knowledgeTreePermissions.restrictedDesc"))
    : (inheritsFromParent
      ? t("knowledgeTreePermissions.inheritParentDesc")
      : t("knowledgeTreePermissions.inheritWorkspaceDesc")
    );
  const restricted = accessMode === "restricted";
  const diagnosisExplanation = diagnosis ? (() => {
    const { effective, sourceNodeTitle, workspaceRole } = diagnosis;
    if (effective.source === "owner") return t("knowledgeTreePermissions.diagnosisOwner");
    if (!effective.capabilities.canView && (effective.source === "direct" || effective.source === "inherited")) {
      return t("knowledgeTreePermissions.diagnosisDenied", { node: sourceNodeTitle || t("knowledgeTreePermissions.currentNode") });
    }
    if (effective.sourceGroupId) return t("knowledgeTreePermissions.dynamicGroupDiagnosis", { name: workspaceGroups.find((group) => group.id === effective.sourceGroupId)?.name || effective.sourceGroupId, role: roleLabel(effective.rolePreset) });
    if (effective.source === "direct") return t("knowledgeTreePermissions.diagnosisDirect", { role: roleLabel(effective.rolePreset) });
    if (effective.source === "inherited") return t("knowledgeTreePermissions.diagnosisInherited", { node: sourceNodeTitle || t("knowledgeTreePermissions.parentNode"), role: roleLabel(effective.rolePreset) });
    if (effective.source === "legacy") return workspaceRole
      ? t("knowledgeTreePermissions.diagnosisWorkspace", { role: t(`workspaceMembers.roles.${workspaceRole}`, { defaultValue: workspaceRole }) })
      : t("knowledgeTreePermissions.diagnosisLegacy");
    return t("knowledgeTreePermissions.diagnosisNone");
  })() : null;

  return createPortal(
    <div
      className="nowen-perm-backdrop fixed inset-0 z-[500] flex items-end justify-center bg-black/45 backdrop-blur-[2px] sm:items-center sm:p-4"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
      data-knowledge-tree-permissions-dialog="true"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="knowledge-tree-permissions-title"
        className="nowen-perm-panel flex h-[100dvh] w-full flex-col overflow-hidden border-app-border sm:h-auto sm:max-h-[88vh] sm:max-w-[760px] sm:rounded-3xl sm:border"
      >
        <header className="nowen-perm-header flex shrink-0 items-center gap-3 px-4 pb-3 pt-4 sm:px-6 sm:pt-5">
          <div className="nowen-perm-emblem flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-accent-primary/10 text-accent-primary">
            <ShieldCheck size={19} />
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="knowledge-tree-permissions-title" className="text-lg font-semibold text-tx-primary">{t("knowledgeTreePermissions.title")}</h2>
            <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-tx-tertiary">
              <span className="truncate">{node.title}</span>
              <span className="shrink-0 rounded-full bg-app-hover px-1.5 py-px text-[10px]">{t("knowledgeTreePermissions.includeChildren")}</span>
            </p>
          </div>
          <button type="button" onClick={onClose} className="nowen-perm-close rounded-full p-2 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary" aria-label={t("knowledgeTreePermissions.close")}>
            <X size={18} />
          </button>
        </header>

        <main className="min-h-0 flex-1 overflow-y-auto px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-1 sm:px-6 sm:pb-6">
          {!loading && currentUserAccess && !canManageMembers && (
            <div className="mb-3 rounded-2xl border border-amber-500/30 bg-amber-500/[0.08] px-4 py-2.5 text-xs leading-5 text-amber-700 dark:text-amber-300" role="status">
              {t("knowledgeTreePermissions.readOnlyHint")}
            </div>
          )}

          <section className={`rounded-2xl border p-3.5 transition-colors ${restricted ? "border-amber-500/30 bg-amber-500/[0.06]" : "border-app-border bg-app-hover/25"}`}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${restricted ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : "bg-accent-primary/10 text-accent-primary"}`}>
                  {restricted ? <LockKeyhole size={17} /> : <ShieldCheck size={17} />}
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-tx-primary">{policyTitle}</div>
                  <p className="mt-0.5 text-xs leading-5 text-tx-tertiary">{policyDescription}</p>
                </div>
              </div>
              <div
                role="radiogroup"
                aria-label={t("knowledgeTreePermissions.accessMode")}
                data-active={restricted ? "1" : "0"}
                className="nowen-perm-segment shrink-0 rounded-full border border-app-border bg-app-hover/60 p-[3px] sm:w-52"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={!restricted}
                  disabled={managementDisabled}
                  onClick={() => void changeAccessMode("inherit")}
                  className={`rounded-full px-3 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${!restricted ? "text-tx-primary" : "text-tx-tertiary hover:text-tx-primary"}`}
                >
                  {t("knowledgeTreePermissions.inherit")}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={restricted}
                  disabled={managementDisabled}
                  onClick={() => void changeAccessMode("restricted")}
                  className={`rounded-full px-3 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${restricted ? "text-amber-600 dark:text-amber-400" : "text-tx-tertiary hover:text-tx-primary"}`}
                >
                  {t("knowledgeTreePermissions.restricted")}
                </button>
              </div>
            </div>
          </section>

          <section className="mt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <h3 className="text-xs font-medium text-tx-tertiary">{t("knowledgeTreePermissions.rules")}</h3>
                <span key={`allow-${allowRows.length}`} className="nowen-perm-badge rounded-full bg-accent-primary/10 px-1.5 font-mono text-[11px] tabular-nums text-accent-primary" title={t("knowledgeTreePermissions.allowRules")}>
                  {allowRows.length}
                </span>
                {denyRows.length > 0 && (
                  <span key={`deny-${denyRows.length}`} className="nowen-perm-badge rounded-full bg-red-500/10 px-1.5 text-[11px] text-red-500">
                    {t("knowledgeTreePermissions.deny")} <span className="font-mono tabular-nums">{denyRows.length}</span>
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {node.workspaceId && canManageMembers && (
                  <button
                    type="button"
                    disabled={managementDisabled}
                    aria-expanded={showGroupGrant}
                    onClick={() => {
                      if (!ensureCanManageMembers()) return;
                      setShowGroupGrant((current) => !current);
                      setShowAddMember(false);
                    }}
                    className="nowen-perm-pill flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-medium text-tx-secondary hover:bg-app-hover hover:text-tx-primary disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
                  >
                    <Users size={14} className="nowen-perm-tilt" />{t("knowledgeTreePermissions.byGroup")}
                  </button>
                )}
                <button
                  type="button"
                  disabled={!currentUser || managementDisabled}
                  aria-expanded={showAddMember}
                  onClick={() => {
                    if (!ensureCanManageMembers()) return;
                    setShowAddMember((current) => !current);
                    setShowGroupGrant(false);
                    setSelectedUser(null);
                    setUserQuery("");
                    setUserCandidates([]);
                    setCandidateOpen(true);
                  }}
                  className="nowen-perm-pill flex items-center gap-1 rounded-full bg-accent-primary px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-accent-primary/90 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <UserPlus size={14} className="nowen-perm-tilt" />{t("knowledgeTreePermissions.addMember")}
                </button>
              </div>
            </div>

            {showGroupGrant && node.workspaceId && (
              <div className="nowen-perm-drop mt-3 rounded-2xl border border-app-border bg-app-hover/30 p-3">
                {workspaceGroups.length === 0 ? (
                  <p className="text-xs text-tx-tertiary">
                    {t("knowledgeTreePermissions.noGroups")}
                  </p>
                ) : (
                  <>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <select
                        aria-label={t("knowledgeTreePermissions.groupSelect")}
                        value={selectedGroupId}
                        disabled={managementDisabled}
                        onChange={(event) => setSelectedGroupId(event.target.value)}
                        className="h-10 flex-1 rounded-xl border border-app-border bg-app-bg px-3 text-sm text-tx-primary disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <option value="">{t("knowledgeTreePermissions.chooseGroup")}</option>
                        {workspaceGroups.map((group) => (
                          <option key={group.id} value={group.id} disabled={!supportsGroupRules && group.memberCount === 0}>
                            {t("knowledgeTreePermissions.groupCount", { name: group.name, count: group.memberCount })}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label={t("knowledgeTreePermissions.groupRole")}
                        value={groupRole}
                        disabled={managementDisabled}
                        onChange={(event) => setGroupRole(event.target.value as KnowledgeRolePreset)}
                        className="h-10 rounded-xl border border-app-border bg-app-bg px-3 text-sm text-tx-primary disabled:cursor-not-allowed disabled:opacity-40 sm:w-36"
                      >
                        {ROLE_OPTIONS.filter((preset) => preset !== "deny").map((preset) => (
                          <option key={preset} value={preset}>{roleLabel(preset)}</option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={!selectedGroupId || managementDisabled}
                        onClick={() => void grantGroup()}
                        className="nowen-perm-pill flex h-10 min-w-24 items-center justify-center rounded-xl bg-accent-primary px-4 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {savingKey === "grant-group" ? <Loader2 size={16} className="animate-spin" /> : t("knowledgeTreePermissions.grantGroup")}
                      </button>
                    </div>
                    <p className="mt-2 text-xs text-tx-tertiary">
                      {t(supportsGroupRules ? "knowledgeTreePermissions.dynamicGroupPreview" : "knowledgeTreePermissions.groupPreview", { role: roleLabel(groupRole), description: roleDescription(groupRole) })}
                    </p>
                  </>
                )}
              </div>
            )}

            {supportsGroupRules && groupRules.length > 0 && (
              <div className="mt-3 rounded-2xl border border-border bg-app-surface/50 p-3">
                <p className="mb-2 text-xs font-semibold text-tx-secondary">{t("knowledgeTreePermissions.dynamicGroupRules")}</p>
                {groupRules.map((rule) => (
                  <div key={rule.groupId} className="flex items-center gap-2 py-2">
                    <Users size={16} className="shrink-0 text-accent-primary" />
                    <span className="min-w-0 flex-1 truncate text-sm text-tx-primary">{rule.groupName}</span>
                    <span className="rounded-lg bg-app-hover px-2 py-1 text-xs text-tx-secondary">{roleLabel(rule.rolePreset)}</span>
                    <button type="button" disabled={managementDisabled} onClick={() => void revokeGroup(rule)}
                      aria-label={t("knowledgeTreePermissions.groupRevokeTitle", { name: rule.groupName })}
                      className="rounded-lg p-2 text-tx-tertiary hover:bg-red-500/10 hover:text-red-500 disabled:opacity-40">
                      {savingKey === `group:${rule.groupId}` ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                    </button>
                  </div>
                ))}
              </div>
            )}

            {showAddMember && (
              <div className="nowen-perm-drop mt-3 rounded-2xl border border-accent-primary/25 bg-accent-primary/[0.04] p-3">
                <div className="flex flex-col gap-2 sm:flex-row">
                  <div className="relative min-w-0 flex-1">
                    {selectedUser ? (
                      <div className="flex h-10 items-center gap-2 rounded-xl border border-accent-primary bg-app-bg px-3">
                        <div className="nowen-perm-badge flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-primary/10 text-xs font-semibold text-accent-primary">
                          {userName(selectedUser).slice(0, 1).toLocaleUpperCase()}
                        </div>
                        <span className="min-w-0 flex-1 truncate text-sm text-tx-primary">{userName(selectedUser)}</span>
                        <button type="button" onClick={() => { setSelectedUser(null); setCandidateOpen(true); }} className="rounded-full p-1 text-tx-tertiary hover:bg-app-hover" aria-label={t("knowledgeTreePermissions.reselect")}>
                          <X size={14} />
                        </button>
                      </div>
                    ) : (
                      <div className="flex h-10 items-center gap-2 rounded-xl border border-app-border bg-app-bg px-3 focus-within:border-accent-primary focus-within:ring-2 focus-within:ring-accent-primary/15">
                        <Search size={15} className="text-tx-tertiary" />
                        <input
                          value={userQuery}
                          disabled={!canManageMembers}
                          onChange={(event) => { setUserQuery(event.target.value); setActiveCandidateIndex(-1); setCandidateOpen(true); }}
                          onFocus={() => setCandidateOpen(true)}
                          onKeyDown={(event) => {
                            if (event.key === "ArrowDown") { event.preventDefault(); setActiveCandidateIndex((index) => Math.min(index + 1, userCandidates.length - 1)); }
                            if (event.key === "ArrowUp") { event.preventDefault(); setActiveCandidateIndex((index) => Math.max(index - 1, -1)); }
                            if (event.key === "Escape") { event.stopPropagation(); setCandidateOpen(false); }
                            if (event.key === "Enter" && activeCandidateIndex >= 0) { event.preventDefault(); const candidate = userCandidates[activeCandidateIndex]; if (candidate) { setSelectedUser(candidate); setCandidateOpen(false); } }
                          }}
                          aria-activedescendant={activeCandidateIndex >= 0 ? `knowledge-user-candidate-${activeCandidateIndex}` : undefined}
                          autoFocus={focusUserPicker}
                          placeholder={t("knowledgeTreePermissions.searchUsers")}
                          className="min-w-0 flex-1 bg-transparent text-sm text-tx-primary outline-none placeholder:text-tx-tertiary disabled:cursor-not-allowed"
                        />
                        {candidateLoading && <Loader2 size={15} className="animate-spin text-tx-tertiary" />}
                      </div>
                    )}
                    {!selectedUser && candidateOpen && canManageMembers && (
                      <div role="listbox" className="nowen-floating-pop absolute left-0 right-0 top-11 z-20 max-h-56 overflow-y-auto rounded-2xl border border-app-border bg-app-surface py-1 shadow-popover">
                        {candidateLoading && userCandidates.length === 0 ? (
                          <div className="flex items-center justify-center gap-2 px-3 py-6 text-sm text-tx-tertiary"><Loader2 size={16} className="animate-spin" />{t("knowledgeTreePermissions.loading")}</div>
                        ) : userCandidates.length === 0 ? (
                          <div className="px-3 py-6 text-center text-sm text-tx-tertiary">{t("knowledgeTreePermissions.noCandidates")}</div>
                        ) : userCandidates.map((user) => (
                          <button
                            key={user.id}
                            id={`knowledge-user-candidate-${userCandidates.indexOf(user)}`}
                            role="option"
                            aria-selected={userCandidates.indexOf(user) === activeCandidateIndex}
                            type="button"
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => { setSelectedUser(user); setCandidateOpen(false); }}
                            className={`flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-app-hover ${userCandidates.indexOf(user) === activeCandidateIndex ? "bg-app-hover" : ""}`}
                          >
                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-primary/10 text-xs font-semibold text-accent-primary">
                              {userName(user).slice(0, 1).toLocaleUpperCase()}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-sm font-medium text-tx-primary">{userName(user)}</div>
                              <div className="truncate text-xs text-tx-tertiary">@{user.username}</div>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <select
                    value={role}
                    disabled={managementDisabled}
                    onChange={(event) => setRole(event.target.value as KnowledgeRolePreset)}
                    className={`h-10 rounded-xl border bg-app-bg px-3 text-sm disabled:cursor-not-allowed disabled:opacity-40 sm:w-32 ${role === "deny" ? "border-red-500/40 text-red-500" : "border-app-border text-tx-primary"}`}
                  >
                    {ROLE_OPTIONS.map((preset) => <option key={preset} value={preset}>{roleLabel(preset)}</option>)}
                  </select>
                  <button type="button" disabled={!selectedUser || managementDisabled} onClick={() => void addMember()} className="nowen-perm-pill flex h-10 min-w-20 items-center justify-center rounded-xl bg-accent-primary px-4 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-40">
                    {savingKey === "add" ? <Loader2 size={16} className="animate-spin" /> : t("knowledgeTreePermissions.add")}
                  </button>
                </div>
                <p className={`mt-2 text-xs ${role === "deny" ? "text-red-500" : "text-tx-tertiary"}`}>{t("knowledgeTreePermissions.rolePreview", { role: roleLabel(role), description: roleDescription(role) })}</p>
              </div>
            )}

            <div className="mt-3 overflow-hidden rounded-2xl border border-app-border">
              {rows.length >= 5 && (
                <div className="flex h-10 items-center gap-2 border-b border-app-border bg-app-hover/25 px-3 sm:px-4">
                  <Search size={14} className="text-tx-tertiary" />
                  <input value={memberSearch} onChange={(event) => setMemberSearch(event.target.value)} placeholder={t("knowledgeTreePermissions.searchRules")} className="min-w-0 flex-1 bg-transparent text-sm text-tx-primary outline-none placeholder:text-tx-tertiary" />
                  {memberSearch && <button type="button" onClick={() => setMemberSearch("")} className="rounded-full p-1 text-tx-tertiary hover:bg-app-hover" aria-label={t("knowledgeTreePermissions.clearSearch")}><X size={14} /></button>}
                </div>
              )}

              {loading ? (
                <div className="flex justify-center py-12"><Loader2 size={20} className="animate-spin text-tx-tertiary" /></div>
              ) : rows.length === 0 && groupRules.length > 0 ? null : rows.length === 0 ? (
                restricted ? (
                  <PermissionEmptyScene
                    title={t("knowledgeTreePermissions.emptyRestrictedTitle")}
                    hint={t("knowledgeTreePermissions.emptyRestrictedHint")}
                  />
                ) : (
                  <PermissionEmptyScene
                    title={t("knowledgeTreePermissions.emptyInheritTitle")}
                    hint={t("knowledgeTreePermissions.emptyInheritHint")}
                  />
                )
              ) : filteredRows.length === 0 ? (
                <div className="px-4 py-10 text-center text-sm text-tx-tertiary">{t("knowledgeTreePermissions.noMatches")}</div>
              ) : filteredRows.map((row, index) => {
                const isCurrentUser = row.userId === currentUser?.id;
                const isDenied = row.rolePreset === "deny";
                return (
                  <div
                    key={row.userId}
                    className={`nowen-perm-row flex flex-wrap items-center gap-3 border-b border-app-border px-3 py-2.5 last:border-b-0 sm:flex-nowrap sm:px-4 ${isDenied ? "bg-red-500/[0.03]" : "hover:bg-app-hover/30"}`}
                    style={{ animationDelay: `${Math.min(index, 10) * 30}ms` }}
                  >
                    <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${isDenied ? "bg-red-500/10 text-red-500" : "bg-accent-primary/10 text-accent-primary"}`}>
                      {memberName(row).slice(0, 1).toLocaleUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1 basis-[calc(100%-52px)] sm:basis-auto">
                      <div className="flex items-center gap-2 truncate text-sm font-medium text-tx-primary">
                        <span className="truncate">{memberName(row)}</span>
                        {isCurrentUser && <span className="rounded-full bg-app-hover px-1.5 py-0.5 text-[10px] font-normal text-tx-tertiary">{t("knowledgeTreePermissions.you")}</span>}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-tx-tertiary">{roleDescription(row.rolePreset)}</div>
                    </div>
                    <select
                      value={row.rolePreset}
                      disabled={managementDisabled || isCurrentUser}
                      onChange={(event) => void updateMemberRole(row, event.target.value as KnowledgeRolePreset)}
                      aria-label={t("knowledgeTreePermissions.memberRole", { name: memberName(row) })}
                      className={`ml-12 h-8 rounded-full border bg-app-bg px-2.5 text-xs disabled:cursor-not-allowed disabled:opacity-40 sm:ml-0 sm:w-28 ${isDenied ? "border-red-500/30 text-red-500" : "border-app-border text-tx-primary"}`}
                    >
                      {ROLE_OPTIONS.map((preset) => <option key={preset} value={preset}>{roleLabel(preset)}</option>)}
                    </select>
                    <button
                      type="button"
                      disabled={managementDisabled || isCurrentUser}
                      onClick={() => void removeRule(row)}
                      className="rounded-full p-2 text-tx-tertiary hover:bg-red-500/10 hover:text-red-500 disabled:cursor-not-allowed disabled:opacity-40"
                      aria-label={t("knowledgeTreePermissions.removeMemberRule", { name: memberName(row) })}
                    >
                      {savingKey === row.userId ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={14} />}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          <details className="nowen-perm-details mt-4 rounded-xl border border-dashed border-app-border">
            <summary className="flex cursor-pointer select-none items-center gap-2 px-3.5 py-2.5 text-sm text-tx-secondary hover:text-tx-primary">
              <ChevronRight size={14} className="nowen-perm-caret text-tx-tertiary" />
              {t("knowledgeTreePermissions.roleHelp")}
              <span className="truncate text-xs text-tx-tertiary">{t("knowledgeTreePermissions.roleOverview")}</span>
            </summary>
            <div className="nowen-perm-drop grid grid-cols-1 gap-1.5 px-3.5 pb-3 text-xs sm:grid-cols-2">
              {ROLE_OPTIONS.map((preset) => (
                <div key={preset} className={`flex items-baseline gap-2 rounded-lg px-2.5 py-1.5 ${preset === "deny" ? "bg-red-500/[0.06]" : "bg-app-hover/40"}`}>
                  <span className={`shrink-0 font-medium ${preset === "deny" ? "text-red-500" : "text-tx-secondary"}`}>{roleLabel(preset)}</span>
                  <span className="text-tx-tertiary">{roleDescription(preset)}</span>
                </div>
              ))}
            </div>
          </details>

          {canManageMembers && node.workspaceId && workspaceMembers.length > 0 && (
            <section className="mt-2 rounded-xl border border-dashed border-app-border">
              <button
                type="button"
                aria-expanded={showDiagnosis}
                onClick={() => {
                  setShowDiagnosis((prev) => {
                    const next = !prev;
                    if (next && !diagUserId && workspaceMembers[0]) {
                      setDiagUserId(workspaceMembers[0].userId);
                    }
                    return next;
                  });
                }}
                className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left text-sm text-tx-secondary hover:text-tx-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary"
              >
                <ChevronRight size={14} className={`text-tx-tertiary transition-transform duration-normal ease-enter ${showDiagnosis ? "rotate-90" : ""}`} />
                {t("knowledgeTreePermissions.diagnosis")}
                <span className="truncate text-xs text-tx-tertiary">{t("knowledgeTreePermissions.diagnosisHint")}</span>
                <Stethoscope size={14} className="ml-auto shrink-0 text-tx-tertiary" />
              </button>

              {showDiagnosis && (
                <div className="nowen-perm-drop space-y-3 px-3.5 pb-3.5">
                  <select
                    id="knowledge-perm-diag-user"
                    aria-label={t("knowledgeTreePermissions.diagnosisSelect")}
                    value={diagUserId}
                    onChange={(event) => setDiagUserId(event.target.value)}
                    className="h-9 w-full rounded-xl border border-app-border bg-app-bg px-3 text-xs text-tx-primary"
                  >
                    <option value="">{t("knowledgeTreePermissions.chooseMember")}</option>
                    {workspaceMembers.map((member) => (
                      <option key={member.userId} value={member.userId}>
                        {t("knowledgeTreePermissions.workspaceRoleOption", { name: member.username, role: t(`workspaceMembers.roles.${member.role}`, { defaultValue: member.role }) })}
                      </option>
                    ))}
                  </select>

                  {diagLoading ? (
                    <div className="flex items-center gap-2 py-2 text-xs text-tx-tertiary" role="status">
                      <Loader2 size={14} className="animate-spin" />
                      {t("knowledgeTreePermissions.diagnosing")}
                    </div>
                  ) : diagnosis ? (
                    <div className="space-y-2.5 rounded-xl border border-app-border bg-app-surface p-3" role="status" aria-live="polite">
                      <div className="text-xs leading-5 text-tx-primary">
                        <span className="font-semibold">{diagnosis.user.displayName || diagnosis.user.username}</span>
                        {" · "}
                        <span>{diagnosisExplanation}</span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                        {CAPABILITY_ITEMS.map((cap) => {
                          const allowed = diagnosis.effective.capabilities[cap];
                          const label = t(`knowledgeTreePermissions.capabilities.${cap}`);
                          return (
                            <div
                              key={cap}
                              aria-label={t("knowledgeTreePermissions.capabilityStatus", { label, status: allowed ? t("knowledgeTreePermissions.allowed") : t("knowledgeTreePermissions.notAllowed") })}
                              className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ${
                                allowed
                                  ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                                  : "bg-app-hover/60 text-tx-tertiary"
                              }`}
                            >
                              {allowed ? <Check size={13} /> : <X size={13} />}
                              <span>{label}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </section>
          )}
        </main>
      </div>
    </div>,
    document.body,
  );
}
