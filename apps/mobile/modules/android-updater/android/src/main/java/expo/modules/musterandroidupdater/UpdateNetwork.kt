package expo.modules.musterandroidupdater

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.net.URI
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import javax.net.ssl.HttpsURLConnection

private const val LOCAL_APK_CHECK_LIMIT_MS = 10 * 60_000L
private const val MIN_DOWNLOAD_LIMIT_MS = 10 * 60_000L
private const val MAX_DOWNLOAD_LIMIT_MS = 90 * 60_000L
private const val DOWNLOAD_BUDGET_BYTES_PER_SECOND = 96 * 1024L
private const val MANIFEST_LIMIT_MS = 25_000L
private const val COPY_BUFFER_BYTES = 65_536

internal fun readManifest(url: URI, checkActive: () -> Unit): String = response(url) { input, declaredLength ->
  if (declaredLength > MAX_MANIFEST_BYTES) throw UpdateRejected("更新清单超出大小限制。")
  val output = ByteArrayOutputStream()
  transfer(input, MAX_MANIFEST_BYTES.toLong(), MANIFEST_LIMIT_MS, checkActive) { bytes, count, _ ->
    output.write(bytes, 0, count)
  }
  output.toString(StandardCharsets.US_ASCII.name()).trim()
}

internal fun downloadApk(
  url: URI,
  target: File,
  release: UpdateManifest,
  checkActive: () -> Unit,
  report: (Long) -> Unit,
) = response(url) { input, declaredLength ->
  if (declaredLength >= 0 && declaredLength != release.sizeBytes) throw UpdateRejected("安装包大小与更新清单不一致。")
  val digest = MessageDigest.getInstance("SHA-256")
  var lastProgress = System.nanoTime()
  FileOutputStream(target).use { file ->
    val count = copyApkResponse(input, release.sizeBytes, checkActive) { chunk, size, total ->
      digest.update(chunk, 0, size)
      file.write(chunk, 0, size)
      val now = System.nanoTime()
      if (total == release.sizeBytes || now - lastProgress >= 250_000_000L) {
        report(total)
        lastProgress = now
      }
    }
    if (count != release.sizeBytes || digestHex(digest.digest()) != release.sha256) {
      throw UpdateRejected("安装包校验失败，请重新下载。")
    }
    file.fd.sync()
  }
}

internal fun copyApkResponse(
  input: InputStream,
  sizeBytes: Long,
  checkActive: () -> Unit,
  nanoTime: () -> Long = System::nanoTime,
  write: (ByteArray, Int, Long) -> Unit,
): Long {
  val durationMs = (sizeBytes * 1_000 + DOWNLOAD_BUDGET_BYTES_PER_SECOND - 1) / DOWNLOAD_BUDGET_BYTES_PER_SECOND
  val limit = durationMs.coerceIn(MIN_DOWNLOAD_LIMIT_MS, MAX_DOWNLOAD_LIMIT_MS)
  return transfer(input, sizeBytes, limit, checkActive, nanoTime, write)
}

internal fun verifyApkHash(file: File, release: UpdateManifest, checkActive: () -> Unit) {
  if (!file.isFile || file.length() != release.sizeBytes) throw UpdateRejected("安装包不完整，请重新下载。")
  val digest = MessageDigest.getInstance("SHA-256")
  val count = file.inputStream().use { input ->
    transfer(input, release.sizeBytes, LOCAL_APK_CHECK_LIMIT_MS, checkActive) { chunk, size, _ -> digest.update(chunk, 0, size) }
  }
  if (count != release.sizeBytes || digestHex(digest.digest()) != release.sha256) {
    throw UpdateRejected("安装包校验失败，请重新下载。")
  }
}

private fun <T> response(uri: URI, use: (InputStream, Long) -> T): T {
  val connection = uri.toURL().openConnection() as HttpsURLConnection
  try {
    connection.instanceFollowRedirects = false
    connection.useCaches = false
    connection.connectTimeout = 10_000
    connection.readTimeout = 15_000
    connection.setRequestProperty("Accept-Encoding", "identity")
    if (connection.responseCode != 200 || (connection.contentEncoding != null && connection.contentEncoding != "identity")) {
      throw UpdateRejected("更新服务没有返回可用的文件，请稍后重试。")
    }
    return connection.inputStream.use { input -> use(input, connection.contentLengthLong) }
  } finally {
    connection.disconnect()
  }
}

private fun transfer(
  input: InputStream,
  maximum: Long,
  durationMs: Long,
  checkActive: () -> Unit,
  nanoTime: () -> Long = System::nanoTime,
  write: (ByteArray, Int, Long) -> Unit,
): Long {
  val buffer = ByteArray(COPY_BUFFER_BYTES)
  val started = nanoTime()
  val durationNanos = durationMs * 1_000_000
  fun checkDeadline() {
    if (nanoTime() - started > durationNanos) throw UpdateRejected("更新传输超时，请重试。")
  }
  var total = 0L
  while (true) {
    checkActive()
    checkDeadline()
    val count = input.read(buffer)
    checkDeadline()
    if (count == -1) return total
    total += count
    if (total > maximum) throw UpdateRejected("更新文件超出大小限制。")
    write(buffer, count, total)
  }
}
