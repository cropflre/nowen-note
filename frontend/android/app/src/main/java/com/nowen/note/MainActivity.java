package com.nowen.note;

import android.content.Intent;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.ViewGroup;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;

import androidx.lifecycle.Lifecycle;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
  private static final long PAGE_RETRY_MS = 60_000;
  /** 网页进程上一次意外结束的时间。界面重建后还要用，所以不放在实例里。 */
  private static long pageGoneAt = -PAGE_RETRY_MS;
  private boolean pageGone;

  @Override
  public void onCreate(Bundle savedInstanceState) {
    registerPlugin(MediaStoreSavePlugin.class);
    registerPlugin(ShareImportPlugin.class);
    registerPlugin(NativePrintPlugin.class);
    registerPlugin(EditorPerformancePlugin.class);
    registerPlugin(AttachmentMediaPlugin.class);
    registerPlugin(AttachmentTransferPlugin.class);
    registerPlugin(CaptureRecoveryPlugin.class);
    registerPlugin(ClipboardReadPlugin.class);
    registerPlugin(EncryptedContentGuardPlugin.class);
    registerPlugin(ServerTlsDiagnosticsPlugin.class);
    registerPlugin(HotUpdateRuntimePlugin.class);
    registerPlugin(TaskWidgetPlugin.class);
    registerPlugin(SystemBarThemePlugin.class);
    CaptureRecoveryPlugin.collect(this);
    super.onCreate(savedInstanceState);

    // Keep Android WebView's native long-press selection / ActionMode path enabled.
    // Some devices or input methods otherwise leave only a caret handle and never
    // expose Cut / Copy / Select all, even though the page content is editable.
    if (getBridge() != null) {
      getBridge().addWebViewListener(new WebViewListener() {
        @Override
        public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
          return recoverPage();
        }
      });
      WebView webView = getBridge().getWebView();
      if (webView != null) {
        webView.setLongClickable(true);
        webView.setHapticFeedbackEnabled(true);
      }
    }

    ShareImportPlugin.captureIntent(this, getIntent());
  }

  /**
   * 网页进程崩溃或被系统回收时重建界面；不处理的话整个应用会跟着退出。
   * 一分钟内又发生一次就不再重建，免得没完没了。
   */
  private boolean recoverPage() {
    long now = SystemClock.elapsedRealtime();
    if (now - pageGoneAt < PAGE_RETRY_MS) return false;
    pageGoneAt = now;
    pageGone = true;
    // 在后台时等用户回来再重建，不然系统刚收回的内存又被占走。
    if (getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED)) recreate();
    return true;
  }

  @Override
  public void onStart() {
    super.onStart();
    if (pageGone) recreate();
  }

  @Override
  public void onPause() {
    CaptureRecoveryPlugin.markLeft(this);
    super.onPause();
  }

  @Override
  public void onResume() {
    super.onResume();
    CaptureRecoveryPlugin.markReturned(this);
  }

  @Override
  public void onDestroy() {
    WebView webView = getBridge() == null ? null : getBridge().getWebView();
    LocalDatabaseConnections.close(getBridge());
    super.onDestroy();
    // Capacitor 等窗口分离的回调才销毁网页，而界面重建时收不到它，旧网页会一直留在应用里。
    if (webView == null) return;
    if (webView.getParent() instanceof ViewGroup) ((ViewGroup) webView.getParent()).removeView(webView);
    webView.destroy();
  }

  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    setIntent(intent);
    ShareImportPlugin.captureIntent(this, intent);
  }
}
