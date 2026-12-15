package expo.modules.musterandroidupdater

import android.content.SharedPreferences
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.IOException
import java.lang.reflect.Proxy
import java.nio.file.Files
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.Signature
import java.util.Base64

class UpdateManifestTest {
  companion object {
    private val trusted = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
    private val foreign = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
    private const val packageName = "com.muster.mobile"
    private val fingerprint = "ab".repeat(32)
    private val expectedHash = "12".repeat(32)
  }

  private fun payload() = JSONObject().apply {
    put("format", 1)
    put("packageName", packageName)
    put("signerSha256", fingerprint)
    put("versionCode", 8)
    put("versionName", "0.1.8")
    put("apkPath", "/android/Muster-0.1.8.apk")
    put("sizeBytes", 2048)
    put("sha256", expectedHash)
  }

  private fun sign(value: JSONObject = payload(), key: PrivateKey = trusted.private,
    header: String = """{"alg":"RS256","typ":"MUSTER-ANDROID-UPDATE"}""",
  ): String {
    fun encoded(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    val body = "${encoded(header.toByteArray())}.${encoded(value.toString().toByteArray())}"
    val signature = Signature.getInstance("SHA256withRSA").apply { initSign(key); update(body.toByteArray()) }.sign()
    return "$body.${encoded(signature)}"
  }

  @Test fun acceptsManifestSignedByInstalledCertificateKey() {
    val release = parseVerifiedManifest(sign(), trusted.public, fingerprint, packageName)
    assertEquals(UpdateManifest(8, "0.1.8", 2048, expectedHash, "/android/Muster-0.1.8.apk"), release)
    val origin = releaseOrigin("https://updates.example.test/android/latest.jws")
    assertEquals("https://updates.example.test/android/Muster-0.1.8.apk", verifiedApkUrl(origin, release.apkPath).toString())
  }

  @Test fun onlyUsesBoundedBlockMapsInAuthenticatedManifestsAndAcceptsLegacyOffers() {
    val hashes = "k9sjRs46bM8e7MdKYrE149QdHZo27DmvZ9uogbpXQBg"
    fun withMap(size: Number, value: String) = payload().put("sizeBytes", 1048707)
      .put("blockMapV1", JSONObject().put("blockBytes", size).put("hashes", value))
    fun parse(value: JSONObject) = parseVerifiedManifest(sign(value), trusted.public, fingerprint, packageName)
    val valid = withMap(524288, hashes)
    val parsed = parse(valid)
    assertEquals(2, parsed.blockMap!!.hashes.size)
    assertEquals(true, parsed.display()["hasBlockMap"])
    assertNull(parse(payload()).blockMap)
    for (invalid in listOf(withMap(0, hashes), withMap(524288.5, hashes), withMap(524287, hashes),
      withMap(524288, hashes.dropLast(2)), withMap(524288, "$hashes="), withMap(524288, "bad!"))) {
      assertEquals(parsed.copy(blockMap = null), parse(invalid))
    }
    val alteredBody = sign(withMap(524288, hashes.reversed())).split('.')[1]
    val altered = sign(valid).split('.').toMutableList().apply { this[1] = alteredBody }.joinToString(".")
    assertThrows(UpdateRejected::class.java) { parseVerifiedManifest(altered, trusted.public, fingerprint, packageName) }
  }

  @Test fun rejectsForeignAndAlteredSignatures() {
    val tampered = sign().split('.').toMutableList().also { it[1] = it[1].dropLast(1) + if (it[1].last() == 'A') 'B' else 'A' }.joinToString(".")
    for (envelope in listOf(sign(key = foreign.private), tampered, sign(header = """{"alg":"none"}"""))) {
      assertThrows(UpdateRejected::class.java) { parseVerifiedManifest(envelope, trusted.public, fingerprint, packageName) }
    }
  }

  @Test fun rejectsSignedPackagesWithWrongIdentityOrUnboundedFields() {
    for ((field, value) in listOf("packageName" to "other.app", "signerSha256" to "01".repeat(32),
      "versionCode" to 1.5, "sizeBytes" to MAX_APK_BYTES + 1, "sha256" to "invalid")) {
      assertThrows(UpdateRejected::class.java) { parseVerifiedManifest(sign(payload().put(field, value)), trusted.public, fingerprint, packageName) }
    }
  }

  @Test fun restrictsDownloadToAnImmutablePathOnTheSameHttpsOrigin() {
    val origin = releaseOrigin("https://updates.example.test/android/latest.jws")
    for (path in listOf("https://other.test/release.apk", "//other.test/release.apk", "/assets/../release.apk",
      "/%2E%2E/release.apk", "/release.apk?auth=token", "file:///release.apk", "/android/a\\b.apk")) {
      assertThrows(UpdateRejected::class.java) { verifiedApkUrl(origin, path) }
    }
    assertThrows(UpdateRejected::class.java) { releaseOrigin("http://updates.example.test/latest.jws") }
    assertThrows(UpdateRejected::class.java) { releaseOrigin("https://who@updates.example.test/latest.jws") }
  }

  @Test fun rejectsVersionRollbackAndDifferentBytesForPreviouslyAcceptedVersion() {
    val release = parseVerifiedManifest(sign(), trusted.public, fingerprint, packageName)
    enforceMonotonicRelease(release, 7, "00".repeat(32))
    enforceMonotonicRelease(release, 8, expectedHash)
    assertThrows(UpdateRejected::class.java) { enforceMonotonicRelease(release, 9, expectedHash) }
    assertThrows(UpdateRejected::class.java) { enforceMonotonicRelease(release, 8, "00".repeat(32)) }
  }

  @Test fun remembersTheSignedOfferWithItsMonotonicStateForAnotherProcess() {
    val directory = Files.createTempDirectory("muster-apk-offer-test-").toFile()
    val written = mutableMapOf<String, Any?>("highest" to 8, "digest" to expectedHash)
    var commits = 0
    val preferences = memoryPreferences(written) { commits++ }
    try {
      fun parse(envelope: String) = parseVerifiedManifest(envelope, trusted.public, fingerprint, packageName)
      val envelope = sign()
      val cache = UpdateCache(preferences, directory)
      val endpoint = releaseOrigin("https://updates.example.test/android/latest.jws")
      val release = parse(envelope)
      val identity = ApkDownloadIdentity(release, verifiedApkUrl(endpoint, release.apkPath))
      cache.remember(listOf(FeedOffer(UpdateChannel.STABLE, SignedUpdate(release, envelope)))) { verifiedApkUrl(endpoint, it.apkPath) }
      val restored = written["offer"] as String
      assertEquals(parse(envelope), parse(restored))
      assertEquals(8, written["highest"])
      assertEquals(expectedHash, written["digest"])
      cache.partial.begin(identity)
      cache.partial.file.writeBytes(byteArrayOf(1, 2, 3))

      val replacement = UpdateCache(preferences, directory)
      replacement.partial.begin(identity)
      assertFalse(replacement.partial.file.exists())
      replacement.partial.beginFull(identity, "\"original\"")
      replacement.partial.file.writeBytes(byteArrayOf(1, 2, 3))
      replacement.remember(listOf(FeedOffer(UpdateChannel.STABLE, SignedUpdate(parse(restored), restored)))) { verifiedApkUrl(endpoint, it.apkPath) }
      assertEquals(ApkResume(3L, "\"original\""), replacement.partial.begin(identity))
      val rollback = sign(payload().put("versionCode", 7))
      assertThrows(UpdateRejected::class.java) {
        replacement.remember(listOf(FeedOffer(UpdateChannel.STABLE, SignedUpdate(parse(rollback), rollback)))) { verifiedApkUrl(endpoint, it.apkPath) }
      }
      assertEquals(ApkResume(3L, "\"original\""), replacement.partial.begin(identity))
      assertEquals(envelope, written["offer"])
      assertEquals(1, commits)
      val newer = sign(payload().put("versionCode", 9))
      replacement.remember(listOf(FeedOffer(UpdateChannel.STABLE, SignedUpdate(parse(newer), newer)))) { verifiedApkUrl(endpoint, it.apkPath) }
      assertFalse(replacement.partial.file.exists())
      assertEquals(2, commits)
    } finally { directory.deleteRecursively() }
  }

  @Test fun acceptsOnlyDistinctFeedsOnTheSameOriginAndKeepsLegacyDefaults() {
    val stable = releaseOrigin("https://updates.example.test/android/latest.jws")
    val beta = "https://UPDATES.example.test:443/android/beta.jws"
    assertEquals(beta, configuredBetaManifest(stable, beta).toString())
    for (url in listOf("https://updates.example.test/android/./latest.jws", "https://updates.example.test:8443/beta.jws",
      "https://other.example.test/beta.jws", "http://updates.example.test/beta.jws")) {
      assertThrows(UpdateRejected::class.java) { configuredBetaManifest(stable, url) }
    }
    assertEquals(UpdateChannel.STABLE, defaultUpdateChannel("0.1.0-beta.2", betaConfigured = false))
    assertEquals(UpdateChannel.STABLE, defaultUpdateChannel("0.1.0", betaConfigured = true))
    assertEquals(UpdateChannel.BETA, defaultUpdateChannel("0.1.0-beta.2", betaConfigured = true))
    assertEquals(UpdateChannel.BETA, defaultUpdateChannel("0.1.0-beta", betaConfigured = true))
  }

  @Test fun separatesPrereleaseAndStableFeedsForDualChannelBuilds() {
    val stable = channelOffer(UpdateChannel.STABLE, 9, "0.1.9").signed.release
    val beta = channelOffer(UpdateChannel.BETA, 10, "0.1.10-beta.1").signed.release
    requireReleaseInFeed(stable, UpdateChannel.STABLE, dualChannel = true)
    requireReleaseInFeed(beta, UpdateChannel.BETA, dualChannel = true)
    requireReleaseInFeed(beta, UpdateChannel.STABLE, dualChannel = false)
    assertThrows(UpdateRejected::class.java) { requireReleaseInFeed(beta, UpdateChannel.STABLE, dualChannel = true) }
    assertThrows(UpdateRejected::class.java) { requireReleaseInFeed(stable, UpdateChannel.BETA, dualChannel = true) }
  }

  @Test fun betaPicksTheNewerReleaseAndRejectsAConflictingVersionCode() {
    val stable = channelOffer(UpdateChannel.STABLE, 12, "0.1.12")
    val beta = channelOffer(UpdateChannel.BETA, 11, "0.1.12-beta.1")
    assertEquals(stable, newestChannelOffer(listOf(stable, beta)))
    val nextBeta = channelOffer(UpdateChannel.BETA, 13, "0.1.13-beta.1")
    assertEquals(nextBeta, newestChannelOffer(listOf(stable, nextBeta)))
    val conflicting = channelOffer(UpdateChannel.BETA, 12, "0.1.12-beta.2", "54".repeat(32))
    assertThrows(UpdateRejected::class.java) { newestChannelOffer(listOf(stable, conflicting)) }
  }

  @Test fun onlyUnavailableFeedsCanFallBackToASignedSibling() {
    val stable = ManifestFeed(UpdateChannel.STABLE, releaseOrigin("https://updates.test/latest.jws"))
    val beta = ManifestFeed(UpdateChannel.BETA, releaseOrigin("https://updates.test/beta.jws"))
    val signed = channelOffer(UpdateChannel.STABLE, 12, "0.1.12").signed
    for (failure in listOf(ManifestNotPublished(), IOException("Network unavailable"))) {
      assertEquals(listOf(FeedOffer(UpdateChannel.STABLE, signed)), readChannelOffers(listOf(stable, beta)) {
        if (it == beta) throw failure
        signed
      })
    }
    val notPublished = assertThrows(UpdateRejected::class.java) {
      readChannelOffers(listOf(stable, beta)) { throw ManifestNotPublished() }
    }
    val network = assertThrows(UpdateRejected::class.java) {
      readChannelOffers(listOf(stable, beta)) { if (it == beta) throw IOException() else throw ManifestNotPublished() }
    }
    assertFalse(notPublished.message == network.message)
    assertThrows(UpdateRejected::class.java) {
      readChannelOffers(listOf(stable, beta)) { if (it == beta) throw UpdateRejected("无效签名") else signed }
    }
  }

  @Test fun switchingChannelsClearsTheOldCandidateAndPreservesSeparateVersionFloors() {
    val directory = Files.createTempDirectory("muster-apk-channels-test-").toFile()
    val written = mutableMapOf<String, Any?>()
    val preferences = memoryPreferences(written)
    val endpoint = releaseOrigin("https://updates.example.test/android/latest.jws")
    val stable = channelOffer(UpdateChannel.STABLE, 9, "0.1.9")
    val beta = channelOffer(UpdateChannel.BETA, 12, "0.1.12-beta.1", "34".repeat(32))
    try {
      val cache = UpdateCache(preferences, directory)
      assertEquals(beta.signed, cache.remember(listOf(stable, beta)) { verifiedApkUrl(endpoint, it.apkPath) })
      assertEquals(9, written["highest"])
      assertEquals(12, written["highest.beta"])
      assertEquals("beta", written["offerFeed"])

      val identity = ApkDownloadIdentity(beta.signed.release, verifiedApkUrl(endpoint, beta.signed.release.apkPath))
      cache.partial.begin(identity)
      cache.partial.file.writeBytes(ByteArray(2048))
      cache.saveDownloaded(beta.signed)
      cache.partial.beginFull(identity, "\"candidate\"")
      cache.partial.file.writeBytes(ByteArray(321))

      cache.selectChannel(UpdateChannel.STABLE)
      assertEquals("stable", written["channel"])
      assertNull(written["offer"])
      assertNull(written["offerFeed"])
      assertFalse(cache.file().exists())
      assertFalse(cache.partial.file.exists())

      val restored = UpdateCache(preferences, directory)
      val stableBelowBeta = channelOffer(UpdateChannel.STABLE, 11, "0.1.11")
      assertEquals(stableBelowBeta.signed, restored.remember(listOf(stableBelowBeta)) { verifiedApkUrl(endpoint, it.apkPath) })
      assertThrows(UpdateRejected::class.java) { restored.remember(listOf(stable)) { verifiedApkUrl(endpoint, it.apkPath) } }
      assertThrows(UpdateRejected::class.java) {
        restored.remember(listOf(channelOffer(UpdateChannel.STABLE, 12, "0.1.12"))) { verifiedApkUrl(endpoint, it.apkPath) }
      }
      assertEquals(12, written["highest.beta"])
    } finally { directory.deleteRecursively() }
  }

  @Test fun archiveMustMatchInstalledAppAndTheSignedRelease() {
    val release = parseVerifiedManifest(sign(), trusted.public, fingerprint, packageName)
    verifyApkDescription(release, packageName, packageName, 7, 8, "0.1.8", fingerprint, fingerprint)
    assertThrows(UpdateRejected::class.java) {
      verifyApkDescription(release, packageName, packageName, 8, 8, "0.1.8", fingerprint, fingerprint)
    }
    assertThrows(UpdateRejected::class.java) {
      verifyApkDescription(release, packageName, packageName, 7, 8, "0.1.8", fingerprint, "ef".repeat(32))
    }
    assertThrows(UpdateRejected::class.java) {
      verifyApkDescription(release, packageName, "other.app", 7, 8, "0.1.8", fingerprint, fingerprint)
    }
  }

  @Test fun rejectsModifiedApkBytesEvenWhenLengthDidNotChange() {
    val bytes = ByteArray(2048) { it.toByte() }
    val release = parseVerifiedManifest(sign(payload().put("sha256", sha256(bytes))), trusted.public, fingerprint, packageName)
    val file = Files.createTempFile("muster-apk-update-test-", ".apk").toFile()
    try {
      file.writeBytes(bytes)
      verifyApkHash(file, release) {}
      bytes[0] = 3
      file.writeBytes(bytes)
      assertThrows(UpdateRejected::class.java) { verifyApkHash(file, release) {} }
    } finally { file.delete() }
  }

  private fun <T : Any> interfaceMock(type: Class<T>, handle: (Any, String, Array<out Any?>) -> Any?): T =
    requireNotNull(type.cast(Proxy.newProxyInstance(type.classLoader, arrayOf(type)) { self, method, args ->
      handle(self, method.name, args ?: emptyArray())
    }))

  private fun channelOffer(feed: UpdateChannel, code: Int, name: String, hash: String = expectedHash): FeedOffer {
    val envelope = sign(payload().put("versionCode", code).put("versionName", name).put("sha256", hash))
    val release = parseVerifiedManifest(envelope, trusted.public, fingerprint, packageName)
    return FeedOffer(feed, SignedUpdate(release, envelope))
  }

  private fun memoryPreferences(written: MutableMap<String, Any?>, committed: () -> Unit = {}): SharedPreferences =
    interfaceMock(SharedPreferences::class.java) { _, method, args ->
      when (method) {
        "getInt", "getString" -> written[args[0] as String] ?: args[1]
        "edit" -> {
          val pending = mutableMapOf<String, Any?>()
          interfaceMock(SharedPreferences.Editor::class.java) { editor, action, arguments ->
            when (action) {
              "putInt", "putString" -> editor.also { pending[arguments[0] as String] = arguments[1] }
              "remove" -> editor.also { pending[arguments[0] as String] = null }
              "commit" -> true.also {
                pending.forEach { (key, value) -> if (value == null) written.remove(key) else written[key] = value }
                committed()
              }
              else -> error("Unexpected editor method: $action")
            }
          }
        }
        else -> error("Unexpected preferences method: $method")
      }
    }
}
