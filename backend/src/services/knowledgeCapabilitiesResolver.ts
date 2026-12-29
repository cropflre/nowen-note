import type Database from "better-sqlite3";

import { getDb } from "../db/schema.js";
import { ensureKnowledgeTreeTables } from "../db/knowledgeTreeMigration.js";
import { prepareCached } from "../lib/preparedStatements.js";
import { hasWorkspaceGroupAcl } from "../db/workspaceGroupAclMigration.js";
import { memberQueryService } from "../queries/memberQueryService.js";
import { findNearestRestrictedKnowledgePolicy } from "./knowledgeAccessPolicy.js";
import { findNearestKnowledgeDenial } from "./knowledgeDenyPolicy.js";
import {
  KNOWLEDGE_ROLE_PRESETS,
  type EffectiveKnowledgeAccess,
  type KnowledgeCapabilities,
  type KnowledgeRolePreset,
} from "./knowledgeCapabilitiesCore.js";

/** 判断权限要用到的节点字段。 */
export type KnowledgeAccessNode = {
  id: string;
  userId: string;
  workspaceId: string | null;
  parentId: string | null;
  resourceType: "notebook" | "note" | "mindmap" | "file";
  resourceId: string;
  isDeleted: number;
};

type ResourceIdentity = {
  userId: string;
  workspaceId: string | null;
};

type AclRow = {
  groupId?: string;
  nodeId: string;
  rolePreset: KnowledgeRolePreset;
  canView: number;
  canComment: number;
  canCreate: number;
  canEdit: number;
  canDelete: number;
  canMove: number;
  canDownload: number;
  canReshare: number;
  canManageMembers: number;
  depth: number;
};

type KnowledgeAccessTreeLookup = {
  parentById: Map<string, string | null>;
  explicitAclByNodeId: Map<string, Omit<AclRow, "depth">>;
  groupAclByNodeId?: Map<string, Omit<AclRow, "depth">>;
  deniedNodeIds: Set<string>;
  restrictedNodeIds: Set<string>;
};

export type KnowledgeAccessPreload = {
  /** Whether the canonical resource row was already resolved in a batch query. */
  hasCanonicalIdentity?: boolean;
  /** Canonical owner/workspace from the underlying resource table, or null if absent. */
  canonicalIdentity?: ResourceIdentity | null;
  /** Cached workspaces.ownerId values by workspaceId for the current batch. */
  workspaceOwners?: Map<string, string | null>;
  /** Cached workspace_members.role values for the current user by workspaceId. */
  workspaceRoles?: Map<string, string | null>;
  /** Optional in-memory ancestor/ACL/deny/restricted maps for a single-scope listing. */
  treeLookup?: KnowledgeAccessTreeLookup;
};

type KnowledgeAccessResolveOptions = {
  /**
   * Evaluate the ACL attached to a soft-deleted knowledge-tree node.
   *
   * This is intentionally opt-in. Normal reads/edits must keep tombstones hidden;
   * only recycle-bin listing, restore and permanent-delete flows should enable it.
   */
  includeDeleted?: boolean;
  /**
   * Optional batch-preloaded ownership/ACL context to eliminate per-node SQL N+1
   * lookups when listing thousands of knowledge-tree nodes.
   */
  preloaded?: KnowledgeAccessPreload;
};

const NONE: KnowledgeCapabilities = {
  canView: false,
  canComment: false,
  canCreate: false,
  canEdit: false,
  canDelete: false,
  canMove: false,
  canDownload: false,
  canReshare: false,
  canManageMembers: false,
};

const warnedOwnershipMismatches = new Set<string>();

function clone(value: KnowledgeCapabilities): KnowledgeCapabilities {
  return { ...value };
}

function noAccess(nodeId: string, sourceNodeId: string | null = null): EffectiveKnowledgeAccess {
  return {
    nodeId,
    rolePreset: "none",
    capabilities: clone(NONE),
    source: "none",
    sourceNodeId,
  };
}

function readNode(db: Database.Database, nodeId: string): KnowledgeAccessNode | null {
  return (prepareCached(db, `
    SELECT id, userId, workspaceId, parentId, resourceType, resourceId, isDeleted
    FROM knowledge_tree_nodes WHERE id = ?
  `).get(nodeId) as KnowledgeAccessNode | undefined) || null;
}

/**
 * The unified tree mirrors ownership fields for fast listing, but the business resource remains
 * the canonical source of ownership. Historical migrations / ownership transfers can leave an
 * otherwise visible tree row with a stale userId. If permission resolution trusts only that mirror,
 * the real personal owner can lose canManageMembers as soon as a restricted ACL is created.
 *
 * Prefer the canonical resource identity whenever it still exists. This also prevents the inverse
 * security bug: a stale tree userId must never turn a collaborator into the owner of someone else's
 * note/folder.
 */
function readCanonicalResourceIdentity(
  db: Database.Database,
  node: KnowledgeAccessNode,
): ResourceIdentity | null {
  try {
    if (node.resourceType === "notebook") {
      return (prepareCached(db, "SELECT userId, workspaceId FROM notebooks WHERE id = ?")
        .get(node.resourceId) as ResourceIdentity | undefined) || null;
    }
    if (node.resourceType === "note") {
      return (prepareCached(db, "SELECT userId, workspaceId FROM notes WHERE id = ?")
        .get(node.resourceId) as ResourceIdentity | undefined) || null;
    }
    if (node.resourceType === "mindmap") {
      return (prepareCached(db, "SELECT userId, workspaceId FROM mindmaps WHERE id = ?")
        .get(node.resourceId) as ResourceIdentity | undefined) || null;
    }
    if (node.resourceType === "file") {
      return (prepareCached(db, "SELECT userId, workspaceId FROM attachments WHERE id = ?")
        .get(node.resourceId) as ResourceIdentity | undefined) || null;
    }
  } catch (error) {
    // Older databases can briefly resolve access while optional resource tables are still being
    // initialized. Falling back to the tree mirror preserves startup compatibility.
    console.warn(`[knowledge-access] canonical ownership lookup failed for ${node.id}:`, error);
  }
  return null;
}

function effectiveResourceIdentity(
  db: Database.Database,
  node: KnowledgeAccessNode,
  preloaded?: KnowledgeAccessPreload,
): ResourceIdentity {
  const canonical = preloaded?.hasCanonicalIdentity
    ? (preloaded.canonicalIdentity ?? null)
    : readCanonicalResourceIdentity(db, node);
  if (!canonical) return { userId: node.userId, workspaceId: node.workspaceId };

  if (canonical.userId !== node.userId || canonical.workspaceId !== node.workspaceId) {
    const warningKey = `${node.id}:${node.userId}:${node.workspaceId || "personal"}:${canonical.userId}:${canonical.workspaceId || "personal"}`;
    if (!warnedOwnershipMismatches.has(warningKey)) {
      warnedOwnershipMismatches.add(warningKey);
      console.warn("[knowledge-access] tree ownership mirror differs from canonical resource", {
        nodeId: node.id,
        resourceType: node.resourceType,
        resourceId: node.resourceId,
        treeUserId: node.userId,
        treeWorkspaceId: node.workspaceId,
        canonicalUserId: canonical.userId,
        canonicalWorkspaceId: canonical.workspaceId,
      });
    }
  }

  return canonical;
}

function resolvePreloadedAncestors(
  nodeId: string,
  lookup: KnowledgeAccessTreeLookup,
  allowGroups: boolean,
): {
  complete: boolean;
  explicit: AclRow | null;
  denial: { nodeId: string; depth: number } | null;
  restricted: { nodeId: string; depth: number } | null;
} {
  let explicit: AclRow | null = null;
  let denial: { nodeId: string; depth: number } | null = null;
  let restricted: { nodeId: string; depth: number } | null = null;
  const visited = new Set<string>();
  let current: string | null = nodeId;
  let depth = 0;

  while (current !== null) {
    if (visited.has(current)) break;
    if (!lookup.parentById.has(current)) {
      return { complete: false, explicit: null, denial: null, restricted: null };
    }
    visited.add(current);
    if (!explicit) {
      const acl = lookup.explicitAclByNodeId.get(current) || (allowGroups ? lookup.groupAclByNodeId?.get(current) : undefined);
      if (acl) explicit = { ...acl, depth };
    }
    if (!denial && lookup.deniedNodeIds.has(current)) {
      denial = { nodeId: current, depth };
    }
    if (!restricted && lookup.restrictedNodeIds.has(current)) {
      restricted = { nodeId: current, depth };
    }
    current = lookup.parentById.get(current) ?? null;
    depth += 1;
  }

  return { complete: true, explicit, denial, restricted };
}

function nearestExplicitAcl(db: Database.Database, nodeId: string, userId: string): AclRow | null {
  return (prepareCached(db, `
    WITH RECURSIVE ancestors(id, parentId, depth) AS (
      SELECT id, parentId, 0 FROM knowledge_tree_nodes WHERE id = ?
      UNION ALL
      SELECT parent.id, parent.parentId, ancestors.depth + 1
      FROM knowledge_tree_nodes parent
      JOIN ancestors ON parent.id = ancestors.parentId
    )
    SELECT acl.nodeId, acl.rolePreset,
           acl.canView, acl.canComment, acl.canCreate, acl.canEdit,
           acl.canDelete, acl.canMove, acl.canDownload, acl.canReshare,
           acl.canManageMembers, ancestors.depth
    FROM ancestors
    JOIN knowledge_tree_acl acl ON acl.nodeId = ancestors.id AND acl.userId = ?
    ORDER BY ancestors.depth ASC
    LIMIT 1
  `).get(nodeId, userId) as AclRow | undefined) || null;
}

/** Only an active, same-workspace member qualifies for a group grant. */
export function groupAclRow(grant: { nodeId: string; groupId: string; rolePreset: KnowledgeRolePreset }): Omit<AclRow, "depth"> {
  const role = KNOWLEDGE_ROLE_PRESETS[grant.rolePreset];
  return { ...grant, canView: Number(role.canView), canComment: Number(role.canComment),
    canCreate: Number(role.canCreate), canEdit: Number(role.canEdit), canDelete: Number(role.canDelete),
    canMove: Number(role.canMove), canDownload: Number(role.canDownload),
    canReshare: Number(role.canReshare), canManageMembers: Number(role.canManageMembers) };
}

const GROUP_STRENGTH = `CASE a.rolePreset WHEN 'admin' THEN 4 WHEN 'maintainer' THEN 3 WHEN 'editor' THEN 2 ELSE 1 END`;

/** Trust the underlying business object, not a stale tree mirror, for group grant ancestry. */
export function canonicalGroupNodeScopeSql(node: "n" | "root", workspace: "g"): string {
  return `CASE ${node}.resourceType
    WHEN 'notebook' THEN EXISTS(SELECT 1 FROM notebooks x WHERE x.id=${node}.resourceId AND x.workspaceId=${workspace}.workspaceId)
    WHEN 'note' THEN EXISTS(SELECT 1 FROM notes x WHERE x.id=${node}.resourceId AND x.workspaceId=${workspace}.workspaceId)
    WHEN 'mindmap' THEN EXISTS(SELECT 1 FROM mindmaps x WHERE x.id=${node}.resourceId AND x.workspaceId=${workspace}.workspaceId)
    WHEN 'file' THEN EXISTS(SELECT 1 FROM attachments x WHERE x.id=${node}.resourceId AND x.workspaceId=${workspace}.workspaceId)
    ELSE 0 END`;
}


function nearestGroupAcl(db: Database.Database, nodeId: string, workspaceId: string, userId: string): AclRow | null {
  if (!hasWorkspaceGroupAcl(db)) return null;
  const grant = prepareCached(db, `
    WITH RECURSIVE ancestors(id,parentId,depth) AS (
      SELECT id,parentId,0 FROM knowledge_tree_nodes WHERE id=? AND workspaceId=?
      UNION ALL
      SELECT p.id,p.parentId,ancestors.depth+1 FROM knowledge_tree_nodes p
      JOIN ancestors ON p.id=ancestors.parentId WHERE p.workspaceId=?
    )
    SELECT a.nodeId,a.groupId,a.rolePreset,ancestors.depth
    FROM ancestors JOIN knowledge_tree_group_acl a ON a.nodeId=ancestors.id
    JOIN knowledge_tree_nodes n ON n.id=a.nodeId
    JOIN workspace_groups g ON g.id=a.groupId AND g.workspaceId=?
    JOIN workspace_group_members gm ON gm.groupId=g.id AND gm.userId=?
    JOIN workspace_members wm ON wm.workspaceId=g.workspaceId AND wm.userId=gm.userId
    JOIN users u ON u.id=gm.userId AND u.isDisabled=0
    WHERE ${canonicalGroupNodeScopeSql("n", "g")}
    ORDER BY ancestors.depth ASC, ${GROUP_STRENGTH} DESC, a.groupId ASC LIMIT 1
  `).get(nodeId, workspaceId, workspaceId, workspaceId, userId) as
    { nodeId: string; groupId: string; rolePreset: KnowledgeRolePreset; depth: number } | undefined;
  return grant ? { ...groupAclRow(grant), depth: grant.depth } : null;
}

export function loadGroupAclByNodeId(db: Database.Database, workspaceId: string, scopeKey: string, userId: string) {
  const result = new Map<string, Omit<AclRow, "depth">>();
  if (!hasWorkspaceGroupAcl(db)) return result;
  const rows = prepareCached(db, `
    SELECT a.nodeId,a.groupId,a.rolePreset FROM knowledge_tree_group_acl a
    JOIN knowledge_tree_nodes n ON n.id=a.nodeId AND n.workspaceId=? AND n.scopeKey=?
    JOIN workspace_groups g ON g.id=a.groupId AND g.workspaceId=n.workspaceId
    JOIN workspace_group_members gm ON gm.groupId=g.id AND gm.userId=?
    JOIN workspace_members wm ON wm.workspaceId=g.workspaceId AND wm.userId=gm.userId
    JOIN users u ON u.id=gm.userId AND u.isDisabled=0
    WHERE ${canonicalGroupNodeScopeSql("n", "g")}
    ORDER BY a.nodeId, ${GROUP_STRENGTH} DESC, a.groupId
  `).all(workspaceId, scopeKey, userId) as Array<{ nodeId: string; groupId: string; rolePreset: KnowledgeRolePreset }>;
  for (const row of rows) if (!result.has(row.nodeId)) result.set(row.nodeId, groupAclRow(row));
  return result;
}

function rowCapabilities(row: AclRow): KnowledgeCapabilities {
  return {
    canView: row.canView !== 0,
    canComment: row.canComment !== 0,
    canCreate: row.canCreate !== 0,
    canEdit: row.canEdit !== 0,
    canDelete: row.canDelete !== 0,
    canMove: row.canMove !== 0,
    canDownload: row.canDownload !== 0,
    canReshare: row.canReshare !== 0,
    canManageMembers: row.canManageMembers !== 0,
  };
}

function legacyPermission(
  permission: string | null | undefined,
): Pick<EffectiveKnowledgeAccess, "rolePreset" | "capabilities"> {
  if (permission === "manage" || permission === "admin" || permission === "owner") {
    return { rolePreset: "admin", capabilities: clone(KNOWLEDGE_ROLE_PRESETS.admin) };
  }
  if (permission === "write" || permission === "editor") {
    return { rolePreset: "editor", capabilities: clone(KNOWLEDGE_ROLE_PRESETS.editor) };
  }
  if (permission === "comment" || permission === "commenter") {
    return {
      rolePreset: "commenter",
      capabilities: { ...KNOWLEDGE_ROLE_PRESETS.readonly, canComment: true },
    };
  }
  if (permission === "read" || permission === "viewer") {
    return { rolePreset: "readonly", capabilities: clone(KNOWLEDGE_ROLE_PRESETS.readonly) };
  }
  return { rolePreset: "none", capabilities: clone(NONE) };
}

function workspaceOwnerId(db: Database.Database, workspaceId: string): string | null {
  return ((prepareCached(db, "SELECT ownerId FROM workspaces WHERE id = ?").get(workspaceId) as
    | { ownerId: string }
    | undefined)?.ownerId) || null;
}

function legacyAccess(
  db: Database.Database,
  node: KnowledgeAccessNode,
  userId: string,
  effectiveWorkspaceId: string | null = node.workspaceId,
) {
  if (node.resourceType === "notebook") {
    const member = memberQueryService.getNotebookMemberAccess(node.resourceId, userId);
    if (member) return legacyPermission(member.role);
  } else if (node.resourceType === "note") {
    const member = memberQueryService.getNoteNotebookMemberAccess(node.resourceId, userId);
    if (member) return legacyPermission(member.role);
    const noteAcl = prepareCached(db, "SELECT permission FROM note_acl WHERE noteId = ? AND userId = ?")
      .get(node.resourceId, userId) as { permission: string } | undefined;
    if (noteAcl) return legacyPermission(noteAcl.permission);
  }

  if (!effectiveWorkspaceId) return legacyPermission(null);
  const workspaceRole = prepareCached(db, "SELECT role FROM workspace_members WHERE workspaceId = ? AND userId = ?")
    .get(effectiveWorkspaceId, userId) as { role: string } | undefined;
  return legacyPermission(workspaceRole?.role);
}

/**
 * Effective access rules:
 * 1. Personal owner / workspace owner always keeps admin access. Ownership is resolved from the
 *    canonical resource first and only falls back to the tree mirror when the resource is absent.
 * 2. The nearest explicit allow/deny wins; a child allow can re-open access below
 *    a denied parent, while a deny on the same node wins over an allow.
 * 3. An eligible allow must still be on or below the nearest restricted boundary.
 * 4. If a restricted boundary exists and no eligible allow is found, workspace
 *    membership must not fall back to read access.
 * 5. Without a restricted boundary, legacy workspace/notebook permissions remain.
 *
 * Soft-deleted nodes are denied by default. Recycle-bin lifecycle code can opt in
 * to evaluating the same ownership/ACL/deny/restricted rules against the tombstone
 * via includeDeleted; this does not make the resource visible to ordinary reads.
 */
export function resolveKnowledgeNodeAccess(
  nodeId: string,
  userId: string,
  db: Database.Database = getDb(),
  options: KnowledgeAccessResolveOptions = {},
): EffectiveKnowledgeAccess {
  ensureKnowledgeTreeTables(db);
  const node = readNode(db, nodeId);
  return node ? resolveLoadedKnowledgeNodeAccess(node, userId, db, options) : noAccess(nodeId);
}

/** 规则同上。调用方刚读出节点行时直接传进来，几万个节点的列表不必再逐个重读。 */
export function resolveLoadedKnowledgeNodeAccess(
  node: KnowledgeAccessNode,
  userId: string,
  db: Database.Database = getDb(),
  options: KnowledgeAccessResolveOptions = {},
): EffectiveKnowledgeAccess {
  const nodeId = node.id;
  if (node.isDeleted && !options.includeDeleted) return noAccess(nodeId);

  const preloaded = options.preloaded;
  const identity = effectiveResourceIdentity(db, node, preloaded);
  const ownsPersonalNode = !identity.workspaceId && identity.userId === userId;
  const ownsWorkspace = !!identity.workspaceId && (
    preloaded?.workspaceOwners?.has(identity.workspaceId)
      ? preloaded.workspaceOwners.get(identity.workspaceId) === userId
      : workspaceOwnerId(db, identity.workspaceId) === userId
  );
  const workspaceRole = identity.workspaceId
    ? (preloaded?.workspaceRoles?.has(identity.workspaceId)
        ? (() => {
            const role = preloaded.workspaceRoles!.get(identity.workspaceId!);
            return role ? { role } : undefined;
          })()
        : prepareCached(db, "SELECT role FROM workspace_members WHERE workspaceId = ? AND userId = ?")
            .get(identity.workspaceId, userId) as { role: string } | undefined)
    : undefined;
  const administersWorkspace = workspaceRole?.role === "owner" || workspaceRole?.role === "admin";
  if (ownsPersonalNode || ownsWorkspace || administersWorkspace) {
    return {
      nodeId,
      rolePreset: "admin",
      capabilities: clone(KNOWLEDGE_ROLE_PRESETS.admin),
      source: "owner",
      sourceNodeId: node.id,
    };
  }

  // A stale tree mirror must not allow an ACL from another workspace.
  const allowGroups = !!identity.workspaceId && identity.workspaceId === node.workspaceId && !!workspaceRole;
  const preloadedAncestors = preloaded?.treeLookup
    ? resolvePreloadedAncestors(nodeId, preloaded.treeLookup, allowGroups)
    : null;
  let explicit = preloadedAncestors?.complete
    ? preloadedAncestors.explicit
    : nearestExplicitAcl(db, nodeId, userId);
  if (!preloadedAncestors?.complete && allowGroups && (!explicit || explicit.depth > 0)) {
    const group = nearestGroupAcl(db, nodeId, identity.workspaceId!, userId);
    if (group && (!explicit || group.depth < explicit.depth)) explicit = group;
  }
  const denial = preloadedAncestors?.complete
    ? preloadedAncestors.denial
    : findNearestKnowledgeDenial(nodeId, userId, db);
  if (denial && (!explicit || denial.depth <= explicit.depth)) {
    return noAccess(nodeId, denial.nodeId);
  }

  const restricted = preloadedAncestors?.complete
    ? preloadedAncestors.restricted
    : findNearestRestrictedKnowledgePolicy(nodeId, db);
  const explicitIsInsideBoundary = Boolean(
    explicit && (!restricted || explicit.depth <= restricted.depth),
  );

  if (explicit && explicitIsInsideBoundary) {
    return {
      nodeId,
      rolePreset: explicit.rolePreset,
      capabilities: rowCapabilities(explicit),
      source: explicit.depth === 0 ? "direct" : "inherited",
      sourceNodeId: explicit.nodeId,
      ...(explicit.groupId ? { sourceGroupId: explicit.groupId } : {}),
    };
  }

  if (restricted) return noAccess(nodeId, restricted.nodeId);

  const legacy = legacyAccess(db, node, userId, identity.workspaceId);
  return {
    nodeId,
    ...legacy,
    source: legacy.rolePreset === "none" ? "none" : "legacy",
    sourceNodeId: null,
  };
}

function resourceNode(
  db: Database.Database,
  resourceType: KnowledgeAccessNode["resourceType"],
  resourceId: string,
): KnowledgeAccessNode | null {
  return (prepareCached(db, `
    SELECT id, userId, workspaceId, parentId, resourceType, resourceId, isDeleted
    FROM knowledge_tree_nodes
    WHERE resourceType = ? AND resourceId = ?
    ORDER BY isDeleted ASC, updatedAt DESC
    LIMIT 1
  `).get(resourceType, resourceId) as KnowledgeAccessNode | undefined) || null;
}

export function resolveResourceKnowledgeAccess(
  resourceType: KnowledgeAccessNode["resourceType"],
  resourceId: string,
  userId: string,
  db: Database.Database = getDb(),
): EffectiveKnowledgeAccess {
  ensureKnowledgeTreeTables(db);
  const node = resourceNode(db, resourceType, resourceId);
  return node ? resolveLoadedKnowledgeNodeAccess(node, userId, db) : noAccess("");
}

/**
 * Resolve permissions for a resource that is already soft deleted.
 *
 * Keep this separate from resolveResourceKnowledgeAccess so ordinary callers can
 * never accidentally surface tombstones. Use only for recycle-bin lifecycle
 * operations where the user still has to pass the original ACL checks.
 */
export function resolveResourceKnowledgeAccessForTombstone(
  resourceType: KnowledgeAccessNode["resourceType"],
  resourceId: string,
  userId: string,
  db: Database.Database = getDb(),
): EffectiveKnowledgeAccess {
  ensureKnowledgeTreeTables(db);
  const node = resourceNode(db, resourceType, resourceId);
  return node
    ? resolveLoadedKnowledgeNodeAccess(node, userId, db, { includeDeleted: true })
    : noAccess("");
}

/**
 * 批量判定一组 note/notebook 资源对当前用户的 canView 权限。
 * 一次查询 knowledge_tree_nodes 与对应权威资源表的所有权字段，消除列表中间件里
 * 逐条 2×N 次 SQL 查询；对返回 false 的条目调用方仍可触发原有投影自愈兜底。
 */
export function resolveBatchResourceViewable(
  resourceType: "note" | "notebook",
  items: ReadonlyArray<{ id: string; includeDeleted: boolean }>,
  userId: string,
  db: Database.Database = getDb(),
): Map<string, boolean> {
  ensureKnowledgeTreeTables(db);
  const result = new Map<string, boolean>();
  if (items.length === 0) return result;

  const uniqueIds = Array.from(new Set(items.map((item) => item.id)));
  const resourceTable = resourceType === "note" ? "notes" : "notebooks";
  const rows = prepareCached(db, `
    SELECT node.id, node.userId, node.workspaceId, node.parentId,
           node.resourceType, node.resourceId, node.isDeleted, node.updatedAt,
           CASE WHEN res.id IS NOT NULL THEN 1 ELSE 0 END AS canonicalFound,
           res.userId AS canonicalUserId,
           res.workspaceId AS canonicalWorkspaceId
    FROM knowledge_tree_nodes node
    LEFT JOIN ${resourceTable} res ON res.id = node.resourceId
    WHERE node.resourceType = ?
      AND node.resourceId IN (SELECT value FROM json_each(?))
    ORDER BY node.isDeleted ASC, node.updatedAt DESC
  `).all(resourceType, JSON.stringify(uniqueIds)) as Array<KnowledgeAccessNode & {
    canonicalFound: number;
    canonicalUserId: string | null;
    canonicalWorkspaceId: string | null;
  }>;

  const nodeByResourceId = new Map<string, typeof rows[number]>();
  const workspaceOwners = new Map<string, string | null>();
  const workspaceRoles = new Map<string, string | null>();
  const workspaceIds = new Set<string>();
  for (const row of rows) {
    if (!nodeByResourceId.has(row.resourceId)) {
      nodeByResourceId.set(row.resourceId, row);
      if (row.workspaceId) workspaceIds.add(row.workspaceId);
      if (row.canonicalFound && row.canonicalWorkspaceId) workspaceIds.add(row.canonicalWorkspaceId);
    }
  }
  for (const wsId of workspaceIds) {
    const ownerRow = prepareCached(db, "SELECT ownerId FROM workspaces WHERE id = ?")
      .get(wsId) as { ownerId: string } | undefined;
    workspaceOwners.set(wsId, ownerRow?.ownerId || null);
    const memberRow = prepareCached(db, "SELECT role FROM workspace_members WHERE workspaceId = ? AND userId = ?")
      .get(wsId, userId) as { role: string } | undefined;
    workspaceRoles.set(wsId, memberRow?.role || null);
  }

  const preloaded: KnowledgeAccessPreload = {
    hasCanonicalIdentity: true,
    canonicalIdentity: null,
    workspaceOwners,
    workspaceRoles,
  };
  for (const item of items) {
    const key = `${item.id}:${item.includeDeleted ? 1 : 0}`;
    if (result.has(key)) continue;
    const node = nodeByResourceId.get(item.id);
    if (!node) {
      result.set(key, false);
      continue;
    }
    preloaded.canonicalIdentity = node.canonicalFound && node.canonicalUserId !== null
      ? { userId: node.canonicalUserId, workspaceId: node.canonicalWorkspaceId }
      : null;
    const access = resolveLoadedKnowledgeNodeAccess(node, userId, db, {
      includeDeleted: item.includeDeleted,
      preloaded,
    });
    result.set(key, access.capabilities.canView);
  }
  return result;
}
