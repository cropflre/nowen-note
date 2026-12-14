import { common } from '@kit.AbilityKit';
import { webview } from '@kit.ArkWeb';
import { window } from '@kit.ArkUI';
import { picker } from '@kit.CoreFileKit';
import { connection } from '@kit.NetworkKit';
import { NativeHost } from '../bridge/NativeHost';
import { WebAssets } from '../bridge/WebAssets';
import { getString } from '../services/PreferenceStore';
import { PREF_KEY_SERVER_URL } from '../utils/Constants';
import { getNetworkType } from '../services/NetworkMonitor';

@Entry
@Component
struct WebViewPage {
  @State hasError: boolean = false;
  @StorageProp('nowenTaskWidgetOpen') @Watch('onTaskWidgetOpen') taskWidgetOpen: boolean = false;
  private controller: webview.WebviewController = new webview.WebviewController();
  private host: NativeHost = new NativeHost(getContext(this) as common.UIAbilityContext, this.controller);
  private assets: WebAssets = new WebAssets(getContext(this) as common.UIAbilityContext, this.host.files);
  private net: connection.NetConnection = connection.createNetConnection();
  private mainWindow?: window.Window;
  private ready: boolean = false;

  aboutToAppear(): void {
    window.getLastWindow(getContext(this)).then((win: window.Window) => {
      this.mainWindow = win;
      win.on('keyboardHeightChange', (height: number) => {
        if (this.ready) this.host.emit('Keyboard', height > 0 ? 'keyboardWillShow' : 'keyboardWillHide',
          { keyboardHeight: px2vp(height) });
      });
      win.on('avoidAreaChange', () => this.updateInsets());
      this.updateInsets();
    });
    this.net.on('netAvailable', () => this.updateNetwork());
    this.net.on('netLost', () => this.updateNetwork());
    this.net.register(() => {});
  }

  aboutToDisappear(): void {
    this.mainWindow?.off('keyboardHeightChange');
    this.mainWindow?.off('avoidAreaChange');
    this.net.unregister(() => {});
  }

  private onTaskWidgetOpen(): void {
    if (this.ready && this.taskWidgetOpen) this.host.emit('TaskWidget', 'openTasks', {});
  }

  private updateNetwork(): void {
    if (!this.ready) return;
    const type = getNetworkType();
    this.host.emit('Network', 'networkStatusChange', { connected: type !== 'none', connectionType: type });
  }

  private updateInsets(): void {
    if (!this.ready || !this.mainWindow) return;
    const systemArea = this.mainWindow.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM);
    const cutoutArea = this.mainWindow.getWindowAvoidArea(window.AvoidAreaType.TYPE_CUTOUT);
    const navArea = this.mainWindow.getWindowAvoidArea(window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR);
    const top = Math.max(px2vp(systemArea.topRect.height), px2vp(cutoutArea.topRect.height));
    const bottom = Math.max(px2vp(systemArea.bottomRect.height), px2vp(navArea.bottomRect.height));
    this.controller.runJavaScript(
      "document.documentElement.style.setProperty('--harmony-status-bar-height','" + top + "px');"
      + "document.documentElement.style.setProperty('--harmony-nav-bar-height','" + bottom + "px');"
      + "document.documentElement.style.setProperty('--safe-area-top','" + top + "px');"
      + "document.documentElement.style.setProperty('--safe-area-bottom','" + bottom + "px');true;"
    );
  }

  private async openExternal(url: string): Promise<void> {
    if (!/^https?:\/\//i.test(url)) return;
    try {
      await (getContext(this) as common.UIAbilityContext).startAbility({ action: 'ohos.want.action.viewData', uri: url });
    } catch {
      // 没有可处理 viewData 的应用时保持当前页面，不阻塞内置页面。
    }
  }

  private async selectFiles(event: OnShowFileSelectorEvent): Promise<void> {
    try {
      const selector = new picker.DocumentViewPicker(getContext(this));
      const files = await selector.select({ maxSelectNumber: event.fileSelector.getMode() === 1 ? 20 : 1 });
      event.result.handleFileList(files);
    } catch { event.result.handleFileList([]); }
  }

  onBackPress(): boolean {
    if (this.ready) this.controller.runJavaScript('window.__harmonyBridge__?.back();true;');
    return true;
  }

  @Builder
  AppContent() {
    Stack() {
      Web({ src: 'https://localhost/', controller: this.controller })
        .javaScriptAccess(true).domStorageAccess(true).databaseAccess(true).fileAccess(true)
        .mixedMode(MixedMode.All).imageAccess(true).width('100%').height('100%')
        .keyboardAvoidMode(WebKeyboardAvoidMode.OVERLAYS_CONTENT)
        .javaScriptProxy({ object: this.host, name: 'NowenNative', methodList: ['postMessage'],
          controller: this.controller,
          permission: '{"javascriptProxyPermission":{"urlPermissionList":[{"scheme":"https","host":"localhost","port":"","path":""}]}}' })
        .onInterceptRequest((event: OnInterceptRequestEvent) => {
          if (event.request.getRequestUrl().startsWith('https://localhost/')) {
            return this.assets.response(event.request.getRequestUrl());
          }
          return null;
        })
        // 页面里 target="_blank" / window.open 的链接一律交给系统浏览器。
        // 必须调用 setWebController(null) 告知 ArkWeb 不创建新窗口，否则渲染进程会被阻塞，
        // 表现为点击后当前页面空白。
        .multiWindowAccess(true)
        .onWindowNew((event: OnWindowNewEvent) => {
          event.handler.setWebController(null);
          this.openExternal(event.targetUrl);
        })
        .onLoadIntercept((event: OnLoadInterceptEvent) => {
          if (!event.data.isMainFrame()) return false;
          const url = event.data.getRequestUrl();
          if (url.startsWith('https://localhost/')) return false;
          this.openExternal(url);
          return true;
        })
        .onShowFileSelector((event: OnShowFileSelectorEvent) => { this.selectFiles(event); return true; })
        .onPageBegin(() => { this.ready = false; })
        .onPageEnd(() => {
          this.ready = true; this.updateInsets(); this.updateNetwork();
          getString(PREF_KEY_SERVER_URL, '').then((url: string) => {
            // Preserve the legacy endpoint without clearing old Web storage or
            // copying credentials between origins.
            if (url) this.controller.runJavaScript('window.__harmonyBridge__?.seedServer(' + JSON.stringify(url) + ');true;');
          });
        })
        .onErrorReceive((event: OnErrorReceiveEvent) => {
          if (event.request.isMainFrame()) this.hasError = true;
        })
      if (this.hasError) {
        Column({ space: 16 }) {
          Text('应用加载失败').fontSize(20)
          Button('重新加载').onClick(() => { this.hasError = false; this.controller.loadUrl('https://localhost/'); })
        }.width('100%').height('100%').justifyContent(FlexAlign.Center).backgroundColor('#FFFFFF')
      }
    }.width('100%').height('100%')
  }

  build() {
    Stack() {
      // 应用已接入华为应用市场标准化隐私声明托管服务，不再重复弹出自建首启隐私弹窗。
      this.AppContent()
    }.width('100%').height('100%')
  }
}
