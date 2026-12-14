const storage = new LocalStorage();

@Entry(storage)
@Component
struct TaskWidgetCard {
  @LocalStorageProp('ready') ready: boolean = false;
  @LocalStorageProp('titles') titles: string[] = [];

  build() {
    Column({ space: 4 }) {
      Text($r('app.string.task_widget_title'))
        .fontSize(16)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.task_widget_heading'))
        .maxLines(1)
      if (this.titles.length === 0) {
        Text(this.ready ? $r('app.string.task_widget_empty') : $r('app.string.task_widget_open'))
          .fontSize(13)
          .fontColor($r('app.color.task_widget_text'))
          .maxLines(2)
      } else {
        ForEach(this.titles, (title: string) => {
          Text('□  ' + title)
            .fontSize(13)
            .fontColor($r('app.color.task_widget_text'))
            .width('100%')
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }, (title: string, index: number) => index.toString() + title)
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, top: 12, bottom: 12 })
    .alignItems(HorizontalAlign.Start)
    .justifyContent(FlexAlign.Center)
    .backgroundColor($r('app.color.task_widget_background'))
    .onClick(() => {
      postCardAction(this, {
        action: 'router',
        abilityName: 'EntryAbility',
        params: { target: 'personalTasks' }
      });
    })
  }
}
