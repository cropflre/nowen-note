package com.nowen.note;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** 附件在本机文件和服务器之间直接流式传输，不经过页面内存。 */
@CapacitorPlugin(name = "AttachmentTransfer")
public final class AttachmentTransferPlugin extends Plugin {
  private static final ExecutorService EXECUTOR = Executors.newCachedThreadPool();
  private final ConcurrentHashMap<String, AttachmentTransferClient> active = new ConcurrentHashMap<>();

  private interface Transfer {
    AttachmentTransferClient.Result run(AttachmentTransferClient client, File file, String url, String token, long timeoutMs) throws Exception;
  }

  @PluginMethod
  public void upload(PluginCall call) {
    start(call, (client, file, url, token, timeoutMs) -> client.upload(url, token, file, timeoutMs));
  }

  @PluginMethod
  public void download(PluginCall call) {
    long expectedSize = number(call, "expectedSize");
    start(call, (client, file, url, token, timeoutMs) -> client.download(url, token, file, expectedSize, timeoutMs));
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

  private void start(PluginCall call, Transfer transfer) {
    String transferId = call.getString("transferId", "");
    String url = call.getString("url", "");
    String token = call.getString("token", "");
    String path = call.getString("path", "");
    long timeoutMs = number(call, "timeoutMs");
    if (transferId.isEmpty() || token.isEmpty() || path.isEmpty() || timeoutMs <= 0) {
      call.reject("Invalid transfer request");
      return;
    }
    AttachmentTransferClient client = new AttachmentTransferClient();
    active.put(transferId, client);
    EXECUTOR.execute(() -> {
      try {
        File file = AttachmentTransferClient.resolveFile(getContext().getFilesDir(), path, url);
        AttachmentTransferClient.Result result = transfer.run(client, file, url, token, timeoutMs);
        JSObject value = new JSObject();
        value.put("status", result.status);
        value.put("body", result.body);
        if (result.sha256 != null) {
          value.put("size", result.size);
          value.put("sha256", result.sha256);
        }
        call.resolve(value);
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
