package expo.modules.musterandroidupdater

import android.content.SharedPreferences
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test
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
    val preferences = interfaceMock(SharedPreferences::class.java) { _, method, args ->
      when (method) {
        "getInt", "getString" -> written[args[0] as String] ?: args[1]
        "edit" -> {
          val pending = mutableMapOf<String, Any?>()
          interfaceMock(SharedPreferences.Editor::class.java) { editor, action, arguments ->
            when (action) {
              "putInt", "putString" -> editor.also { pending[arguments[0] as String] = arguments[1] }
              "commit" -> true.also { commits++; written.putAll(pending) }
              else -> error("Unexpected editor method: $action")
            }
          }
        }
        else -> error("Unexpected preferences method: $method")
      }
    }
    try {
      fun parse(envelope: String) = parseVerifiedManifest(envelope, trusted.public, fingerprint, packageName)
      val envelope = sign()
      val cache = UpdateCache(preferences, directory)
      val endpoint = releaseOrigin("https://updates.example.test/android/latest.jws")
      val release = parse(envelope)
      val identity = ApkDownloadIdentity(release, verifiedApkUrl(endpoint, release.apkPath))
      cache.remember(SignedUpdate(release, envelope), endpoint)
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
      replacement.remember(SignedUpdate(parse(restored), restored), endpoint)
      assertEquals(ApkResume(3L, "\"original\""), replacement.partial.begin(identity))
      val rollback = sign(payload().put("versionCode", 7))
      assertThrows(UpdateRejected::class.java) { replacement.remember(SignedUpdate(parse(rollback), rollback), endpoint) }
      assertEquals(ApkResume(3L, "\"original\""), replacement.partial.begin(identity))
      assertEquals(envelope, written["offer"])
      assertEquals(1, commits)
      val newer = sign(payload().put("versionCode", 9))
      replacement.remember(SignedUpdate(parse(newer), newer), endpoint)
      assertFalse(replacement.partial.file.exists())
      assertEquals(2, commits)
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
}
