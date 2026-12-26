import { useTranslation } from "react-i18next";

import { LoadOnDemand, type LoadOptions } from "@/components/LoadOnDemand";
import { BUILTIN_MODULES, type BuiltinModuleId } from "@/lib/builtinModules";

/** Opens a built-in module from the registry. */
export default function BuiltinModuleView<Props extends object = object>({ id, ...props }: { id: BuiltinModuleId } & LoadOptions & Props) {
  const { t } = useTranslation();
  const { labelKey, load } = BUILTIN_MODULES[id];
  return <LoadOnDemand key={id} id={id} name={t(labelKey)} load={load!} {...props} />;
}
