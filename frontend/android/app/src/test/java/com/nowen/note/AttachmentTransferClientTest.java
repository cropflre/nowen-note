package com.nowen.note;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;
import static org.junit.Assume.assumeTrue;

import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

public class AttachmentTransferClientTest {
  private static final String ID = "123e4567-e89b-42d3-a456-426614174216";
  private static final String PATH = "attachments/0123456789abcdef/";

  @Rule public TemporaryFolder temporary = new TemporaryFolder();
  private final List<String> headers = new CopyOnWriteArrayList<>();
  private final CountDownLatch received = new CountDownLatch(1);
  private volatile byte[] requestBody = new byte[0];
  private volatile byte[] response = new byte[0];
  private volatile boolean silent;
  private ServerSocket server;

  @Before
  public void startServer() throws Exception {
    server = new ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"));
    Thread thread = new Thread(() -> {
      while (!server.isClosed()) {
        try (Socket socket = server.accept()) { serve(socket); } catch (IOException ignored) { /* 测试结束 */ }
      }
    });
    thread.setDaemon(true);
    thread.start();
  }

  @After
  public void stopServer() throws Exception { server.close(); }

  private void serve(Socket socket) throws IOException {
    InputStream input = socket.getInputStream();
    ByteArrayOutputStream head = new ByteArrayOutputStream();
    while (!head.toString("US-ASCII").endsWith("\r\n\r\n")) {
      int value = input.read();
      if (value < 0) return;
      head.write(value);
    }
    String text = head.toString("US-ASCII");
    headers.add(text);
    int length = 0;
    for (String line : text.split("\r\n")) if (line.toLowerCase().startsWith("content-length:")) length = Integer.parseInt(line.substring(15).trim());
    ByteArrayOutputStream body = new ByteArrayOutputStream();
    byte[] buffer = new byte[8192];
    while (body.size() < length) {
      int count = input.read(buffer);
      if (count < 0) return;
      body.write(buffer, 0, count);
    }
    requestBody = body.toByteArray();
    received.countDown();
    if (silent) { while (input.read() >= 0) { /* 等客户端断开 */ } return; }
    socket.getOutputStream().write(response);
    socket.getOutputStream().flush();
  }

  private void respond(String statusLine, String extra, byte[] body) throws IOException {
    ByteArrayOutputStream output = new ByteArrayOutputStream();
    output.write(("HTTP/1.1 " + statusLine + "\r\n" + extra + "Content-Length: " + body.length + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
    output.write(body);
    response = output.toByteArray();
  }

  private String url() { return "http://127.0.0.1:" + server.getLocalPort() + "/api/sync/v2/blob/" + ID + "?scopeKey=personal"; }

  private File file(String name) throws IOException { return AttachmentTransferClient.resolveFile(temporary.getRoot(), PATH + name, url()); }

  private static byte[] bytes(int size) {
    byte[] value = new byte[size];
    for (int index = 0; index < size; index++) value[index] = (byte) (index % 251);
    return value;
  }

  @Test
  public void uploadsFileBytesUnchangedWithFixedLength() throws Exception {
    File source = file(ID);
    assertTrue(source.getParentFile().mkdirs());
    byte[] content = bytes(300_000);
    Files.write(source.toPath(), content);
    respond("200 OK", "", "{\"stored\":true}".getBytes(StandardCharsets.UTF_8));

    AttachmentTransferClient.Result result = new AttachmentTransferClient().upload(url(), "secret", source, 10_000);

    assertEquals(200, result.status);
    assertEquals("{\"stored\":true}", result.body);
    assertArrayEquals(content, requestBody);
    assertTrue(headers.get(0).startsWith("PUT "));
    assertTrue(headers.get(0).contains("Authorization: Bearer secret"));
    assertFalse(headers.get(0).toLowerCase().contains("chunked"));
  }

  @Test
  public void returnsServerErrorBody() throws Exception {
    File source = file(ID);
    assertTrue(source.getParentFile().mkdirs());
    Files.write(source.toPath(), bytes(10));
    respond("413 Payload Too Large", "", "{\"code\":\"PAYLOAD_TOO_LARGE\"}".getBytes(StandardCharsets.UTF_8));
    AttachmentTransferClient.Result result = new AttachmentTransferClient().upload(url(), "secret", source, 10_000);
    assertEquals(413, result.status);
    assertEquals("{\"code\":\"PAYLOAD_TOO_LARGE\"}", result.body);
  }

  @Test
  public void downloadsToTemporaryFileAndHashesWhileReading() throws Exception {
    byte[] content = bytes(200_000);
    respond("200 OK", "", content);
    File target = file("." + ID + ".tmp-1");
    AttachmentTransferClient.Result result = new AttachmentTransferClient().download(url(), "secret", target, content.length, 10_000);
    StringBuilder expected = new StringBuilder();
    for (byte value : MessageDigest.getInstance("SHA-256").digest(content)) expected.append(String.format("%02x", value));
    assertEquals(content.length, result.size);
    assertEquals(expected.toString(), result.sha256);
    assertArrayEquals(content, Files.readAllBytes(target.toPath()));
  }

  @Test
  public void removesTemporaryFileWhenDownloadIsTooLargeOrTruncated() throws Exception {
    File target = file("." + ID + ".tmp-1");
    respond("200 OK", "", bytes(5000));
    try { new AttachmentTransferClient().download(url(), "secret", target, 10, 10_000); fail(); } catch (IOException expected) { /* 预期 */ }
    assertFalse(target.exists());
    response = "HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\nshort".getBytes(StandardCharsets.US_ASCII);
    try { new AttachmentTransferClient().download(url(), "secret", target, 100, 10_000); fail(); } catch (IOException expected) { /* 预期 */ }
    assertFalse(target.exists());
  }

  private String failureCode(File target, long expectedSize) throws Exception {
    try {
      new AttachmentTransferClient().download(url(), "secret", target, expectedSize, 10_000);
    } catch (AttachmentTransferClient.DownloadFailure error) {
      return error.code;
    } catch (IOException error) {
      return null;
    }
    throw new AssertionError("download should fail");
  }

  @Test
  public void separatesFailuresThatRetryingCannotFix() throws Exception {
    respond("200 OK", "", bytes(5000));
    assertEquals("DOWNLOAD_INVALID", failureCode(file("." + ID + ".tmp-1"), 10));
    // 剩余空间放不下时不读正文，也不留下临时文件。
    assertEquals("STORAGE_WRITE_FAILED", failureCode(file("." + ID + ".tmp-2"), Long.MAX_VALUE));
    assertFalse(file("." + ID + ".tmp-2").exists());
    // 本机文件打不开。
    File blocked = file("." + ID + ".tmp-3");
    assertTrue(new File(blocked, "child").mkdirs());
    assertEquals("STORAGE_WRITE_FAILED", failureCode(blocked, 5000));
    // 网络中断仍然可以重试。
    response = "HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\nshort".getBytes(StandardCharsets.US_ASCII);
    assertEquals(null, failureCode(file("." + ID + ".tmp-4"), 100));
  }

  @Test
  public void reportsFullStorageWhileWriting() throws Exception {
    // Linux 的 /dev/full 每次写入都返回空间不足；其他系统没有它，跳过。用链接指过去，失败后清理的只是链接。
    assumeTrue(new File("/dev/full").exists());
    File target = file("." + ID + ".tmp-1");
    assertTrue(target.getParentFile().mkdirs());
    Files.createSymbolicLink(target.toPath(), new File("/dev/full").toPath());
    respond("200 OK", "", bytes(5000));
    assertEquals("STORAGE_WRITE_FAILED", failureCode(target, 5000));
  }

  @Test
  public void doesNotFollowRedirects() throws Exception {
    respond("302 Found", "Location: http://127.0.0.1:" + server.getLocalPort() + "/elsewhere\r\n", new byte[0]);
    AttachmentTransferClient.Result result = new AttachmentTransferClient().download(url(), "secret", file("." + ID + ".tmp-1"), 0, 10_000);
    assertEquals(302, result.status);
    assertEquals(1, headers.size());
  }

  private String exportUrl() { return "http://127.0.0.1:" + server.getLocalPort() + "/api/export/download/token"; }

  private File export(String name) throws IOException { return AttachmentTransferClient.resolveExportFile(temporary.getRoot(), name); }

  @Test
  public void writesServerFileToCacheWithProgressAndServerFileName() throws Exception {
    byte[] content = bytes(300_000);
    respond("200 OK", "Content-Type: application/zip\r\nContent-Disposition: attachment; filename=\"a.zip\"\r\n", content);
    List<long[]> progress = new ArrayList<>();
    File target = export("export-1");
    AttachmentTransferClient.Result result = new AttachmentTransferClient().downloadExport(exportUrl(),
      Map.of("Authorization", "Bearer secret", "X-Folder-Unlock-Tokens", "folder"), target, 10_000, (loaded, total) -> progress.add(new long[] { loaded, total }));
    assertEquals(content.length, result.size);
    assertArrayEquals(content, Files.readAllBytes(target.toPath()));
    assertEquals("application/zip", result.contentType);
    assertEquals("attachment; filename=\"a.zip\"", result.contentDisposition);
    assertTrue(headers.get(0).contains("Authorization: Bearer secret"));
    assertTrue(headers.get(0).contains("X-Folder-Unlock-Tokens: folder"));
    assertArrayEquals(new long[] { content.length, content.length }, progress.get(progress.size() - 1));
  }

  @Test
  public void exportKeepsServerRefusalAndLeavesNoFile() throws Exception {
    respond("409 Conflict", "", "{\"code\":\"EXPORT_JOB_NOT_READY\"}".getBytes(StandardCharsets.UTF_8));
    File target = export("export-1");
    AttachmentTransferClient.Result refused = new AttachmentTransferClient().downloadExport(exportUrl(), Collections.emptyMap(), target, 10_000, null);
    assertEquals(409, refused.status);
    assertEquals("{\"code\":\"EXPORT_JOB_NOT_READY\"}", refused.body);
    assertFalse(target.exists());
    // 传到一半断开也不留下半个文件。
    response = "HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\nshort".getBytes(StandardCharsets.US_ASCII);
    try { new AttachmentTransferClient().downloadExport(exportUrl(), Collections.emptyMap(), target, 10_000, null); fail(); } catch (IOException expected) { /* 预期 */ }
    assertFalse(target.exists());
  }

  @Test
  public void exportStopsBeforeDownloadingWhenItCannotFit() throws Exception {
    // 声称有 4 EB：缓存一份、存到下载目录又一份，都放不下。
    response = "HTTP/1.1 200 OK\r\nContent-Length: 4611686018427387904\r\nConnection: close\r\n\r\nshort".getBytes(StandardCharsets.US_ASCII);
    try {
      new AttachmentTransferClient().downloadExport(exportUrl(), Collections.emptyMap(), export("export-1"), 10_000, null);
      fail();
    } catch (AttachmentTransferClient.DownloadFailure error) { assertEquals("STORAGE_WRITE_FAILED", error.code); }
  }

  @Test
  public void exportOnlyWritesDirectlyInsideDownloadCache() throws Exception {
    for (String name : new String[] { "", ".", "../secret", "../../databases/notes.db", "folder/file", "/etc/hosts" }) {
      try { export(name); fail(name); } catch (IOException expected) { /* 预期 */ }
    }
    try { new AttachmentTransferClient().downloadExport("file:///etc/hosts", Collections.emptyMap(), export("a"), 10_000, null); fail(); } catch (IOException expected) { /* 预期 */ }
  }

  @Test
  public void removesOnlyOldLeftoversFromDownloadCache() throws Exception {
    File old = export("old"), fresh = export("fresh");
    assertTrue(old.getParentFile().mkdirs());
    Files.write(old.toPath(), bytes(10));
    Files.write(fresh.toPath(), bytes(10));
    assertTrue(old.setLastModified(System.currentTimeMillis() - 2 * 60 * 60 * 1000));
    AttachmentTransferClient.deleteExportsBefore(temporary.getRoot(), System.currentTimeMillis() - 60 * 60 * 1000);
    assertFalse(old.exists());
    assertTrue(fresh.exists());
  }

  @Test
  public void cancelDisconnectsWaitingUpload() throws Exception {
    silent = true;
    File source = file(ID);
    assertTrue(source.getParentFile().mkdirs());
    Files.write(source.toPath(), bytes(10));
    AttachmentTransferClient client = new AttachmentTransferClient();
    CountDownLatch finished = new CountDownLatch(1);
    new Thread(() -> {
      try { client.upload(url(), "secret", source, 60_000); } catch (IOException expected) { finished.countDown(); }
    }).start();
    assertTrue(received.await(5, TimeUnit.SECONDS));
    client.cancel();
    assertTrue(finished.await(5, TimeUnit.SECONDS));
  }

  @Test
  public void onlyAllowsMatchingFilesInsideAttachmentDirectory() throws Exception {
    for (String path : new String[] { "../secret", "attachments/../databases/" + ID, "databases/" + ID, PATH + "another-file" }) {
      try { AttachmentTransferClient.resolveFile(temporary.getRoot(), path, url()); fail(path); } catch (IOException expected) { /* 预期 */ }
    }
    for (String target : new String[] { "file:///api/sync/v2/blob/" + ID, "https://nas.test/api/notes/" + ID }) {
      try { AttachmentTransferClient.resolveFile(temporary.getRoot(), PATH + ID, target); fail(target); } catch (IOException expected) { /* 预期 */ }
    }
  }
}
