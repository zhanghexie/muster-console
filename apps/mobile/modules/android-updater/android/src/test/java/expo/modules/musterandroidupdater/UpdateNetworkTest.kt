package expo.modules.musterandroidupdater

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.InputStream

class UpdateNetworkTest {
  @Test fun acceptsAReleaseWithContinuousProgressAtOneMegabitPerSecond() {
    val size = 148_615_136L
    val input = ThrottledResponse(size, bytesPerSecond = 125_000)
    val received = copyApkResponse(input, size, {}, input::nanoTime) { _, _, _ -> }
    assertEquals(size, received)
  }

  @Test fun rejectsAnOngoingDownloadThatCannotFinishWithinTheBudget() {
    val input = ThrottledResponse(MAX_APK_BYTES, bytesPerSecond = 64 * 1024)
    val failure = assertThrows(UpdateRejected::class.java) {
      copyApkResponse(input, MAX_APK_BYTES, {}, input::nanoTime) { _, _, _ -> }
    }
    assertEquals("更新传输超时，请重试。", failure.message)
  }

  @Test fun finalReadCannotCompleteAfterTheDeadline() {
    var elapsed = 0L
    val input = object : InputStream() {
      private var delivered = false

      override fun read(): Int = throw UnsupportedOperationException("The updater reads in chunks")

      override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (delivered) {
          elapsed = 601_000_000_000L
          return -1
        }
        delivered = true
        return 1024
      }
    }
    assertThrows(UpdateRejected::class.java) {
      copyApkResponse(input, 1024, {}, { elapsed }) { _, _, _ -> }
    }
  }

  private class ThrottledResponse(private val size: Long, private val bytesPerSecond: Long) : InputStream() {
    private var delivered = 0L

    fun nanoTime(): Long = delivered * 1_000_000_000 / bytesPerSecond

    override fun read(): Int = throw UnsupportedOperationException("The updater reads in chunks")

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
      if (delivered == size) return -1
      val count = minOf(size - delivered, length.toLong()).toInt()
      buffer.fill(0, offset, offset + count)
      delivered += count
      return count
    }
  }
}
