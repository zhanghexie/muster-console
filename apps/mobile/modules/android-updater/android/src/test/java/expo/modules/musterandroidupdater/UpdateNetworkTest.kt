package expo.modules.musterandroidupdater

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.URI
import java.nio.file.Files
import java.security.cert.Certificate
import java.util.Base64
import java.util.concurrent.CancellationException
import javax.net.ssl.HttpsURLConnection

class UpdateNetworkTest {
  private val url = URI("https://updates.example.test/android/muster-8.apk")
  private val apk = ByteArray(2048) { (it * 31).toByte() }
  private val release = UpdateManifest(8, "0.1.8", apk.size.toLong(), sha256(apk), url.path)
  private val identity = ApkDownloadIdentity(release, url)
  private val originalTag = "\"build-eight\""
  private val nextTag = "\"replacement\""

  @Test fun interruptedFullResponseResumesAcrossAReopenedStoreAndChecksTheSignedWholeFile() = fixture { directory, store ->
    val interrupted = full(apk.copyOf(731))
    assertThrows(UpdateRejected::class.java) { downloadApk(url, store, release, {}, { interrupted }) {} }
    assertArrayEquals(apk.copyOf(731), store.file.readBytes())
    assertNull(interrupted.getRequestProperty("Range"))
    val reopened = PartialApkStore(directory)
    val response = suffix(731)
    val progress = mutableListOf<Long>()
    downloadApk(url, reopened, release, {}, { response }) { progress.add(it.receivedBytes) }

    assertEquals("bytes=731-", response.getRequestProperty("Range"))
    assertEquals(originalTag, response.getRequestProperty("If-Range"))
    assertEquals("identity", response.getRequestProperty("Accept-Encoding"))
    assertFalse(response.instanceFollowRedirects)
    assertEquals(731L, progress.first())
    assertEquals(apk.size.toLong(), progress.last())
    assertArrayEquals(apk, reopened.file.readBytes())
    verifyApkHash(reopened.file, release) {}
  }

  @Test fun strictlyRejectsUnusableRangeResponsesBeforeOneCleanFullFallback() = fixture { _, store ->
    val offset = 350
    val responses = listOf(
      suffix(offset, headers = mapOf("Content-Range" to listOf("bytes 349-2047/2048"))),
      suffix(offset, headers = mapOf("Content-Range" to listOf("bytes 350-2046/2048"))),
      suffix(offset, headers = mapOf("Content-Range" to listOf("bytes 350-2047/2050"))),
      suffix(offset, headers = mapOf("Content-Length" to listOf("123"))),
      suffix(offset, headers = mapOf("ETag" to listOf(originalTag, originalTag))),
      suffix(offset, headers = mapOf("ETag" to listOf(nextTag))),
      suffix(offset, headers = mapOf("Content-Type" to listOf("multipart/byteranges; boundary=mixed"))),
      suffix(offset, headers = mapOf("Content-Encoding" to listOf("gzip"))),
      DownloadResponse(416, emptyMap(), ByteArray(0)),
    )
    for (range in responses) {
      seed(store, offset, originalTag, ByteArray(offset) { 0 })
      val clean = full(apk, nextTag)
      var calls = 0
      downloadApk(url, store, release, {}, { if (calls++ == 0) range else clean }) {}
      assertEquals(2, calls)
      assertEquals(0, range.bodyReads)
      assertNull(clean.getRequestProperty("Range"))
      assertNull(clean.getRequestProperty("If-Range"))
      assertArrayEquals(apk, store.file.readBytes())
    }
  }

  @Test fun aFullResponseReplacesThePrefixAndItsValidatorEvenWhenItAlsoInterrupts() = fixture { _, store ->
    seed(store, 120, originalTag, ByteArray(120) { 17 })
    val replacement = full(apk.copyOf(654), nextTag)
    assertThrows(UpdateRejected::class.java) { downloadApk(url, store, release, {}, { replacement }) {} }
    assertEquals("bytes=120-", replacement.getRequestProperty("Range"))
    assertEquals(ApkResume(654L, nextTag), store.begin(identity))
    assertArrayEquals(apk.copyOf(654), store.file.readBytes())
    val response = suffix(654, headers = mapOf("ETag" to listOf(nextTag)))
    downloadApk(url, store, release, {}, { response }) {}
    assertEquals(nextTag, response.getRequestProperty("If-Range"))
    assertArrayEquals(apk, store.file.readBytes())
  }

  @Test fun aCompletePartialAfterProcessDeathNeverRequestsAnEmptyRangeAndIsAlwaysRehashed() = fixture { directory, store ->
    seed(store, apk.size, originalTag)
    val restarted = PartialApkStore(directory)
    downloadApk(url, restarted, release, {}, { error("Already has all bytes") }) {}
    assertArrayEquals(apk, restarted.file.readBytes())
    restarted.file.writeBytes(apk.copyOf().apply { this[200] = 77 })
    assertThrows(UpdateRejected::class.java) {
      downloadApk(url, restarted, release, {}, { error("A complete partial must be verified locally") }) {}
    }
    assertFalse(restarted.file.exists())
    assertNull(restarted.begin(identity))
  }

  @Test fun aBadAppendedHashAndStorageRemovalBothDiscardTheOldResumeState() = fixture { _, store ->
    seed(store, 873, originalTag, ByteArray(873) { 89 })
    assertThrows(UpdateRejected::class.java) { downloadApk(url, store, release, {}, { suffix(873) }) {} }
    assertNull(store.begin(identity))
    seed(store, 873, originalTag)
    assertThrows(UpdateRejected::class.java) {
      downloadApk(url, store, release, {}, { suffix(873) }) { if (it.receivedBytes == 873L) store.file.delete() }
    }
    assertNull(store.begin(identity))
  }

  @Test fun onlyStrongTagsRetainInterruptedBytesAndAnOfferMustMatchAllFourIdentityFields() = fixture { _, store ->
    for (tag in listOf(null, "W/$originalTag", "word", "\"bad space\"", "\"a\",\"b\"", "\"" + "a".repeat(255) + "\"")) {
      assertThrows(UpdateRejected::class.java) { downloadApk(url, store, release, {}, { full(apk.copyOf(899), tag) }) {} }
      assertFalse(store.file.exists())
    }
    assertEquals("\"a,#-13\"", strongApkEtag("\"a,#-13\""))
    for (changed in listOf(identity.copy(versionCode = 9), identity.copy(sizeBytes = 2100), identity.copy(sha256 = "0".repeat(64)),
      identity.copy(url = "https://updates.example.test/android/replaced.apk"))) {
      seed(store, 899, originalTag)
      assertNull(store.begin(changed))
      assertFalse(store.file.exists())
    }
  }

  @Test fun interruptedConnectionsAndCancellationKeepValidatedBytesButDoNotConsumeBadRangeBodies() = fixture { _, store ->
    seed(store, 385, originalTag)
    assertThrows(UpdateRejected::class.java) { downloadApk(url, store, release, {}, { throw IOException("mock outage") }) {} }
    assertEquals(ApkResume(385L, originalTag), store.begin(identity))
    assertThrows(CancellationException::class.java) {
      downloadApk(url, store, release, { throw CancellationException() }, { suffix(385) }) {}
    }
    assertEquals(ApkResume(385L, originalTag), store.begin(identity))

    val wrong = suffix(385, headers = mapOf("ETag" to listOf(nextTag)))
    var sinceStart = 0L
    var calls = 0
    assertThrows(UpdateRejected::class.java) {
      downloadApk(url, store, release, {}, {
        when (calls++) {
          0 -> wrong.also { sinceStart = 310_000_000_000L }
          else -> full(apk).also { sinceStart = 601_000_000_000L }
        }
      }, { sinceStart }) {}
    }
    assertEquals(2, calls)
    assertEquals(0, wrong.bodyReads)
    assertNull(store.begin(identity))
  }

  @Test fun temporaryServerErrorsRetainThePartialAndRetryFromTheSameOffset() = fixture { directory, store ->
    val offset = 731
    seed(store, offset, originalTag)
    for (code in listOf(503, 429, 408, 500, 502, 504)) {
      val response = DownloadResponse(code, mapOf("Retry-After" to listOf("1")), "unavailable".toByteArray())
      var requests = 0
      assertThrows(UpdateRejected::class.java) {
        downloadApk(url, PartialApkStore(directory), release, {}, { requests++; response }) {}
      }
      assertEquals(1, requests)
      assertEquals("bytes=$offset-", response.getRequestProperty("Range"))
      assertEquals(originalTag, response.getRequestProperty("If-Range"))
      assertEquals(0, response.bodyReads)
      assertEquals("HTTP $code", ApkResume(offset.toLong(), originalTag), store.begin(identity))
      assertArrayEquals(apk.copyOf(offset), store.file.readBytes())
    }
    val response = suffix(offset)
    downloadApk(url, PartialApkStore(directory), release, {}, { response }) {}
    assertEquals("bytes=$offset-", response.getRequestProperty("Range"))
    assertEquals(originalTag, response.getRequestProperty("If-Range"))
    assertArrayEquals(apk, store.file.readBytes())
    verifyApkHash(store.file, release) {}
  }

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

  @Test fun githubRedirectPreservesResumeHeadersAndVerifiesTheCompleteApk() = fixture { _, store ->
    val github = URI("https://github.com/owner/repo/releases/download/v0.1.8/Muster-Android-0.1.8.apk")
    val cdn = URI("https://release-assets.githubusercontent.com/releases/signed?token=fixture")
    val redirected = DownloadResponse(302, mapOf("Location" to listOf(cdn.toString())), ByteArray(0))
    val content = suffix(731)
    val githubIdentity = ApkDownloadIdentity(release, github)
    store.beginFull(githubIdentity, originalTag)
    store.file.writeBytes(apk.copyOf(731))
    val routes = mutableListOf<URI>()
    downloadApk(github, store, release, {}, connect = { uri ->
      routes.add(uri)
      if (uri == github) redirected else content
    }, githubAsset = true) {}
    assertEquals(listOf(github, cdn), routes)
    assertEquals(0, redirected.bodyReads)
    for (request in listOf(redirected, content)) {
      assertEquals("bytes=731-", request.getRequestProperty("Range"))
      assertEquals(originalTag, request.getRequestProperty("If-Range"))
      assertFalse(request.instanceFollowRedirects)
    }
    assertArrayEquals(apk, store.file.readBytes())
  }

  @Test fun rejectsOffHostDowngradeAndLegacyRedirectsBeforeMakingASecondRequest() = fixture { _, store ->
    val github = URI("https://github.com/owner/repo/releases/download/v0.1.8/Muster-Android-0.1.8.apk")
    for (location in listOf("https://release-assets.githubusercontent.com.attacker.test/apk",
      "http://release-assets.githubusercontent.com/apk", "https://release-assets.githubusercontent.com:444/apk",
      "https://name@release-assets.githubusercontent.com/apk", "/relative", "https://github.com/other/apk")) {
      var requests = 0
      val redirect = DownloadResponse(302, mapOf("Location" to listOf(location)), ByteArray(0))
      assertThrows(UpdateRejected::class.java) {
        downloadApk(github, store, release, {}, connect = { requests++; redirect }, githubAsset = true) {}
      }
      assertEquals(1, requests)
      assertEquals(0, redirect.bodyReads)
    }
    val legacyRedirect = DownloadResponse(302,
      mapOf("Location" to listOf("https://release-assets.githubusercontent.com/apk")), ByteArray(0))
    var requests = 0
    assertThrows(UpdateRejected::class.java) { downloadApk(url, store, release, {}, { requests++; legacyRedirect }) {} }
    assertEquals(1, requests)
  }

  // Same vector as android-release.test.mjs. Block two moved to an offset
  // that is page-aligned, but not block-aligned, in the installed APK.
  private val block = 524288
  private val candidate by lazy { ByteArray(2 * block + 131) { (it % 251 + it / 16384).toByte() } }
  private val mapped by lazy {
    val hashes = Base64.getUrlDecoder().decode("k9sjRs46bM8e7MdKYrE149QdHZo27DmvZ9uogbpXQBg")
    release.copy(sizeBytes = candidate.size.toLong(), sha256 = sha256(candidate),
      blockMap = parseApkBlockMap(candidate.size.toLong(), block.toLong(), hashes))
  }

  private fun shiftedSource(directory: File) = File(directory, "installed.apk").apply {
    writeBytes(ByteArray(16384) + candidate.copyOfRange(block, 2 * block))
  }

  private fun range(start: Int, end: Int, tag: String = originalTag,
    body: ByteArray = candidate.copyOfRange(start, end)) = DownloadResponse(206,
    mapOf("ETag" to listOf(tag), "Content-Length" to listOf((end - start).toString()),
      "Content-Range" to listOf("bytes $start-${end - 1}/${candidate.size}")), body)

  @Test fun reconstructsFromShiftedBlocksAndReportsOnlyNetworkBytesAcrossGithubRedirects() = fixture { dir, store ->
    val github = URI("https://github.com/owner/repo/releases/download/v0.1.8/Muster-Android-0.1.8.apk")
    val first = range(0, block)
    val tail = range(2 * block, candidate.size)
    val redirect = DownloadResponse(302, mapOf("Location" to listOf("https://release-assets.githubusercontent.com/file")), ByteArray(0))
    val responses = listOf(redirect, first, redirect, tail).iterator()
    val progress = mutableListOf<UpdateDownloadProgress>()
    downloadApk(github, store, mapped, {}, { responses.next() }, githubAsset = true,
      installedApk = shiftedSource(dir), report = progress::add)
    assertFalse(responses.hasNext())
    assertEquals("bytes=0-524287", first.getRequestProperty("Range"))
    assertNull(first.getRequestProperty("If-Range"))
    assertEquals("bytes=1048576-1048706", tail.getRequestProperty("Range"))
    assertEquals(originalTag, tail.getRequestProperty("If-Range"))
    assertEquals(tail.getRequestProperty("Range"), redirect.getRequestProperty("Range"))
    val size = block + 131L
    assertEquals(UpdateDownloadProgress(8, size, size), progress.last())
    assertEquals(listOf(size), progress.map { it.sizeBytes }.distinct())
    assertEquals(progress.map { it.receivedBytes }.sorted(), progress.map { it.receivedBytes })
    assertArrayEquals(candidate, store.file.readBytes())
  }

  @Test fun resumesAnInterruptedDeltaThenReusesLocalBlocksAfterRestart() = fixture { dir, store ->
    val installed = shiftedSource(dir)
    val identity = ApkDownloadIdentity(mapped, url)
    val short = range(0, block, body = candidate.copyOf(731))
    assertThrows(UpdateRejected::class.java) {
      downloadApk(url, store, mapped, {}, { short }, installedApk = installed) {}
    }
    assertEquals(ApkResume(731, originalTag), store.begin(identity))
    val rest = range(731, block)
    val unavailable = DownloadResponse(503, emptyMap(), ByteArray(0))
    val attempts = listOf(rest, unavailable).iterator()
    assertThrows(UpdateRejected::class.java) {
      downloadApk(url, PartialApkStore(dir), mapped, {}, { attempts.next() }, installedApk = installed) {}
    }
    assertEquals("bytes=731-524287", rest.getRequestProperty("Range"))
    assertEquals(originalTag, rest.getRequestProperty("If-Range"))
    assertEquals(0, unavailable.bodyReads)
    assertEquals(ApkResume(2L * block, originalTag), store.begin(identity))
    val tail = range(2 * block, candidate.size)
    downloadApk(url, PartialApkStore(dir), mapped, {}, { tail }, installedApk = installed) {}
    assertEquals("bytes=1048576-", tail.getRequestProperty("Range"))
    assertArrayEquals(candidate, store.file.readBytes())
  }

  @Test fun localPrefixSurvivesTheFirstValidatorButAnUntaggedNetworkPrefixCannotBeResumed() = fixture { dir, store ->
    val installed = File(dir, "prefix.apk").apply { writeBytes(candidate.copyOf(block)) }
    val interrupted = range(block, candidate.size, body = candidate.copyOfRange(block, block + 731))
    assertThrows(UpdateRejected::class.java) {
      downloadApk(url, store, mapped, {}, { interrupted }, installedApk = installed) {}
    }
    assertEquals("bytes=524288-1048706", interrupted.getRequestProperty("Range"))
    assertEquals(ApkResume(block + 731L, originalTag), store.begin(ApkDownloadIdentity(mapped, url)))
    assertArrayEquals(candidate.copyOf(block + 731), store.file.readBytes())
    store.discard()

    val untagged = range(0, block, "W/$originalTag")
    val short = range(2 * block, candidate.size, body = ByteArray(23))
    val attempts = listOf(untagged, short).iterator()
    assertThrows(UpdateRejected::class.java) {
      downloadApk(url, store, mapped, {}, { attempts.next() }, installedApk = shiftedSource(dir)) {}
    }
    assertNull(short.getRequestProperty("If-Range"))
    assertFalse(store.file.exists())
  }

  @Test fun deltaHandlesIgnoredRangesChangedValidatorsAndCorruptBytesWithOneFullDownload() = fixture { dir, store ->
    val installed = shiftedSource(dir)
    val tail = range(2 * block, candidate.size, nextTag)
    val bad = range(0, block, body = ByteArray(block))
    for (attempt in listOf(emptyList(), listOf(range(0, block), tail),
      listOf(bad, range(2 * block, candidate.size)), listOf(range(1, block)))) {
      store.discard()
      val full = DownloadResponse(200, emptyMap(), candidate)
      val responses = (attempt + full).iterator()
      val progress = mutableListOf<UpdateDownloadProgress>()
      downloadApk(url, store, mapped, {}, { responses.next() }, installedApk = installed, report = progress::add)
      assertFalse(responses.hasNext())
      assertEquals(1, full.bodyReads)
      if (attempt.isEmpty()) assertEquals("bytes=0-524287", full.getRequestProperty("Range"))
      else assertNull(full.getRequestProperty("Range"))
      assertEquals(mapped.sizeBytes, progress.last().sizeBytes)
      assertArrayEquals(candidate, store.file.readBytes())
    }
    assertEquals(0, tail.bodyReads)
    assertEquals(1, bad.bodyReads)
    val broken = listOf(range(0, block, body = ByteArray(block)), range(2 * block, candidate.size),
      DownloadResponse(200, emptyMap(), ByteArray(candidate.size))).iterator()
    assertThrows(UpdateRejected::class.java) {
      downloadApk(url, store, mapped, {}, { broken.next() }, installedApk = installed) {}
    }
    assertFalse(store.file.exists())
  }

  @Test fun missingBaseNoMatchAndCancellationDoNotTriggerExtraRequests() = fixture { dir, store ->
    val installed = File(dir, "base.apk")
    for (data in listOf(null, ByteArray(block))) {
      if (data != null) installed.writeBytes(data)
      val full = DownloadResponse(200, emptyMap(), candidate)
      downloadApk(url, store, mapped, {}, { full }, installedApk = installed) {}
      assertNull(full.getRequestProperty("Range"))
      assertEquals(1, full.bodyReads)
    }
    assertThrows(CancellationException::class.java) {
      downloadApk(url, store, mapped, { throw CancellationException() }, { error("Should not fetch") },
        installedApk = shiftedSource(dir)) {}
    }
  }

  private fun seed(store: PartialApkStore, offset: Int, tag: String, bytes: ByteArray = apk.copyOf(offset)) {
    store.begin(identity)
    store.beginFull(identity, tag)
    store.file.writeBytes(bytes)
  }

  private fun full(bytes: ByteArray, tag: String? = originalTag): DownloadResponse = DownloadResponse(200,
    mapOf("Content-Length" to listOf(apk.size.toString())) + (tag?.let { mapOf("ETag" to listOf(it)) } ?: emptyMap()), bytes)

  private fun suffix(offset: Int, headers: Map<String, List<String>> = emptyMap()): DownloadResponse = DownloadResponse(206,
    mapOf("ETag" to listOf(originalTag), "Content-Length" to listOf((apk.size - offset).toString()),
      "Content-Range" to listOf("bytes $offset-${apk.lastIndex}/${apk.size}")) + headers, apk.copyOfRange(offset, apk.size))

  private fun fixture(test: (File, PartialApkStore) -> Unit) {
    val dir = Files.createTempDirectory("muster-apk-resume-").toFile()
    try { test(dir, PartialApkStore(dir)) } finally { dir.deleteRecursively() }
  }

  private class DownloadResponse(private val status: Int, private val responseHeaders: Map<String, List<String>>, private val bytes: ByteArray) :
    HttpsURLConnection(URI("https://updates.example.test/android/muster-8.apk").toURL()) {
    var bodyReads = 0
      private set

    override fun getResponseCode(): Int = status
    override fun getHeaderFields(): Map<String, List<String>> = responseHeaders
    override fun getInputStream(): InputStream = ByteArrayInputStream(bytes).also { bodyReads++ }
    override fun getCipherSuite(): String = "mock"
    override fun getLocalCertificates(): Array<Certificate>? = null
    override fun getServerCertificates(): Array<Certificate> = emptyArray()
    override fun connect() {}
    override fun disconnect() {}
    override fun usingProxy(): Boolean = false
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
