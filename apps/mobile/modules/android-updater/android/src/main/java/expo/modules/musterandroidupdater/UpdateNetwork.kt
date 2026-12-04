package expo.modules.musterandroidupdater

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.URI
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.concurrent.CancellationException
import javax.net.ssl.HttpsURLConnection

private const val LOCAL_APK_CHECK_LIMIT_MS = 10 * 60_000L
private const val MIN_DOWNLOAD_LIMIT_MS = 10 * 60_000L
private const val MAX_DOWNLOAD_LIMIT_MS = 90 * 60_000L
private const val DOWNLOAD_BUDGET_BYTES_PER_SECOND = 96 * 1024L
private const val MANIFEST_LIMIT_MS = 25_000L
private const val COPY_BUFFER_BYTES = 65_536
private const val UNAVAILABLE = "更新服务没有返回可用的文件，请稍后重试。"
private const val TRANSFER_TIMEOUT = "更新传输超时，请重试。"
private const val TRANSFER_INTERRUPTED = "安装包下载中断，请检查网络后重试。"
private const val BAD_APK_LENGTH = "安装包大小与更新清单不一致。"
private val RETRYABLE_APK_STATUSES = setOf(408, 429, 500, 502, 503, 504)

private class ApkDownloadInterrupted(message: String) : Exception(message)

internal fun readManifest(url: URI, checkActive: () -> Unit): String = connection(url, ::httpsConnection) { request ->
  val status = request.responseCode
  if (status == 404) throw ManifestNotPublished()
  if (status in RETRYABLE_APK_STATUSES) throw IOException(UNAVAILABLE)
  if (status != 200 || !identityEncoding(request.contentEncoding)) throw UpdateRejected(UNAVAILABLE)
  if (request.contentLengthLong > MAX_MANIFEST_BYTES) throw UpdateRejected("更新清单超出大小限制。")
  request.inputStream.use { input ->
    val output = ByteArrayOutputStream()
    transfer(input, MAX_MANIFEST_BYTES.toLong(), deadline(MANIFEST_LIMIT_MS, checkActive)) { bytes, count, _ ->
      output.write(bytes, 0, count)
    }
    output.toString(StandardCharsets.US_ASCII.name()).trim()
  }
}

internal fun downloadApk(
  url: URI,
  target: PartialApkStore,
  release: UpdateManifest,
  checkActive: () -> Unit,
  connect: (URI) -> HttpsURLConnection = ::httpsConnection,
  nanoTime: () -> Long = System::nanoTime,
  report: (Long) -> Unit,
) {
  val identity = ApkDownloadIdentity(release, url)
  val budget = deadline(apkDownloadBudget(release.sizeBytes), checkActive, nanoTime) { ApkDownloadInterrupted(TRANSFER_TIMEOUT) }
  var complete = false
  var retain = false
  try {
    val partial = target.begin(identity)
    if (partial?.offset != release.sizeBytes) {
      val downloaded = fetchApk(url, target, identity, partial, budget, connect, nanoTime, report)
      if (!downloaded) {
        target.beginFull(identity, null)
        // An invalid range reply is never consumed. Reuse the existing deadline.
        if (!fetchApk(url, target, identity, null, budget, connect, nanoTime, report)) throw UpdateRejected(UNAVAILABLE)
      }
    }
    verifyApkHash(target.file, release, budget)
    report(release.sizeBytes)
    complete = true
  } catch (interrupted: ApkDownloadInterrupted) {
    retain = true
    throw UpdateRejected(interrupted.message ?: TRANSFER_INTERRUPTED)
  } catch (cancelled: CancellationException) {
    retain = true
    throw cancelled
  } finally {
    if (!complete) target.finish(identity, retain)
  }
}

private fun fetchApk(
  url: URI,
  target: PartialApkStore,
  identity: ApkDownloadIdentity,
  partial: ApkResume?,
  check: () -> Unit,
  connect: (URI) -> HttpsURLConnection,
  nanoTime: () -> Long,
  report: (Long) -> Unit,
): Boolean {
  check()
  return connection(url, { uri -> interrupted { connect(uri) } }) { request ->
    if (partial != null) {
      request.setRequestProperty("Range", "bytes=${partial.offset}-")
      request.setRequestProperty("If-Range", partial.etag)
    }
    val status = interrupted { request.responseCode }
    check()
    // A temporary server error supplies no APK bytes or new validator.
    if (partial != null && status in RETRYABLE_APK_STATUSES) throw ApkDownloadInterrupted(UNAVAILABLE)
    if (status == 416 && partial != null) return@connection false
    val offset = if (status == 206 && partial != null) {
      if (!validApkRange(request, identity.sizeBytes, partial)) return@connection false
      if (!target.file.isFile || target.file.length() != partial.offset) throw UpdateRejected("未完成的安装包已变更，请重新下载。")
      partial.offset
    } else {
      if (status != 200 || !request.isIdentity() || request.hasHeader("Content-Range") || request.isMultipart()) {
        throw UpdateRejected(UNAVAILABLE)
      }
      if (!request.hasLength(identity.sizeBytes)) throw UpdateRejected(BAD_APK_LENGTH)
      target.beginFull(identity, strongApkEtag(request.singleHeader("ETag")))
      0L
    }
    report(offset)
    val input = interrupted { request.inputStream }
    try {
      FileOutputStream(target.file, offset > 0).use { file ->
        // The system can clear cache storage after the path check above. Check
        // the actual open descriptor before grafting the response onto it.
        if (file.channel.size() != offset) throw UpdateRejected("未完成的安装包已变更，请重新下载。")
        var lastProgress = nanoTime()
        val count = transfer(input, identity.sizeBytes - offset, check, readApk = true) { chunk, size, received ->
          file.write(chunk, 0, size)
          val total = offset + received
          val now = nanoTime()
          if (total == identity.sizeBytes || now - lastProgress >= 250_000_000L) {
            report(total)
            lastProgress = now
          }
        }
        if (count != identity.sizeBytes - offset) throw ApkDownloadInterrupted(TRANSFER_INTERRUPTED)
        file.fd.sync()
      }
    } finally {
      // A close error cannot make a short or oversized response valid, and the
      // completed on-disk file is always checked against the signed full hash.
      runCatching { input.close() }
    }
    true
  }
}

private fun validApkRange(request: HttpsURLConnection, size: Long, partial: ApkResume): Boolean =
  request.isIdentity() && !request.isMultipart() &&
    request.singleHeader("Content-Range")?.equals("bytes ${partial.offset}-${size - 1}/$size", ignoreCase = true) == true &&
    strongApkEtag(request.singleHeader("ETag")) == partial.etag &&
    request.hasLength(size - partial.offset)

private fun HttpsURLConnection.headers(name: String): List<String> =
  headerFields.entries.filter { (header, _) -> header?.equals(name, ignoreCase = true) == true }
    .flatMap { (_, values) -> values.orEmpty() }

private fun HttpsURLConnection.singleHeader(name: String): String? = headers(name).singleOrNull()?.trim()
private fun HttpsURLConnection.hasHeader(name: String): Boolean = headers(name).isNotEmpty()
private fun HttpsURLConnection.isMultipart(): Boolean =
  headers("Content-Type").any { it.substringBefore(';').trim().equals("multipart/byteranges", ignoreCase = true) }
private fun HttpsURLConnection.isIdentity(): Boolean =
  headers("Content-Encoding").let { it.isEmpty() || it.size == 1 && identityEncoding(it.single().trim()) }
private fun HttpsURLConnection.hasLength(expected: Long): Boolean =
  headers("Content-Length").let { values ->
    values.isEmpty() || values.singleOrNull()?.trim()?.let { raw -> raw.all { it in '0'..'9' } && raw.toLongOrNull() == expected } == true
  }

private fun identityEncoding(value: String?): Boolean = value == null || value.equals("identity", ignoreCase = true)

internal fun copyApkResponse(
  input: InputStream,
  sizeBytes: Long,
  checkActive: () -> Unit,
  nanoTime: () -> Long = System::nanoTime,
  write: (ByteArray, Int, Long) -> Unit,
): Long = transfer(input, sizeBytes, deadline(apkDownloadBudget(sizeBytes), checkActive, nanoTime), write = write)

private fun apkDownloadBudget(sizeBytes: Long): Long {
  val durationMs = (sizeBytes * 1_000 + DOWNLOAD_BUDGET_BYTES_PER_SECOND - 1) / DOWNLOAD_BUDGET_BYTES_PER_SECOND
  return durationMs.coerceIn(MIN_DOWNLOAD_LIMIT_MS, MAX_DOWNLOAD_LIMIT_MS)
}

internal fun verifyApkHash(file: File, release: UpdateManifest, checkActive: () -> Unit) {
  if (!file.isFile || file.length() != release.sizeBytes) throw UpdateRejected("安装包不完整，请重新下载。")
  val digest = MessageDigest.getInstance("SHA-256")
  val count = file.inputStream().use { input ->
    transfer(input, release.sizeBytes, deadline(LOCAL_APK_CHECK_LIMIT_MS, checkActive)) { chunk, size, _ -> digest.update(chunk, 0, size) }
  }
  if (count != release.sizeBytes || digestHex(digest.digest()) != release.sha256) {
    throw UpdateRejected("安装包校验失败，请重新下载。")
  }
}

private fun httpsConnection(uri: URI): HttpsURLConnection = uri.toURL().openConnection() as HttpsURLConnection

private fun <T> connection(uri: URI, create: (URI) -> HttpsURLConnection, use: (HttpsURLConnection) -> T): T {
  val connection = create(uri)
  try {
    connection.instanceFollowRedirects = false
    connection.useCaches = false
    connection.connectTimeout = 10_000
    connection.readTimeout = 15_000
    connection.setRequestProperty("Accept-Encoding", "identity")
    return use(connection)
  } finally {
    connection.disconnect()
  }
}

private fun deadline(
  durationMs: Long,
  checkActive: () -> Unit,
  nanoTime: () -> Long = System::nanoTime,
  failure: () -> Exception = { UpdateRejected(TRANSFER_TIMEOUT) },
): () -> Unit {
  val started = nanoTime()
  val duration = durationMs * 1_000_000
  return {
    checkActive()
    if (nanoTime() - started > duration) throw failure()
  }
}

private inline fun <T> interrupted(read: () -> T): T = try { read() }
catch (_: IOException) { throw ApkDownloadInterrupted(TRANSFER_INTERRUPTED) }

private fun transfer(
  input: InputStream,
  maximum: Long,
  check: () -> Unit,
  readApk: Boolean = false,
  write: (ByteArray, Int, Long) -> Unit,
): Long {
  val buffer = ByteArray(COPY_BUFFER_BYTES)
  var total = 0L
  while (true) {
    check()
    val count = if (readApk) interrupted { input.read(buffer) } else input.read(buffer)
    check()
    if (count == -1) return total
    total += count
    if (total > maximum) throw UpdateRejected("更新文件超出大小限制。")
    write(buffer, count, total)
  }
}
