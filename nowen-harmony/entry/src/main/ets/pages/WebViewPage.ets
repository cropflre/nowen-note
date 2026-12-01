import { common } from '@kit.AbilityKit';
import { webview } from '@kit.ArkWeb';
import { window } from '@kit.ArkUI';
import { picker } from '@kit.CoreFileKit';
import { connection } from '@kit.NetworkKit';
import { NativeHost } from '../bridge/NativeHost';
import { WebAssets } from '../bridge/WebAssets';
import { getString, setString } from '../services/PreferenceStore';
import { PREF_KEY_PRIVACY_CONSENT, PREF_KEY_SERVER_URL } from '../utils/Constants';
import { PRIVACY_POLICY_SECTIONS, PRIVACY_POLICY_VERSION } from '../utils/PrivacyPolicy';
import { getNetworkType } from '../services/NetworkMonitor';

@Entry
@Component
struct WebViewPage {
  @State hasError: boolean = false;
  @State consented: boolean = false;
  @State consentLoaded: boolean = false;
  private controller: webview.WebviewController = new webview.WebviewController();
  private host: NativeHost = new NativeHost(getContext(this) as common.UIAbilityContext, this.controller);
  private assets: WebAssets = new WebAssets(getContext(this) as common.UIAbilityContext, this.host.files);
  private net: connection.NetConnection = connection.createNetConnection();
  private mainWindow?: window.Window;
  private ready: boolean = false;

  aboutToAppear(): void {
    getString(PREF_KEY_PRIVACY_CONSENT, '').then((value: string) => {
      this.consented = value === PRIVACY_POLICY_VERSION;
      this.consentLoaded = true;
    });
    window.getLastWindow(getContext(this)).then((win: window.Window) => {
      this.mainWindow = win;
      win.on('keyboardHeightChange', (height: number) => {
        if (this.ready) this.host.emit('Keyboard', height > 0 ? 'keyboardWillShow' : 'keyboardWillHide',
          { keyboardHeight: px2vp(height) });
      });
      win.on('avoidAreaChange', () => this.updateInsets());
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

  private updateNetwork(): void {
    if (!this.ready) return;
    const type = getNetworkType();
    this.host.emit('Network', 'networkStatusChange', { connected: type !== 'none', connectionType: type });
  }

  private updateInsets(): void {
    if (!this.ready || !this.mainWindow) return;
    const area = this.mainWindow.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM);
    const top = px2vp(area.topRect.height);
    const bottom = px2vp(area.bottomRect.height);
    this.controller.runJavaScript("document.documentElement.style.setProperty('--safe-area-top','" + top
      + "px');document.documentElement.style.setProperty('--safe-area-bottom','" + bottom + "px');true;");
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

  private acceptPrivacy(): void {
    setString(PREF_KEY_PRIVACY_CONSENT, PRIVACY_POLICY_VERSION).then(() => { this.consented = true; });
  }

  private declinePrivacy(): void {
    (getContext(this) as common.UIAbilityContext).terminateSelf();
  }

  onBackPress(): boolean {
    if (!this.consented) return false;
    if (this.ready) this.controller.runJavaScript('window.__harmonyBridge__?.back();true;');
    return true;
  }

  @Builder
  PrivacyConsentGate() {
    Column() {
      Text('弄文笔记隐私政策').fontSize(22).fontWeight(FontWeight.Bold).fontColor('#111827')
        .width('100%').margin({ top: 56 })
      Text('使用前请阅读并同意以下条款').fontSize(14).fontColor('#6B7280').width('100%').margin({ top: 8, bottom: 16 })
      Scroll() {
        Column({ space: 14 }) {
          ForEach(PRIVACY_POLICY_SECTIONS, (section: string) => {
            Text(section).fontSize(14).lineHeight(22).fontColor('#374151').width('100%')
          }, (section: string) => section)
        }.width('100%').alignItems(HorizontalAlign.Start)
      }
      .layoutWeight(1).width('100%').scrollBar(BarState.Auto).edgeEffect(EdgeEffect.Spring)
      Row({ space: 12 }) {
        Button('不同意').layoutWeight(1).height(44).backgroundColor('#F3F4F6').fontColor('#374151')
          .onClick(() => this.declinePrivacy())
        Button('同意并继续').layoutWeight(1).height(44).backgroundColor('#111827').fontColor('#FFFFFF')
          .onClick(() => this.acceptPrivacy())
      }.width('100%').margin({ top: 16 })
    }
    .width('100%').height('100%').padding({ left: 24, right: 24, bottom: 24 }).backgroundColor('#FFFFFF')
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
      // 未同意隐私政策前不创建 WebView，避免任何页面加载先于用户同意。
      if (this.consented) {
        this.AppContent()
      } else if (this.consentLoaded) {
        this.PrivacyConsentGate()
      }
    }.width('100%').height('100%')
  }
}
