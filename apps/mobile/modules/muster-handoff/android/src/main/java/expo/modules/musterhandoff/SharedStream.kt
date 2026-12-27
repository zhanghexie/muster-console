package expo.modules.musterhandoff

import java.io.InputStream
import java.io.OutputStream

internal fun copySharedStream(input: InputStream, output: OutputStream, limit: Int): Int {
  val buffer = ByteArray(64 * 1024)
  var total = 0
  while (true) {
    val count = input.read(buffer)
    if (count == -1) break
    require(count in 1..(limit - total))
    output.write(buffer, 0, count)
    total += count
  }
  require(total > 0)
  return total
}
