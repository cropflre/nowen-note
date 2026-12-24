import React, { useEffect } from "react";
import { useTranslation } from "react-i18next";
import TaskCenterImpl from "./TaskCenterImpl";
import { TaskMetadataWorkspace } from "./tasks/TaskMetadataWorkspace";
import TaskEntryUxBridge from "./tasks/TaskEntryUxBridge";
import TaskDetailRichExperienceBridge from "./tasks/TaskDetailRichExperienceBridge";
import { shouldConfirmHabitDelete } from "./tasks/taskCenterHardening";

export * from "./TaskCenterImpl";

export default function TaskCenter() {
  const { t } = useTranslation();
  useEffect(() => {
    const handleDeleteCapture = (event: MouseEvent) => {
      if (!shouldConfirmHabitDelete(event.target)) return;
      const accepted = window.confirm(t("taskUiAudit.confirmHabitDelete"));
      if (accepted) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    };
    document.addEventListener("click", handleDeleteCapture, true);
    return () => document.removeEventListener("click", handleDeleteCapture, true);
  }, [t]);

  return (
    <TaskMetadataWorkspace>
      <TaskEntryUxBridge />
      <TaskDetailRichExperienceBridge />
      <TaskCenterImpl />
    </TaskMetadataWorkspace>
  );
}
