import { useTranslation } from "react-i18next";
import React, { Suspense } from "react";
import LazyWorkspaceFallback from "./LazyWorkspaceFallback";

const LazyEditorSplitView = React.lazy(() => import("./EditorSplitView"));

export default function LazyEditorSplitViewRuntime() {
  const { t } = useTranslation();
  return (
    <Suspense fallback={<LazyWorkspaceFallback label={t("coreUiI18n.loadSplit")} />}>
      <LazyEditorSplitView />
    </Suspense>
  );
}
