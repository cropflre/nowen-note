-- Novel Studio schema parity; SQLite remains the runtime store.
CREATE TABLE IF NOT EXISTS novel_projects (
    id TEXT PRIMARY KEY,
    "userId" TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    "workspaceId" TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
    "notebookId" TEXT REFERENCES notebooks(id) ON DELETE SET NULL,
    "tagId" TEXT REFERENCES tags(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    synopsis TEXT NOT NULL DEFAULT '',
    "currentChapter" INTEGER,
    "rulesJson" TEXT NOT NULL DEFAULT '{}',
    "promptsJson" TEXT NOT NULL DEFAULT '{}',
    revision INTEGER NOT NULL DEFAULT 1,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_novel_projects_scope
    ON novel_projects("userId", "workspaceId", "updatedAt" DESC);
CREATE INDEX IF NOT EXISTS idx_novel_projects_workspace
    ON novel_projects("workspaceId", "updatedAt" DESC);
CREATE INDEX IF NOT EXISTS idx_novel_projects_notebook ON novel_projects("notebookId");
CREATE INDEX IF NOT EXISTS idx_novel_projects_tag ON novel_projects("tagId");

CREATE TABLE IF NOT EXISTS novel_characters (
    id TEXT PRIMARY KEY,
    "projectId" TEXT NOT NULL REFERENCES novel_projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    "aliasesJson" TEXT NOT NULL DEFAULT '[]',
    goal TEXT NOT NULL DEFAULT '',
    flaw TEXT NOT NULL DEFAULT '',
    "stressResponse" TEXT NOT NULL DEFAULT '',
    "maxSentenceChars" INTEGER,
    "maxTurnChars" INTEGER,
    "bannedWordsJson" TEXT NOT NULL DEFAULT '[]',
    "catchphrasesJson" TEXT NOT NULL DEFAULT '[]',
    injury TEXT NOT NULL DEFAULT '',
    resources TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    relations TEXT NOT NULL DEFAULT '',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL,
    UNIQUE ("projectId", name)
);

CREATE TABLE IF NOT EXISTS novel_foreshadowings (
    id TEXT PRIMARY KEY,
    "projectId" TEXT NOT NULL REFERENCES novel_projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    "plantedChapter" INTEGER,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'advanced', 'delayed', 'resolved')),
    "expectedChapter" INTEGER,
    "resolvedChapter" INTEGER,
    "progressNotes" TEXT NOT NULL DEFAULT '',
    "characterIdsJson" TEXT NOT NULL DEFAULT '[]',
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL,
    UNIQUE ("projectId", title)
);

CREATE TABLE IF NOT EXISTS novel_style_anchors (
    id TEXT PRIMARY KEY,
    "projectId" TEXT NOT NULL REFERENCES novel_projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_novel_style_anchors_project
    ON novel_style_anchors("projectId", "createdAt");
