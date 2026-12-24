import { useTranslation } from "react-i18next";
import React, { Suspense } from "react";
import LazyWorkspaceFallback from "./LazyWorkspaceFallback";

const LazySidebar = React.lazy(() => import("./Sidebar"));

interface LazySidebarRuntimeProps {
  variant?: "desktop" | "mobile";
}

export default function LazySidebarRuntime(props: LazySidebarRuntimeProps = {}) {
  const { t } = useTranslation();
  return (
    <Suspense fallback={<LazyWorkspaceFallback label={t("coreUiI18n.loadTree")} />}>
      <LazySidebar {...props} />
    </Suspense>
  );
}
