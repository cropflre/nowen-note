package com.nowen.note;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.nio.charset.StandardCharsets;

public class AttachmentFileNameTest {
  @Test
  public void keepsOrdinaryNames() {
    assertEquals("季度报告 v2.final.pdf", AttachmentFileName.sanitize("季度报告 v2.final.pdf"));
    assertEquals("README", AttachmentFileName.sanitize("README"));
  }

  @Test
  public void removesPathSeparatorsAndControlCharacters() {
    assertEquals("_.._databases_a_b.db", AttachmentFileName.sanitize("/../databases/a\nb.db"));
    assertFalse(AttachmentFileName.sanitize("a\\..\\b\u0000.txt").matches(".*[\\\\/\u0000].*"));
    assertEquals("a_gpj.exe", AttachmentFileName.sanitize("a\u202Egpj.exe"));
  }

  @Test
  public void neverReturnsAnEmptyOrHiddenName() {
    for (String value : new String[] { null, "", "  ", "..", "..." }) assertEquals("attachment", AttachmentFileName.sanitize(value));
    assertEquals("env", AttachmentFileName.sanitize(".env"));
  }

  @Test
  public void limitsLengthWithoutBreakingCharactersOrLosingExtension() {
    StringBuilder name = new StringBuilder();
    for (int index = 0; index < 120; index++) name.append("附😀");
    String result = AttachmentFileName.sanitize(name + ".tar.gz");
    assertTrue(result.endsWith(".gz"));
    assertTrue(result.getBytes(StandardCharsets.UTF_8).length <= 200);
    assertFalse(result.contains("\uFFFD") || result.contains("?"));
  }
}
