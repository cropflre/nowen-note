import { useTranslation } from "react-i18next";
import { LoadOnDemand } from "./BuiltinModuleView";

const loadEditorSplitView = () => import("./EditorSplitView");

export default function LazyEditorSplitViewRuntime() {
  const { t } = useTranslation();
  return (
    <LoadOnDemand
      id="editor-split"
      name={t("markdown.view.split")}
      loadingLabel={t("coreUiI18n.loadSplit")}
      load={loadEditorSplitView}
    />
  );
}
