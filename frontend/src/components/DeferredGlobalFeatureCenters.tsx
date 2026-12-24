import React from "react";

import AIProfileSwitcherBridge from "./AIProfileSwitcherBridge";
import MarkdownExperienceBridge from "./MarkdownExperienceBridge";
import MindMapAppearanceBridge from "./MindMapAppearanceBridge";
import SystemFullDataTransferBridge from "./SystemFullDataTransferBridge";
import BackupWebDavBridge from "./BackupWebDavBridge";
import DocxImportCenter from "./DocxImportCenter";
import PublicSpaceLauncher from "./PublicSpaceLauncher";
import OnDemandCenter from "./OnDemandCenter";
import RoundTripImportBatchCenter from "./RoundTripImportBatchCenter";
import RoundTripPermissionMappingCenter from "./RoundTripPermissionMappingCenter";
import RoundTripPermissionExportCenter from "./RoundTripPermissionExportCenter";
import SiyuanImportProgressBridge from "./SiyuanImportProgressBridge";
import { isHarmonyNative } from "@/lib/nativeImageSave";
import { NOTE_IMAGE_EXPORT_REQUEST_EVENT, settleNoteImageExportRequest, type NoteImageExportRequestDetail } from "@/lib/noteImageExportBridge";
import { OPEN_TASK_DATA_TRANSFER_EVENT } from "@/lib/taskDataTransferBridge";

const loadTaskDataTransfer = () => import("./TaskDataTransferBridgeV2");
const loadNoteTransfer = () => import("./NoteTransferCenter");
const loadNoteImageExport = () => import("./NoteImageExportCenter");
const cancelNoteImageExports = (details: unknown[]) => {
  for (const detail of details as NoteImageExportRequestDetail[]) settleNoteImageExportRequest(detail.requestId, false);
};

/**
 * Low-frequency authenticated feature centers.
 *
 * These components mostly subscribe to explicit import/export/transfer events or reconcile editor
 * DOM after it mounts. Keeping them in one asynchronous boundary prevents AI profile management,
 * CodeMirror integration, JSZip, image export, migration, mind-map and backup UI dependencies from
 * joining the login chunk.
 */
export default function DeferredGlobalFeatureCenters() {
  return (
    <>
      <AIProfileSwitcherBridge />
      <MarkdownExperienceBridge />
      <MindMapAppearanceBridge />
      <OnDemandCenter openEvent={OPEN_TASK_DATA_TRANSFER_EVENT} load={loadTaskDataTransfer} />
      <SystemFullDataTransferBridge />
      <BackupWebDavBridge />
      {!isHarmonyNative() && (
        <OnDemandCenter openEvent={NOTE_IMAGE_EXPORT_REQUEST_EVENT} load={loadNoteImageExport} onLoadFailed={cancelNoteImageExports} />
      )}
      <DocxImportCenter />
      <PublicSpaceLauncher />
      <OnDemandCenter openEvent="nowen:open-note-transfer" load={loadNoteTransfer} />
      <RoundTripImportBatchCenter />
      <RoundTripPermissionMappingCenter />
      <RoundTripPermissionExportCenter />
      <SiyuanImportProgressBridge />
    </>
  );
}
