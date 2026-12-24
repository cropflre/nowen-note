package com.nowen.note;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** 附件和导出文件在本机与服务器之间直接流式传输，不经过页面内存。 */
@CapacitorPlugin(name = "AttachmentTransfer")
public final class AttachmentTransferPlugin extends Plugin {
  private static final ExecutorService EXECUTOR = Executors.newCachedThreadPool();
  private static final long EXPORT_TTL_MS = 60 * 60 * 1000L;
  private static final long PROGRESS_INTERVAL_MS = 250;
  private final ConcurrentHashMap<String, AttachmentTransferClient> active = new ConcurrentHashMap<>();

  private interface Transfer {
    AttachmentTransferClient.Result run(AttachmentTransferClient client, File file, String url, String token, long timeoutMs) throws Exception;
  }

  private interface Task { JSObject run(AttachmentTransferClient client) throws Exception; }

  @Override
  public void load() {
    File cache = getContext().getCacheDir();
    EXECUTOR.execute(() -> AttachmentTransferClient.deleteExportsBefore(cache, System.currentTimeMillis() - EXPORT_TTL_MS));
  }

  @PluginMethod
  public void upload(PluginCall call) {
    transfer(call, (client, file, url, token, timeoutMs) -> client.upload(url, token, file, timeoutMs));
  }

  @PluginMethod
  public void download(PluginCall call) {
    long expectedSize = number(call, "expectedSize");
    transfer(call, (client, file, url, token, timeoutMs) -> client.download(url, token, file, expectedSize, timeoutMs));
  }

  /** 把服务器上现成的文件写进应用缓存目录。服务器没有返回 200 时只回传状态和说明。 */
  @PluginMethod
  public void downloadExport(PluginCall call) {
    String transferId = call.getString("transferId", "");
    String url = call.getString("url", "");
    long timeoutMs = number(call, "timeoutMs");
    if (transferId.isEmpty() || timeoutMs <= 0) {
      call.reject("Invalid transfer request");
      return;
    }
    Map<String, String> headers = new HashMap<>();
    JSObject requested = call.getObject("headers", new JSObject());
    for (Iterator<String> names = requested.keys(); names.hasNext(); ) {
      String name = names.next();
      headers.put(name, requested.getString(name, ""));
    }
    long[] reported = { 0 };
    start(call, transferId, (client) -> {
      File file = AttachmentTransferClient.resolveExportFile(getContext().getCacheDir(), transferId);
      AttachmentTransferClient.Result result = client.downloadExport(url, headers, file, timeoutMs, (loaded, total) -> {
        long now = System.currentTimeMillis();
        if (now - reported[0] < PROGRESS_INTERVAL_MS) return;
        reported[0] = now;
        JSObject progress = new JSObject();
        progress.put("transferId", transferId);
        progress.put("loaded", loaded);
        progress.put("total", total);
        notifyListeners("progress", progress);
      });
      JSObject value = new JSObject();
      value.put("status", result.status);
      value.put("body", result.body);
      if (result.sha256 != null) {
        value.put("size", result.size);
        value.put("path", file.getPath());
        value.put("contentType", result.contentType);
        value.put("contentDisposition", result.contentDisposition);
      }
      return value;
    });
  }

  @PluginMethod
  public void cancel(PluginCall call) {
    AttachmentTransferClient client = active.get(call.getString("transferId", ""));
    // 断开连接会碰网络，不能放在主线程。
    if (client != null) EXECUTOR.execute(client::cancel);
    call.resolve();
  }

  @Override
  protected void handleOnDestroy() {
    for (AttachmentTransferClient client : active.values()) EXECUTOR.execute(client::cancel);
  }

  private void transfer(PluginCall call, Transfer transfer) {
    String transferId = call.getString("transferId", "");
    String url = call.getString("url", "");
    String token = call.getString("token", "");
    String path = call.getString("path", "");
    long timeoutMs = number(call, "timeoutMs");
    if (transferId.isEmpty() || token.isEmpty() || path.isEmpty() || timeoutMs <= 0) {
      call.reject("Invalid transfer request");
      return;
    }
    start(call, transferId, (client) -> {
      File file = AttachmentTransferClient.resolveFile(getContext().getFilesDir(), path, url);
      AttachmentTransferClient.Result result = transfer.run(client, file, url, token, timeoutMs);
      JSObject value = new JSObject();
      value.put("status", result.status);
      value.put("body", result.body);
      if (result.sha256 != null) {
        value.put("size", result.size);
        value.put("sha256", result.sha256);
      }
      return value;
    });
  }

  private void start(PluginCall call, String transferId, Task task) {
    AttachmentTransferClient client = new AttachmentTransferClient();
    active.put(transferId, client);
    EXECUTOR.execute(() -> {
      try {
        call.resolve(task.run(client));
      } catch (AttachmentTransferClient.DownloadFailure error) {
        call.reject("Attachment transfer failed", error.code);
      } catch (Exception error) {
        // 异常信息里可能带服务器地址，只回传类型。
        call.reject("Attachment transfer failed: " + error.getClass().getSimpleName());
      } finally {
        active.remove(transferId, client);
      }
    });
  }

  private static long number(PluginCall call, String name) {
    return Math.round(call.getData().optDouble(name, 0));
  }
}
