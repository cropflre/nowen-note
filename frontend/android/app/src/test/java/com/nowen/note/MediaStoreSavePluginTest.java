package com.nowen.note;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.List;

public class MediaStoreSavePluginTest {
  private static final String OWN = "com.nowen.note";

  @Test
  public void opensFilesOnlyWhenAnotherAppCanHandleThem() {
    assertTrue(MediaStoreSavePlugin.hasOtherApp(OWN, List.of(OWN, "com.example.reader")));
    assertFalse(MediaStoreSavePlugin.hasOtherApp(OWN, List.of(OWN, OWN)));
    assertFalse(MediaStoreSavePlugin.hasOtherApp(OWN, List.of()));
  }

  @Test
  public void recognisesEarlierCopiesOfTheSameFileByTheSystemNumbering() {
    assertTrue(MediaStoreSavePlugin.isSameOrNumbered("笔记 (终稿).pdf", "笔记 (终稿).pdf"));
    assertTrue(MediaStoreSavePlugin.isSameOrNumbered("笔记 (终稿) (12).pdf", "笔记 (终稿).pdf"));
    assertTrue(MediaStoreSavePlugin.isSameOrNumbered("README (1)", "README"));
    assertFalse(MediaStoreSavePlugin.isSameOrNumbered("笔记 (终稿).docx", "笔记 (终稿).pdf"));
    assertFalse(MediaStoreSavePlugin.isSameOrNumbered("笔记 (终稿)2.pdf", "笔记 (终稿).pdf"));
    assertFalse(MediaStoreSavePlugin.isSameOrNumbered(null, "笔记.pdf"));
  }

  @Test
  public void detectsStorageFullErrorsForDirectReporting() {
    assertTrue(MediaStoreSavePlugin.isNoSpaceError(new java.io.IOException("write failed: ENOSPC (No space left on device)")));
    assertTrue(MediaStoreSavePlugin.isNoSpaceError(new java.io.IOException("No space left")));
    assertFalse(MediaStoreSavePlugin.isNoSpaceError(new SecurityException("Permission denial")));
    assertFalse(MediaStoreSavePlugin.isNoSpaceError(null));
  }
}
