import { lazyDialog } from "@/lib/lazyDialog";

/** 首页、目录和编辑器会用到、但多数打开都用不上的弹窗，第一次打开时才下载。 */
export const ShareModal = lazyDialog(() => import("./ShareModal"));
export const NotebookShareDialog = lazyDialog(() => import("./NotebookShareDialog"));
export const KnowledgeTreePermissionsDialog = lazyDialog(() => import("./KnowledgeTreePermissionsDialog"));
export const MembersPanel = lazyDialog(() => import("./MembersPanel"));
export const AttachmentDetailDrawer = lazyDialog(() => import("./attachmentDetail/AttachmentDetailDrawer"));
export const ImageEditDialog = lazyDialog(() => import("./image-editor/ImageEditDialog"));
export const EditorAgentPanel = lazyDialog(() => import("./agent/EditorAgentPanel"));
