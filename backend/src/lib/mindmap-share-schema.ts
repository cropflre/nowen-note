import type Database from "better-sqlite3";
import { getDb } from "../db/schema";
import { ensureMindmapSchema } from "./mindmap-schema";

/**
 * 思维导图独立分享表兜底初始化（幂等）。
 * 不修改原有 notes 外键约束，避免破坏历史库升级与外键级联。
 */
export function ensureMindmapShareSchema(db?: Database.Database): void {
  const _db = db ?? getDb();
  ensureMindmapSchema(_db);

  _db.exec(`
    CREATE TABLE IF NOT EXISTS mindmap_shares (
      id TEXT PRIMARY KEY,
      mindmapId TEXT NOT NULL,
      ownerId TEXT NOT NULL,
      shareToken TEXT NOT NULL UNIQUE,
      shareType TEXT NOT NULL DEFAULT 'link',
      permission TEXT NOT NULL DEFAULT 'view',
      password TEXT,
      credentialVersion INTEGER NOT NULL DEFAULT 1,
      expiresAt TEXT,
      maxViews INTEGER,
      viewCount INTEGER DEFAULT 0,
      isActive INTEGER DEFAULT 1,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (mindmapId) REFERENCES mindmaps(id) ON DELETE CASCADE,
      FOREIGN KEY (ownerId) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_mindmap_shares_mindmap ON mindmap_shares(mindmapId);
    CREATE INDEX IF NOT EXISTS idx_mindmap_shares_owner ON mindmap_shares(ownerId);
    CREATE INDEX IF NOT EXISTS idx_mindmap_shares_token ON mindmap_shares(shareToken);

    CREATE TABLE IF NOT EXISTS mindmap_share_view_sessions (
      shareId TEXT NOT NULL,
      sessionHash TEXT NOT NULL,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      lastSeenAt TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (shareId, sessionHash),
      FOREIGN KEY (shareId) REFERENCES mindmap_shares(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_mindmap_share_view_sessions_seen
      ON mindmap_share_view_sessions(shareId, lastSeenAt);

    CREATE TABLE IF NOT EXISTS mindmap_share_comments (
      id TEXT PRIMARY KEY,
      mindmapId TEXT NOT NULL,
      shareId TEXT,
      userId TEXT,
      guestName TEXT,
      guestIpHash TEXT,
      parentId TEXT,
      content TEXT NOT NULL,
      anchorData TEXT,
      isHidden INTEGER NOT NULL DEFAULT 0,
      isResolved INTEGER DEFAULT 0,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (mindmapId) REFERENCES mindmaps(id) ON DELETE CASCADE,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (parentId) REFERENCES mindmap_share_comments(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_mindmap_share_comments_mindmap
      ON mindmap_share_comments(mindmapId, createdAt);
  `);
}
