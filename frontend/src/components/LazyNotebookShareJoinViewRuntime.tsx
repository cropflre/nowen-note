import { useTranslation } from "react-i18next";
import appI18n from "@/i18n";
import React, { Suspense } from "react";
import LazyWorkspaceFallback from "./LazyWorkspaceFallback";

const LazyNotebookShareJoinView = React.lazy(() => import("./NotebookShareJoinView"));

interface LazyNotebookShareJoinViewRuntimeProps {
  token: string;
}

export default function LazyNotebookShareJoinViewRuntime({ token }: LazyNotebookShareJoinViewRuntimeProps) {
  useTranslation();
  return (
    <Suspense fallback={<LazyWorkspaceFallback label={appI18n.t("importShareUi.loadingShare")} />}>
      <LazyNotebookShareJoinView token={token} />
    </Suspense>
  );
}
