export type IssuePriority = "low" | "normal" | "high" | "urgent";
export type IssueWorkflowState = "open" | "in_progress" | "closed";
export interface IssueWorkflowFields {
  assigneeId?: string | null;
  priority?: IssuePriority;
  dueDate?: string | null;
  relatedTaskId?: string | null;
  workflowState?: IssueWorkflowState;
}
export interface IssueWorkflowOptions {
  members: { id: string; name: string }[];
  tasks: { id: string; title: string; isCompleted: number }[];
  canAssign: boolean;
}
export interface WorkspaceIssue extends IssueWorkflowFields {
  assigneeName?: string | null;
  relatedTask?: { id: string; title: string; isCompleted: number } | null;
  id: string;
  workspaceId: string;
  number: number;
  title: string;
  content: string;
  status: "open" | "closed";
  createdBy: string | null;
  closedBy: string | null;
  closedAt: string | null;
  relatedNoteId: string | null;
  relatedNote: { id: string; title: string } | null;
  authorName: string | null;
  commentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceIssueDetail extends WorkspaceIssue {
  canComment: boolean;
  canChangeStatus: boolean;
  canEdit: boolean;
  canEditWorkflow?: boolean;
  canAssign?: boolean;
}

export interface IssueActivity {
  id: string;
  issueId: string;
  userId: string | null;
  authorName: string | null;
  type: "comment" | "closed" | "reopened" | "started" | "returned";
  parentId: string | null;
  content: string;
  canEdit: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceNotification {
  id: string;
  userId: string;
  workspaceId: string | null;
  workspaceName: string | null;
  type:
    | "issue_created"
    | "issue_assigned"
    | "issue_commented"
    | "issue_mentioned"
    | "issue_closed"
    | "issue_reopened"
    | "note_commented"
    | "note_comment_replied"
    | "note_comment_mentioned"
    | "task_assigned"
    | "plugin_install_requested"
    | "plugin_install_approved"
    | "plugin_install_rejected";
  actorName: string | null;
  resourceType: "workspace_issue" | "note_comment" | "workspace_task" | "plugin_install_request";
  noteId?: string;
  commentId?: string;
  resourceId: string;
  title: string;
  body: string;
  readAt: string | null;
  createdAt: string;
}

export interface IssueListResponse {
  items: WorkspaceIssue[];
  total: number;
  canCreate: boolean;
  role: string;
  filters?: { query: string; related: "all" | "me"; priority?: string; assignment?: string };
  workflow?: boolean;
}

export interface WorkspaceNotificationPreference {
  workspaceId: string;
  name: string;
  subscription: "all" | "direct";
  mutedUntil: string | null;
}

export interface NotificationListResponse {
  items: WorkspaceNotification[];
  total: number;
  unreadCount: number;
  filteredUnreadCount?: number;
  attentionUnreadCount?: number;
  workspacePreferences?: WorkspaceNotificationPreference[];
  workspacePreferencesOnlineRequired?: boolean;
  workspaceOptions?: Array<{ id: string; name: string | null }>;
}
