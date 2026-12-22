-- Plugin install request schema parity; SQLite remains the runtime store.
CREATE TABLE IF NOT EXISTS plugin_install_requests (
    id TEXT PRIMARY KEY,
    "pluginId" TEXT NOT NULL,
    "pluginName" TEXT NOT NULL,
    "requestedBy" TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected')),
    "decidedBy" TEXT REFERENCES users(id) ON DELETE SET NULL,
    "decidedAt" TEXT,
    "createdAt" TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_install_requests_pending
    ON plugin_install_requests("pluginId", "requestedBy") WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_plugin_install_requests_user
    ON plugin_install_requests("requestedBy", "createdAt" DESC);
