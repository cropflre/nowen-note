import { common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { fileIo } from '@kit.CoreFileKit';
import { formBindingData, formProvider } from '@kit.FormKit';

export const TASK_WIDGET_OPEN_KEY = 'nowenTaskWidgetOpen';

interface WidgetSnapshot {
  ready: boolean;
  titles: string[];
}

function parseSnapshot(value: string): WidgetSnapshot {
  if (!value) return { ready: false, titles: [] };
  if (value.length > 1600) throw new Error('Invalid task widget snapshot');
  const titles = JSON.parse(value) as string[];
  if (!Array.isArray(titles) || titles.length > 3 || titles.some((title) => typeof title !== 'string' || title.length > 256)) {
    throw new Error('Invalid task widget rows');
  }
  return { ready: true, titles };
}

export class TaskWidgetStore {
  private directory: string;
  private snapshotPath: string;

  constructor(context: common.Context) {
    this.directory = context.getApplicationContext().cacheDir + '/nowen-task-widget';
    this.snapshotPath = this.directory + '/snapshot.json';
  }

  ids(): string[] {
    try {
      return fileIo.listFileSync(this.directory).filter((name) => /^\d{1,24}$/.test(name));
    } catch {
      return [];
    }
  }

  remember(formId: string): void {
    if (!/^\d{1,24}$/.test(formId)) return;
    fileIo.mkdirSync(this.directory, true);
    fileIo.closeSync(fileIo.openSync(this.directory + '/' + formId, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY));
  }

  forget(formId: string): void {
    if (!/^\d{1,24}$/.test(formId)) return;
    try { fileIo.unlinkSync(this.directory + '/' + formId); } catch {}
    if (this.ids().length === 0) this.clear();
  }

  binding(preview: boolean = false): formBindingData.FormBindingData {
    let snapshot: WidgetSnapshot = { ready: false, titles: [] };
    if (!preview) {
      try { snapshot = parseSnapshot(fileIo.readTextSync(this.snapshotPath)); } catch {}
    }
    return formBindingData.createFormBindingData(snapshot);
  }

  private clear(): void {
    if (fileIo.accessSync(this.snapshotPath)) new fileIo.AtomicFile(this.snapshotPath).delete();
  }

  async publish(value: string): Promise<void> {
    const ids = this.ids();
    const snapshot = parseSnapshot(value);
    if (!snapshot.ready || ids.length === 0) {
      this.clear();
    } else {
      const file = new fileIo.AtomicFile(this.snapshotPath);
      const stream = file.startWrite();
      try {
        stream.write(value);
      } catch (error) {
        file.failWrite();
        throw error as Error;
      }
      file.finishWrite();
    }
    const binding = formBindingData.createFormBindingData(snapshot);
    await Promise.all(ids.map(async (id): Promise<void> => {
      try {
        await formProvider.updateForm(id, binding);
      } catch (error) {
        if ((error as BusinessError).code === 16501001) this.forget(id);
        else throw error as Error;
      }
    }));
  }
}
