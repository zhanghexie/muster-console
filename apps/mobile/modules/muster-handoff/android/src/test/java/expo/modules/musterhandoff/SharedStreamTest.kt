package expo.modules.musterhandoff

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.ByteArrayOutputStream

class SharedStreamTest {
  @Test fun exactLimitCanSpanMultipleReads() {
    val body = ByteArray(65539) { (it % 256).toByte() }
    val out = ByteArrayOutputStream()
    assertEquals(body.size, copySharedStream(body.inputStream(), out, body.size))
    assertArrayEquals(body, out.toByteArray())
  }

  @Test fun emptyFilesAndExhaustedBatchFail() {
    for (size in 0..1) {
      val out = ByteArrayOutputStream()
      assertThrows(IllegalArgumentException::class.java) {
        copySharedStream(ByteArray(size).inputStream(), out, 0)
      }
      assertEquals(0, out.size())
    }
  }

  @Test fun providerCannotWritePastRemainingBudget() {
    val out = ByteArrayOutputStream()
    assertThrows(IllegalArgumentException::class.java) {
      copySharedStream(ByteArray(65539).inputStream(), out, 65538)
    }
    assertEquals(65536, out.size())
  }
}
