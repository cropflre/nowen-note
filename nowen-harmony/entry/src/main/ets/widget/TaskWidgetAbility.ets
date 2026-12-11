import { Want } from '@kit.AbilityKit';
import { FormExtensionAbility, formBindingData, formInfo, formProvider } from '@kit.FormKit';
import { TaskWidgetStore } from './TaskWidgetStore';

export default class TaskWidgetAbility extends FormExtensionAbility {
  onAddForm(want: Want): formBindingData.FormBindingData {
    const formId = want.parameters?.[formInfo.FormParam.IDENTITY_KEY] as string;
    const temporary = want.parameters?.[formInfo.FormParam.TEMPORARY_KEY] === true;
    const store = new TaskWidgetStore(this.context);
    if (!temporary && formId) store.remember(formId);
    return store.binding(temporary);
  }

  onCastToNormalForm(formId: string): void {
    new TaskWidgetStore(this.context).remember(formId);
    this.onUpdateForm(formId);
  }

  onUpdateForm(formId: string): void {
    const store = new TaskWidgetStore(this.context);
    void formProvider.updateForm(formId, store.binding()).catch(() => {});
  }

  onRemoveForm(formId: string): void {
    new TaskWidgetStore(this.context).forget(formId);
  }
}
