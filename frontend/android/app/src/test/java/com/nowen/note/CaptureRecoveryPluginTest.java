package com.nowen.note;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

public class CaptureRecoveryPluginTest {
  private static final long LEFT_AT = 1_800_000_000_000L;
  @Rule public TemporaryFolder folder = new TemporaryFolder();

  private void write(String name, int bytes, long modified) throws IOException {
    File file = new File(folder.getRoot(), name);
    try (FileOutputStream output = new FileOutputStream(file)) { output.write(new byte[bytes]); }
    assertTrue(file.setLastModified(modified));
  }

  private List<String> undelivered(long activeAt) {
    return CaptureRecoveryPlugin.undelivered(folder.getRoot(), activeAt).stream().map(File::getName).collect(Collectors.toList());
  }

  @Test
  public void findsPhotosWrittenAfterTheAppWasLeft() throws IOException {
    write("JPEG_20261223_101010_2.jpg", 10, LEFT_AT + 20_000);
    write("JPEG_20261223_101000_1.jpg", 10, LEFT_AT + 5_000);
    assertEquals(List.of("JPEG_20261223_101000_1.jpg", "JPEG_20261223_101010_2.jpg"), undelivered(LEFT_AT));
  }

  @Test
  public void ignoresDeliveredCancelledAndUnrelatedFiles() throws IOException {
    write("JPEG_20261223_100000_1.jpg", 10, LEFT_AT - 60_000); // 回到应用之后又离开过，说明已经交回来
    write("JPEG_20261223_101010_2.jpg", 0, LEFT_AT + 5_000);   // 用户取消
    write("vacation.jpg", 10, LEFT_AT + 5_000);
    assertTrue(undelivered(LEFT_AT).isEmpty());
  }

  @Test
  public void keepsPhotosWhoseFileTimeIsRoundedDownToSeconds() throws IOException {
    write("JPEG_20261223_101010_3.jpg", 10, LEFT_AT);
    assertEquals(1, undelivered(LEFT_AT + 400).size());
  }

  @Test
  public void photosHandedBackJustBeforeReturningAreNotOffered() throws IOException {
    write("JPEG_20261226_085530_5.jpg", 10, LEFT_AT);
    assertTrue(undelivered(CaptureRecoveryPlugin.returnedAt(LEFT_AT + 300)).isEmpty());
  }

  @Test
  public void deletesOnlyOldPhotosThatWereAlreadyDelivered() throws IOException {
    long week = 7L * 24 * 60 * 60 * 1000;
    write("JPEG_20261201_100000_old.jpg", 10, LEFT_AT - week - 1);
    write("JPEG_20261201_100000_waiting.jpg", 10, LEFT_AT - week - 1); // 还等着用户恢复插入
    write("JPEG_20261223_100000_recent.jpg", 10, LEFT_AT - week + 1);
    write("vacation.jpg", 10, LEFT_AT - 2 * week);
    CaptureRecoveryPlugin.deleteDelivered(folder.getRoot(), Set.of("JPEG_20261201_100000_waiting.jpg"), LEFT_AT);
    assertEquals(Set.of("JPEG_20261201_100000_waiting.jpg", "JPEG_20261223_100000_recent.jpg", "vacation.jpg"), Set.of(folder.getRoot().list()));
    CaptureRecoveryPlugin.deleteDelivered(null, Set.of(), LEFT_AT);
  }

  @Test
  public void findsNothingOnFirstLaunchOrWithoutAFolder() throws IOException {
    write("JPEG_20261223_101010_4.jpg", 10, LEFT_AT);
    assertTrue(undelivered(Long.MAX_VALUE).isEmpty());
    assertTrue(CaptureRecoveryPlugin.undelivered(null, LEFT_AT).isEmpty());
    assertTrue(CaptureRecoveryPlugin.undelivered(new File(folder.getRoot(), "missing"), LEFT_AT).isEmpty());
  }
}
