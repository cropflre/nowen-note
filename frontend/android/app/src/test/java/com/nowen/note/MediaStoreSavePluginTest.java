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
}
