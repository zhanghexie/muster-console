package expo.modules.musterandroidupdater

import expo.modules.kotlin.exception.CodedException
import org.json.JSONObject
import java.net.URI
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.PublicKey
import java.security.Signature
import java.security.interfaces.RSAPublicKey
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

internal const val MAX_VERSION_CODE = 2_100_000_000
internal const val MAX_MANIFEST_BYTES = 16_384
internal const val MAX_APK_BYTES = 500L * 1024 * 1024
internal const val MIN_APK_BYTES = 1024L
private const val UPDATE_HEADER = """{"alg":"RS256","typ":"MUSTER-ANDROID-UPDATE"}"""
private val HEX_SHA256 = Regex("[a-f0-9]{64}")
private val BASE64URL = Regex("[A-Za-z0-9_-]+")
private val RELEASE_NAME = Regex("[0-9]+\\.[0-9]+\\.[0-9]+(?:-[A-Za-z0-9][A-Za-z0-9.-]{0,31})?")
private val APK_PATH = Regex("/[A-Za-z0-9_./-]{1,240}\\.apk")

internal class UpdateRejected(message: String) : CodedException(message)

internal data class UpdateManifest(
  val versionCode: Int,
  val versionName: String,
  val sizeBytes: Long,
  val sha256: String,
  val apkPath: String,
  val blockMap: ApkBlockMap? = null,
) {
  fun display(): Map<String, Any> = mapOf(
    "versionCode" to versionCode,
    "versionName" to versionName,
    "sizeBytes" to sizeBytes.toDouble(),
    "hasBlockMap" to (blockMap != null),
  )
}

internal fun digestHex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it.toInt() and 0xff) }
internal fun sha256(bytes: ByteArray): String = digestHex(MessageDigest.getInstance("SHA-256").digest(bytes))

internal fun validPermanentKey(key: PublicKey): Boolean = key is RSAPublicKey && key.modulus.bitLength() >= 2048

internal fun releaseOrigin(raw: String): URI {
  val uri = try { URI(raw) } catch (_: Exception) { throw UpdateRejected("更新服务地址无效。") }
  if (raw.length > 512 || uri.scheme != "https" || uri.host.isNullOrEmpty() || uri.rawUserInfo != null ||
    uri.rawQuery != null || uri.rawFragment != null || !uri.path.endsWith(".jws")) {
    throw UpdateRejected("更新服务地址无效。")
  }
  return uri
}

internal fun verifiedApkUrl(manifest: URI, path: String): URI {
  if (!APK_PATH.matches(path) || path.substring(1).split('/').any { it.isEmpty() || it == "." || it == ".." }) {
    throw UpdateRejected("安装包地址无效。")
  }
  return manifest.resolve(path)
}

@OptIn(ExperimentalEncodingApi::class)
internal fun parseVerifiedManifest(envelope: String, trust: PublicKey, signer: String, packageName: String): UpdateManifest {
  val rejected = "无法验证更新清单，请稍后重试。"
  if (envelope.length > MAX_MANIFEST_BYTES || !validPermanentKey(trust)) throw UpdateRejected(rejected)
  val parts = envelope.split('.', limit = 4)
  if (parts.size != 3 || parts.any { !BASE64URL.matches(it) }) throw UpdateRejected(rejected)

  fun decode(part: String): ByteArray {
    val bytes = try { Base64.UrlSafe.decode(part + "=".repeat((4 - part.length % 4) % 4)) } catch (_: IllegalArgumentException) { throw UpdateRejected(rejected) }
    if (Base64.UrlSafe.encode(bytes).trimEnd('=') != part) throw UpdateRejected(rejected)
    return bytes
  }

  if (!decode(parts[0]).contentEquals(UPDATE_HEADER.toByteArray(StandardCharsets.US_ASCII))) throw UpdateRejected(rejected)
  val signature = decode(parts[2])
  val validated = try {
    Signature.getInstance("SHA256withRSA").apply { initVerify(trust) }.run {
      update("${parts[0]}.${parts[1]}".toByteArray(StandardCharsets.US_ASCII))
      verify(signature)
    }
  } catch (_: Exception) { false }
  if (!validated) throw UpdateRejected(rejected)

  val payload = try {
    val text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(decode(parts[1]))).toString()
    JSONObject(text)
  } catch (_: Exception) { throw UpdateRejected(rejected) }
  val version = payload.opt("versionCode").exactInteger()
  val name = payload.opt("versionName") as? String ?: throw UpdateRejected(rejected)
  val bytes = payload.opt("sizeBytes").exactInteger()
  val digest = payload.opt("sha256") as? String ?: throw UpdateRejected(rejected)
  val path = payload.opt("apkPath") as? String ?: throw UpdateRejected(rejected)
  if (payload.opt("format").exactInteger() != 1L || payload.opt("packageName") != packageName ||
    payload.opt("signerSha256") != signer || !HEX_SHA256.matches(signer) ||
    version == null || version !in 1L..MAX_VERSION_CODE.toLong() || name.length > 64 || !RELEASE_NAME.matches(name) ||
    bytes == null || bytes !in MIN_APK_BYTES..MAX_APK_BYTES || !HEX_SHA256.matches(digest)) {
    throw UpdateRejected(rejected)
  }
  // Older clients ignore this extension. An unusable hint cannot prevent a
  // verified full download or change its URL, identity or trust requirements.
  val blockMap = payload.optJSONObject("blockMapV1")?.let { map ->
    val blockBytes = map.opt("blockBytes").exactInteger() ?: return@let null
    val hashes = map.opt("hashes") as? String ?: return@let null
    if (!BASE64URL.matches(hashes)) return@let null
    val raw = try { decode(hashes) } catch (_: UpdateRejected) { return@let null }
    parseApkBlockMap(bytes, blockBytes, raw)
  }
  return UpdateManifest(version.toInt(), name, bytes, digest, path, blockMap)
}

private fun Any?.exactInteger(): Long? = when (this) {
  is Int -> toLong()
  is Long -> this
  else -> null
}

internal fun enforceMonotonicRelease(release: UpdateManifest, highest: Int, highestDigest: String?) {
  if (release.versionCode < highest || (release.versionCode == highest && highestDigest != release.sha256)) {
    throw UpdateRejected("更新清单版本回退或同一版本的安装包已变更。")
  }
}

internal fun verifyApkDescription(
  release: UpdateManifest,
  packageName: String,
  apkPackageName: String,
  installedVersion: Long,
  apkVersion: Long,
  apkVersionName: String?,
  installedSigner: String,
  apkSigner: String,
) {
  if (apkPackageName != packageName || apkVersion != release.versionCode.toLong() ||
    apkVersion <= installedVersion || apkVersionName != release.versionName || apkSigner != installedSigner) {
    throw UpdateRejected("安装包的应用标识、版本或签名不匹配。")
  }
}
