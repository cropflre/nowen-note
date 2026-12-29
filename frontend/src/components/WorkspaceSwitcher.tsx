/**
 * WorkspaceSwitcher - 工作区切换器（Phase 1 多用户协作）
 *
 * 功能：
 *   - 下拉列出当前用户的所有工作区（含个人空间）
 *   - 切换后触发全局数据重载
 *   - 快捷入口：创建工作区、加入工作区（输入邀请码）
 *   - 管理成员入口
 */
import React, { useCallback, useEffect, useRef, useState, useId } from "react";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import {
  Plus,
  ChevronDown,
  Users,
  LayoutDashboard,
  LogIn,
  X,
  Pencil,
  Trash2,
  Loader2,
  Upload,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import appI18n from "@/i18n";
import type { TFunction } from "i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, getCurrentWorkspace, setCurrentWorkspace } from "@/lib/api";
import { Workspace } from "@/types";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { realtime } from "@/lib/realtime";
import { MembersPanel } from "@/components/lazyDialogs";
import WorkspaceLifecycleReview from "@/components/WorkspaceLifecycleReview";
import { WorkspaceBackupRecovery } from "@/components/WorkspaceBackupActions";
import WorkspaceIconField, { DEFAULT_WORKSPACE_ICON } from "@/components/WorkspaceIconField";
import ContextMenu, { ContextMenuItem } from "@/components/ContextMenu";
import { useContextMenu } from "@/hooks/useContextMenu";
import { MobileBackClose, useMobileBackClose } from "@/hooks/useMobileBackClose";

interface WorkspaceSwitcherProps {
  /** 切换后父组件触发的回调，通常是 reload 数据 */
  onWorkspaceChange?: (workspaceId: string) => void;
  collapsed?: boolean;
}

function workspaceSubtitle(t: TFunction, workspace: Workspace): string {
  const role = workspace.role ? t(`workspaceMembers.roles.${workspace.role}`) : t("workspaceSwitcher.member");
  if (workspace.archivedAt) return `${role} · ${t("workspaceManagement.lifecycle.archivedLabel")}`;
  if (workspace.ownerId?.startsWith("sync-remote-")) return t("desktopSyncPanel.replicaRole", { role });
  return workspace.memberCount == null
    ? role
    : `${role} · ${t("workspaceMembers.membersCount", { count: workspace.memberCount })}`;
}

// The server currently returns these specific legacy Chinese error messages.
// Resolve them into UI strings in the selected language; never show an untranslated
// generic error or discard the invitation's actual failure reason.
function localizedWorkspaceError(t: TFunction, error: unknown, fallbackKey: string): string {
  const failure = error as { code?: string; message?: string } | null;
  if (failure?.code === "INVALID_WORKSPACE_ICON") return t("workspaceSwitcher.invalidIcon");
  switch (failure?.message) {
    case "工作区名称不能为空": return t("workspaceSwitcher.nameRequired");
    case "邀请码不能为空": return t("workspaceSwitcher.inviteRequired");
    case "邀请码无效": return t("workspaceSwitcher.inviteInvalid");
    case "邀请码已过期": return t("workspaceSwitcher.inviteExpired");
    case "邀请码使用次数已用尽": return t("workspaceSwitcher.inviteExhausted");
  }
  return t(fallbackKey);
}

export default function WorkspaceSwitcher({ onWorkspaceChange, collapsed }: WorkspaceSwitcherProps) {
  const { t } = useTranslation();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [current, setCurrent] = useState<string>(getCurrentWorkspace());
  const [open, setOpen] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [showJoin, setShowJoin] = useState(false);
  const [showRecovery, setShowRecovery] = useState(false);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [showMembers, setShowMembers] = useState<string | null>(null);
  const [memberPanelTab, setMemberPanelTab] = useState<"members" | "overview">("members");
  const [isAdmin, setIsAdmin] = useState(false);
  const [editing, setEditing] = useState<Workspace | null>(null);
  const [deleting, setDeleting] = useState<Workspace | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dropdownId = useId();
  const reduceMotion = useReducedMotion();
  const { menu, menuRef, openMenu, closeMenu } = useContextMenu();

  const loadWorkspaces = useCallback(async () => {
    try {
      const list = await api.getWorkspaces();
      setWorkspaces(list.map((workspace) => ({
        ...workspace,
        icon: workspace.icon || DEFAULT_WORKSPACE_ICON,
      })));
    } catch (e: any) {
      console.error("[WorkspaceSwitcher] load failed", e);
    }
  }, []);

  useEffect(() => {
    void loadWorkspaces();
  }, [loadWorkspaces]);

  // 其他入口（如手机精简模式）也可以切换工作区。
  useEffect(() => {
    const syncCurrent = () => {
      setCurrent(getCurrentWorkspace());
      setOpen(false);
    };
    window.addEventListener("nowen:workspace-changed", syncCurrent);
    return () => window.removeEventListener("nowen:workspace-changed", syncCurrent);
  }, []);

  // 工作区资料（名称、描述、图标）更新后，所有在线成员都会收到该消息。
  // 当前窗口及同账号的其他窗口统一重新拉取，避免图标只在编辑弹窗里更新。
  useEffect(() => realtime.on("workspace:updated", (payload) => {
    if (payload?.workspaceId || payload?.workspace?.id) void loadWorkspaces();
  }), [loadWorkspaces]);

  // 实时监听成员变更（新增、角色调整、移除、删除工作区、Owner 转让）。
  // 若当前所在工作区被移除或删除，立即安全退回个人空间并提示，避免继续操作触发 403。
  useEffect(() => realtime.on("workspace:membership-changed", (payload: { workspaceId?: string; workspaceName?: string; action?: string }) => {
    void loadWorkspaces();
    const affectedId = payload?.workspaceId;
    const action = payload?.action;
    if (!affectedId) return;
    // A dialog opened from another workspace must also disappear when access changes.
    if (action === "removed" || action === "deleted" || action === "role_updated" || action === "owner_transferred") {
      setShowMembers((openId) => openId === affectedId ? null : openId);
    }
    if ((action === "removed" || action === "deleted") && getCurrentWorkspace() === affectedId) {
      setCurrent("personal");
      setCurrentWorkspace("personal");
      onWorkspaceChange?.("personal");
      window.dispatchEvent(new CustomEvent("nowen:workspace-changed", { detail: { workspaceId: "personal" } }));
      const name = payload?.workspaceName || appI18n.t("workspaceSwitcher.currentWorkspace");
      toast.info(appI18n.t(action === "deleted" ? "workspaceSwitcher.workspaceDeleted" : "workspaceSwitcher.workspaceRemoved", { name }));
    } else if (action === "added" && payload?.workspaceName) {
      toast.success(appI18n.t("workspaceSwitcher.workspaceJoined", { name: payload.workspaceName }));
    } else if (action === "owner_transferred" && payload?.workspaceName) {
      toast.info(appI18n.t("workspaceSwitcher.ownerTransferred", { name: payload.workspaceName }));
    }
  }), [loadWorkspaces, onWorkspaceChange]);

  // 支持通过一键邀请链接（?joinWorkspace=CODE）自动加入工作区并清理地址栏参数
  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const joinCode = url.searchParams.get("joinWorkspace")?.trim();
    if (!joinCode) return;
    url.searchParams.delete("joinWorkspace");
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
    void (async () => {
      try {
        const res = await api.joinWorkspace(joinCode);
        await loadWorkspaces();
        const targetId = res.workspace?.id || res.workspaceId;
        if (res.alreadyMember) {
          toast.info(appI18n.t("workspaceSwitcher.alreadyMember"));
        } else {
          toast.success(appI18n.t("workspaceSwitcher.workspaceJoined", { name: res.workspace?.name || appI18n.t("workspaceSwitcher.currentWorkspace") }));
        }
        if (targetId) {
          setCurrent(targetId);
          setCurrentWorkspace(targetId);
          onWorkspaceChange?.(targetId);
          window.dispatchEvent(new CustomEvent("nowen:workspace-changed", { detail: { workspaceId: targetId } }));
        }
      } catch (err) {
        toast.error(localizedWorkspaceError(appI18n.t, err, "workspaceSwitcher.linkJoinFailed"));
      }
    })();
  }, [loadWorkspaces, onWorkspaceChange]);

  // 系统管理员（users.role='admin'）：可对任意工作区右键编辑/删除——后端中间件已对其旁路。
  useEffect(() => {
    let cancelled = false;
    api
      .getMe()
      .then((u) => {
        if (!cancelled) setIsAdmin((u as any)?.role === "admin");
      })
      .catch(() => {
        if (!cancelled) setIsAdmin(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useMobileBackClose(open, () => setOpen(false));

  // 点击外部关闭下拉
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); triggerRef.current?.focus(); }
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onClick); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const switchTo = (id: string) => {
    if (id === current) {
      setOpen(false);
      return;
    }
    setCurrent(id);
    setCurrentWorkspace(id);
    setOpen(false);
    onWorkspaceChange?.(id);
    // 触发页面重载以刷新所有数据
    window.dispatchEvent(new CustomEvent("nowen:workspace-changed", { detail: { workspaceId: id } }));
  };

  const currentWs = workspaces.find((w) => w.id === current);
  const displayName = current === "personal" ? t("auditI18n.myNotes") : currentWs?.name || t("auditI18n.myNotes");
  const displayIcon = current === "personal" ? "🏠" : currentWs?.icon || DEFAULT_WORKSPACE_ICON;

  // 在入口按钮（展开/收起态）上右键当前工作区时，直接弹出对应右键菜单。
  // 个人空间没有可管理选项，不弹菜单（避免空菜单）。
  const handleEntryContextMenu = (e: React.MouseEvent) => {
    if (current === "personal") return;
    const target = workspaces.find((w) => w.id === current);
    if (!target) return;
    const canManage = target.role === "owner" || target.role === "admin" || isAdmin;
    if (!canManage) return;
    e.preventDefault();
    e.stopPropagation();
    openMenu(e, target.id, "workspace");
  };

  function renderContextMenuAndDialogs() {
    return (
      <>
        {showMembers && (
          <MembersPanel
            workspaceId={showMembers}
            initialTab={memberPanelTab}
            onClose={() => {
              setShowMembers(null);
              setMemberPanelTab("members");
              void loadWorkspaces();
            }}
          />
        )}
        {(() => {
          if (!menu.isOpen || menu.targetType !== "workspace" || !menu.targetId) return null;
          const target = workspaces.find((w) => w.id === menu.targetId);
          if (!target) return null;
          const canManage = target.role === "owner" || target.role === "admin" || isAdmin;
          const canEdit = target.role === "owner" || target.role === "admin" || isAdmin;
          const canDelete = target.role === "owner" || isAdmin;
          const items: ContextMenuItem[] = [];
          if (canManage) {
            items.push({
              id: "members",
              label: t("workspaceSwitcher.contextMenu.manageMembers", "管理成员"),
              icon: <Users className="w-3.5 h-3.5" />,
            });
          }
          if (canEdit) {
            if (items.length > 0) items.push({ id: "sep1", label: "", separator: true });
            items.push({
              id: "edit",
              label: t("workspaceSwitcher.contextMenu.edit", "编辑团队空间"),
              icon: <Pencil className="w-3.5 h-3.5" />,
            });
          }
          if (canDelete) {
            items.push({
              id: "delete",
              label: t("workspaceManagement.lifecycle.manageAction"),
              icon: <Trash2 className="w-3.5 h-3.5" />,
              danger: true,
            });
          }
          if (items.length === 0) return null;
          return (
            <ContextMenu
              isOpen={menu.isOpen}
              x={menu.x}
              y={menu.y}
              items={items}
              menuRef={menuRef}
              header={target.name}
              onAction={(actionId) => {
                closeMenu();
                if (actionId === "members") {
                  setMemberPanelTab("members");
                  setShowMembers(target.id);
                } else if (actionId === "edit") {
                  setEditing(target);
                } else if (actionId === "delete") {
                  setDeleting(target);
                }
              }}
            />
          );
        })()}
        {editing && (
          <EditWorkspaceDialog
            workspace={editing}
            onClose={() => setEditing(null)}
            onSaved={(saved) => {
              setEditing(null);
              setWorkspaces((previous) => previous.map((workspace) => (
                workspace.id === saved.id
                  ? { ...workspace, ...saved, icon: saved.icon || DEFAULT_WORKSPACE_ICON }
                  : workspace
              )));
              void loadWorkspaces();
            }}
          />
        )}
        {deleting && (
          <DeleteWorkspaceDialog
            workspace={deleting}
            onClose={() => setDeleting(null)}
            onArchived={() => { setDeleting(null); void loadWorkspaces(); }}
            onDeleted={() => {
              const removedId = deleting.id;
              setDeleting(null);
              if (current === removedId) {
                setCurrent("personal");
                setCurrentWorkspace("personal");
                onWorkspaceChange?.("personal");
                window.dispatchEvent(
                  new CustomEvent("nowen:workspace-changed", {
                    detail: { workspaceId: "personal" },
                  }),
                );
              }
              void loadWorkspaces();
            }}
          />
        )}
      </>
    );
  }

  return (
    <>
      <div ref={ref} className="relative min-w-0">
        <button
          ref={triggerRef}
          data-workspace-switcher-trigger=""
          type="button"
          aria-expanded={open}
          aria-controls={open ? dropdownId : undefined}
          aria-label={displayName}
          title={displayName}
          onClick={() => setOpen((v) => !v)}
          onContextMenu={handleEntryContextMenu}
          className={cn(
            "w-full min-w-0 flex items-center min-h-10 rounded-xl border border-border",
            "bg-background hover:bg-accent transition-colors text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary motion-reduce:transition-none",
            collapsed ? "justify-center p-2" : "gap-2 px-3 py-2",
          )}
        >
          <span className="shrink-0 text-lg">{displayIcon}</span>
          {!collapsed && <div className="flex-1 text-left truncate">
            <div className="font-medium truncate">{displayName}</div>
            {currentWs && (
              <div className="truncate text-xs text-muted-foreground">
                {workspaceSubtitle(t, currentWs)}
              </div>
            )}
          </div>}
          {!collapsed && <ChevronDown aria-hidden className={cn("h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-180")} />}
        </button>

        <AnimatePresence>
          {open && (
            <motion.div
              id={dropdownId}
              initial={reduceMotion ? false : { opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: reduceMotion ? 0 : -6 }}
              transition={{ duration: reduceMotion ? 0 : 0.18 }}
              className={cn("absolute mt-1 bg-popover border border-border rounded-xl shadow-lg z-50 overflow-hidden", collapsed ? "left-full top-0 w-[min(18rem,calc(100vw-4rem))] ml-2" : "top-full left-0 right-0")}
            >
              <div className="max-h-[min(320px,55dvh)] overflow-auto overscroll-contain py-1">
                {/* 个人空间 */}
                <WorkspaceItem
                  icon="🏠"
                  name={t("auditI18n.myNotes")}
                  subtitle={t("auditI18n.personalContent")}
                  active={current === "personal"}
                  onClick={() => switchTo("personal")}
                />
                {workspaces.length > 0 && (
                  <div className="mx-2 my-1 border-t border-border" />
                )}
                {workspaces.map((w) => (
                  <WorkspaceItem
                    key={w.id}
                    icon={w.icon || DEFAULT_WORKSPACE_ICON}
                    name={w.name}
                    subtitle={workspaceSubtitle(t, w)}
                    active={current === w.id}
                    onClick={() => switchTo(w.id)}
                    onOverview={() => {
                      setOpen(false);
                      setMemberPanelTab("overview");
                      setShowMembers(w.id);
                    }}
                    onManage={
                      w.role === "owner" || w.role === "admin" || isAdmin
                        ? () => {
                            setOpen(false);
                            setMemberPanelTab("members");
                            setShowMembers(w.id);
                          }
                        : undefined
                    }
                    onContextMenu={(e) => {
                      // 只有 owner / 工作区 admin / 系统管理员 才有右键菜单。
                      if (w.role === "owner" || w.role === "admin" || isAdmin) {
                        openMenu(e, w.id, "workspace");
                      }
                    }}
                  />
                ))}
              </div>
              <div className="border-t border-border p-1">
                <button
                  className="w-full flex items-center gap-2 min-h-10 px-2 py-1.5 text-sm rounded-lg hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary motion-reduce:transition-none"
                  onClick={() => {
                    setOpen(false);
                    setShowCreate(true);
                  }}
                >
                  <Plus className="w-4 h-4" />
                  {t("workspaceSwitcher.createTitle")}
                </button>
                <button
                  className="w-full flex items-center gap-2 min-h-10 px-2 py-1.5 text-sm rounded-lg hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary motion-reduce:transition-none"
                  onClick={() => {
                    setOpen(false);
                    setShowJoin(true);
                  }}
                >
                  <LogIn className="w-4 h-4" />
                  {t("workspaceSwitcher.joinAction")}
                </button>
                <button type="button" className="w-full flex items-center gap-2 px-2 py-1.5 text-sm rounded hover:bg-accent"
                  onClick={()=>{setOpen(false);setShowRecovery(true);}}>
                  <Upload className="w-4 h-4"/>{t("workspaceManagement.backup.openRestore")}
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {showCreate && (
        <CreateWorkspaceDialog
          onClose={() => setShowCreate(false)}
          onCreated={(ws) => {
            setShowCreate(false);
            const normalized = { ...ws, icon: ws.icon || DEFAULT_WORKSPACE_ICON };
            setWorkspaces((previous) => [
              ...previous.filter((workspace) => workspace.id !== normalized.id),
              normalized,
            ]);
            switchTo(ws.id);
            void loadWorkspaces();
          }}
        />
      )}

      {showJoin && (
        <JoinWorkspaceDialog
          onClose={() => setShowJoin(false)}
          onJoined={(workspaceId) => {
            setShowJoin(false);
            void loadWorkspaces();
            switchTo(workspaceId);
          }}
        />
      )}

      {showRecovery && <Modal title={t("workspaceManagement.backup.openRestore")} onClose={()=>{if(!recoveryBusy)setShowRecovery(false);}} heightClass="max-h-[80vh]">
        <WorkspaceBackupRecovery onBusy={setRecoveryBusy} onRecovered={id=>{setShowRecovery(false);void loadWorkspaces();switchTo(id);}}/>
      </Modal>}
      {renderContextMenuAndDialogs()}
    </>
  );
}

/* ========== 下拉项 ========== */
function WorkspaceItem({
  icon,
  name,
  subtitle,
  active,
  onClick,
  onManage,
  onOverview,
  onContextMenu,
}: {
  icon: string;
  name: string;
  subtitle: string;
  active: boolean;
  onClick: () => void;
  onManage?: () => void;
  onOverview?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-1 px-1 mx-1 rounded-lg group",
        active ? "bg-accent" : "hover:bg-accent/60",
      )}
      onContextMenu={onContextMenu}
    >
      <button type="button" onClick={onClick} aria-current={active ? "true" : undefined}
        title={name} className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1 py-2 min-h-11 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
        <span className="shrink-0 text-lg" aria-hidden>{icon}</span>
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-medium truncate">{name}</span>
          <span className="block text-xs text-muted-foreground truncate">{subtitle}</span>
        </span>
      </button>
      {onOverview && (
        <button
          type="button"
          className="shrink-0 flex items-center justify-center min-h-10 min-w-10 rounded-lg hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          onClick={(e) => { e.stopPropagation(); onOverview(); }}
          title={t("workspaceMembers.panel.teamOverview.title")}
          aria-label={t("workspaceMembers.panel.teamOverview.openNamed", { name })}
        >
          <LayoutDashboard className="w-4 h-4" />
        </button>
      )}
      {onManage && (
        <button
          type="button"
          className="shrink-0 flex items-center justify-center min-h-10 min-w-10 rounded-lg hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          onClick={(e) => {
            e.stopPropagation();
            onManage();
          }}
          title={t("workspaceSwitcher.contextMenu.manageMembers")}
          aria-label={t("workspaceSwitcher.contextMenu.manageMembers")}
        >
          <Users className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
}

/* ========== 创建工作区对话框 ========== */
function CreateWorkspaceDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (ws: Workspace) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [icon, setIcon] = useState(DEFAULT_WORKSPACE_ICON);
  const [loading, setLoading] = useState(false);

  const handleCreate = async () => {
    if (!name.trim()) {
      toast.error(t("workspaceSwitcher.nameRequired"));
      return;
    }
    setLoading(true);
    try {
      const ws = await api.createWorkspace({ name: name.trim(), description, icon });
      toast.success(t("workspaceSwitcher.createSuccess"));
      onCreated(ws);
    } catch (e: any) {
      toast.error(localizedWorkspaceError(t, e, "workspaceSwitcher.createFailed"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal title={t("workspaceSwitcher.createTitle")} onClose={onClose}>
      <div className="space-y-4">
        <WorkspaceIconField
          icon={icon}
          onChange={setIcon}
          disabled={loading}
          label={t("workspaceManagement.fieldIcon")}
        />
        <div>
          <label className="text-sm mb-1 block">
            {t("workspaceManagement.fieldName")} <span className="text-destructive">*</span>
          </label>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("workspaceSwitcher.namePlaceholder")}
            autoFocus
          />
        </div>
        <div>
          <label className="text-sm mb-1 block">{t("workspaceSwitcher.descriptionOptional")}</label>
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("workspaceSwitcher.descriptionPlaceholder")}
          />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={onClose} disabled={loading}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleCreate} disabled={loading || !name.trim()}>
            {loading ? t("workspaceSwitcher.creating") : t("workspaceSwitcher.create")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/* ========== 加入工作区对话框 ========== */
function JoinWorkspaceDialog({
  onClose,
  onJoined,
}: {
  onClose: () => void;
  onJoined: (workspaceId: string) => void;
}) {
  const { t } = useTranslation();
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);

  const handleJoin = async () => {
    if (!code.trim()) {
      toast.error(t("workspaceSwitcher.inviteRequired"));
      return;
    }
    setLoading(true);
    try {
      const res = await api.joinWorkspace(code.trim());
      if (res.alreadyMember) {
        toast.info(t("workspaceSwitcher.alreadyMember"));
        onJoined(res.workspaceId!);
      } else {
        toast.success(t("workspaceSwitcher.workspaceJoined", { name: res.workspace?.name || t("workspaceSwitcher.currentWorkspace") }));
        onJoined(res.workspace!.id);
      }
    } catch (e: any) {
      toast.error(localizedWorkspaceError(t, e, "workspaceSwitcher.joinFailed"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal title={t("workspaceSwitcher.joinTitle")} onClose={onClose}>
      <div className="space-y-3">
        <div>
          <label className="text-sm mb-1 block">{t("workspaceSwitcher.inviteCode")}</label>
          <Input
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="ABCDEF1234"
            autoFocus
            className="font-mono"
          />
          <p className="text-xs text-muted-foreground mt-1">{t("workspaceSwitcher.inviteHint")}</p>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={onClose} disabled={loading}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleJoin} disabled={loading}>
            {loading ? t("workspaceSwitcher.joining") : t("workspaceSwitcher.join")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/* ========== 编辑工作区对话框 ========== */
function EditWorkspaceDialog({
  workspace,
  onClose,
  onSaved,
}: {
  workspace: Workspace;
  onClose: () => void;
  onSaved: (workspace: Workspace) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(workspace.name);
  const [description, setDescription] = useState(workspace.description || "");
  const [icon, setIcon] = useState(workspace.icon || DEFAULT_WORKSPACE_ICON);
  const [loading, setLoading] = useState(false);

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error(t("workspaceManagement.fieldName", "名称"));
      return;
    }
    const payload: { name?: string; description?: string; icon?: string } = {};
    if (trimmed !== workspace.name) payload.name = trimmed;
    if (description !== (workspace.description || "")) payload.description = description;
    if (icon !== (workspace.icon || DEFAULT_WORKSPACE_ICON)) payload.icon = icon;
    if (Object.keys(payload).length === 0) {
      onClose();
      return;
    }
    setLoading(true);
    try {
      const saved = await api.updateWorkspace(workspace.id, payload);
      toast.success(t("workspaceManagement.saveSuccess", "已保存"));
      onSaved(saved);
    } catch (e: any) {
      toast.error(localizedWorkspaceError(t, e, "workspaceManagement.saveFailed"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      title={t("workspaceManagement.editTitle", { name: workspace.name, defaultValue: `编辑：${workspace.name}` })}
      onClose={() => !loading && onClose()}
    >
      <div className="space-y-4">
        <WorkspaceIconField
          icon={icon}
          onChange={setIcon}
          disabled={loading}
          label={t("workspaceManagement.fieldIcon", "图标")}
        />
        <div>
          <label className="text-sm mb-1 block">
            {t("workspaceManagement.fieldName", "名称")} {" "}
            <span className="text-destructive">*</span>
          </label>
          <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </div>
        <div>
          <label className="text-sm mb-1 block">
            {t("workspaceManagement.fieldDescription", "描述")}
          </label>
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={onClose} disabled={loading}>
            {t("common.cancel", "取消")}
          </Button>
          <Button onClick={handleSave} disabled={loading || !name.trim()}>
            {loading && <Loader2 className="w-3 h-3 animate-spin mr-1" />}
            {t("workspaceManagement.save", "保存")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/* ========== 删除工作区对话框 ========== */
function DeleteWorkspaceDialog({
  workspace, onClose, onDeleted, onArchived,
}: {
  workspace: Workspace;
  onClose: () => void;
  onDeleted: () => void;
  onArchived: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={t("workspaceManagement.lifecycle.title", { name: workspace.name })}
      onClose={() => !busy && onClose()} widthClass="max-w-lg">
      <WorkspaceLifecycleReview workspace={workspace} onClose={onClose} onDeleted={onDeleted}
        onChanged={onArchived} onBusy={setBusy} />
    </Modal>
  );
}

/* ========== 通用 Modal ========== */
export function Modal({
  title,
  children,
  onClose,
  widthClass = "max-w-md",
  heightClass,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  widthClass?: string;
  /**
   * 可选的高度约束。不传 → 内容自然高度；传如 "h-[80vh]" / "max-h-[80vh]" → 固定/限高
   * 弹窗，body 区域自动滚动。
   */
  heightClass?: string;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const reduceMotion = useReducedMotion();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Emoji Picker 自己先处理 Esc；避免一次按键同时关闭选择器和父弹窗。
      if (document.querySelector('[data-emoji-picker-open="true"]')) return;
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-2 sm:p-4"
      onClick={(event) => {
        // React Portal 内的 Emoji 点击会沿组件树冒泡；仅点击真实遮罩层时关闭。
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <MobileBackClose onBack={onClose} />
      <motion.div
        role="dialog" aria-modal="true" aria-labelledby={titleId}
        initial={reduceMotion ? false : { opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: reduceMotion ? 1 : 0.96 }}
        transition={{ duration: reduceMotion ? 0 : 0.18 }}
        className={cn(
          "bg-card border border-border rounded-2xl shadow-xl w-full flex flex-col min-w-0 max-h-[calc(100dvh-1rem)] sm:max-h-[calc(100dvh-2rem)] overflow-hidden",
          widthClass,
          heightClass,
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-border shrink-0">
          <h3 id={titleId} className="min-w-0 break-words font-semibold">{title}</h3>
          <button
            type="button" onClick={onClose}
            className="shrink-0 flex items-center justify-center min-h-10 min-w-10 rounded-lg hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            aria-label={t("common.close")}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        {/*
          body 区域：flex-1 + min-h-0 让其在设置了 heightClass 时能正确收缩并
          启用内部滚动；未设高度时（默认）仅按内容自然撑开，表现与旧版一致。
        */}
        <div className="p-3 sm:p-4 flex-1 min-h-0 overflow-auto overscroll-contain">{children}</div>
      </motion.div>
    </div>
  );
}
