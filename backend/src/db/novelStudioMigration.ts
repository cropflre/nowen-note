import type Database from "better-sqlite3";
import type { Migration } from "./migrations.impl.js";

/**
 * v159: 网文工坊 · 作品设定库。
 *
 * - novel_projects：一部作品一行，可绑定笔记本或标签，保存质检规则与提示词模板的覆写；
 *   revision 随任何设定改动递增，状态回写用它判断预览之后有没有被别人改过；
 * - novel_characters / novel_foreshadowings：角色名、伏笔标题在作品内唯一，
 *   AI 与 MCP 因此可以用名字而不是 id 指代；
 * - novel_style_anchors：1–2 段作者范文（数量由服务层限制）。
 *
 * 笔记本或标签被彻底删除时只解除绑定，设定保留。
 */
export const NOVEL_STUDIO_SCHEMA_VERSION = 159;

export const novelStudioMigration: Migration = {
  version: NOVEL_STUDIO_SCHEMA_VERSION,
  name: "novel-studio",
  up: (db: Database.Database) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS novel_projects (
        id TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        workspaceId TEXT,
        notebookId TEXT,
        tagId TEXT,
        title TEXT NOT NULL,
        synopsis TEXT NOT NULL DEFAULT '',
        currentChapter INTEGER,
        rulesJson TEXT NOT NULL DEFAULT '{}',
        promptsJson TEXT NOT NULL DEFAULT '{}',
        revision INTEGER NOT NULL DEFAULT 1,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (workspaceId) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (notebookId) REFERENCES notebooks(id) ON DELETE SET NULL,
        FOREIGN KEY (tagId) REFERENCES tags(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_novel_projects_scope
        ON novel_projects(userId, workspaceId, updatedAt DESC);
      CREATE INDEX IF NOT EXISTS idx_novel_projects_workspace
        ON novel_projects(workspaceId, updatedAt DESC);
      CREATE INDEX IF NOT EXISTS idx_novel_projects_notebook
        ON novel_projects(notebookId);
      CREATE INDEX IF NOT EXISTS idx_novel_projects_tag
        ON novel_projects(tagId);

      CREATE TABLE IF NOT EXISTS novel_characters (
        id TEXT PRIMARY KEY,
        projectId TEXT NOT NULL,
        name TEXT NOT NULL,
        aliasesJson TEXT NOT NULL DEFAULT '[]',
        goal TEXT NOT NULL DEFAULT '',
        flaw TEXT NOT NULL DEFAULT '',
        stressResponse TEXT NOT NULL DEFAULT '',
        maxSentenceChars INTEGER,
        maxTurnChars INTEGER,
        bannedWordsJson TEXT NOT NULL DEFAULT '[]',
        catchphrasesJson TEXT NOT NULL DEFAULT '[]',
        injury TEXT NOT NULL DEFAULT '',
        resources TEXT NOT NULL DEFAULT '',
        location TEXT NOT NULL DEFAULT '',
        relations TEXT NOT NULL DEFAULT '',
        sortOrder INTEGER NOT NULL DEFAULT 0,
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (projectId) REFERENCES novel_projects(id) ON DELETE CASCADE,
        UNIQUE (projectId, name)
      );

      CREATE TABLE IF NOT EXISTS novel_foreshadowings (
        id TEXT PRIMARY KEY,
        projectId TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        plantedChapter INTEGER,
        status TEXT NOT NULL DEFAULT 'open'
          CHECK (status IN ('open', 'advanced', 'delayed', 'resolved')),
        expectedChapter INTEGER,
        resolvedChapter INTEGER,
        progressNotes TEXT NOT NULL DEFAULT '',
        characterIdsJson TEXT NOT NULL DEFAULT '[]',
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (projectId) REFERENCES novel_projects(id) ON DELETE CASCADE,
        UNIQUE (projectId, title)
      );

      CREATE TABLE IF NOT EXISTS novel_style_anchors (
        id TEXT PRIMARY KEY,
        projectId TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        createdAt TEXT NOT NULL DEFAULT (datetime('now')),
        updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (projectId) REFERENCES novel_projects(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_novel_style_anchors_project
        ON novel_style_anchors(projectId, createdAt);
    `);
  },
};
