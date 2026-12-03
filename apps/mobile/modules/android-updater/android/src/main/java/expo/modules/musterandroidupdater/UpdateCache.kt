package expo.modules.musterandroidupdater

import android.content.Context
import android.content.SharedPreferences
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import java.io.File
import java.io.FileOutputStream
import java.net.URI
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate

internal const val RELEASE_URL_METADATA = "expo.modules.musterandroidupdater.RELEASE_URL"
private val DEBUG_SUBJECT = Regex("(^|,)CN=Android Debug(,|$)", RegexOption.IGNORE_CASE)

internal data class InstalledUpdateApp(
  val packageName: String,
  val versionCode: Long,
  val versionName: String,
  val certificate: X509Certificate?,
  val manifestUrl: URI?,
) {
  val enabled: Boolean get() = certificate != null && manifestUrl != null
  val signer: String get() = sha256(checkNotNull(certificate).encoded)
}

internal data class SignedUpdate(val release: UpdateManifest, val envelope: String)

@Suppress("DEPRECATION")
internal fun installedUpdateApp(context: Context): InstalledUpdateApp {
  val pm = context.packageManager
  val name = context.packageName
  val app = pm.getApplicationInfo(name, PackageManager.GET_META_DATA)
  val info = pm.getPackageInfo(name, signingFlags())
  val rawUrl = app.metaData?.getString(RELEASE_URL_METADATA)
  val url = rawUrl?.let(::releaseOrigin)
  val signer = if (url != null && app.flags and ApplicationInfo.FLAG_DEBUGGABLE == 0) certificate(info) else null
  val trusted = signer?.takeIf { validPermanentKey(it.publicKey) && !DEBUG_SUBJECT.containsMatchIn(it.subjectX500Principal.name) }
  return InstalledUpdateApp(name, version(info), info.versionName.orEmpty(), trusted, url)
}

@Suppress("DEPRECATION")
internal fun verifyArchive(context: Context, file: File, release: UpdateManifest, installed: InstalledUpdateApp) {
  val pm = context.packageManager
  val info = pm.getPackageArchiveInfo(file.absolutePath, signingFlags())
    ?: throw UpdateRejected("Android 无法读取安装包或验证签名。")
  val signer = certificate(info) ?: throw UpdateRejected("安装包的签名无法验证。")
  verifyApkDescription(release, installed.packageName, info.packageName, installed.versionCode, version(info),
    info.versionName, installed.signer, sha256(signer.encoded))
}

@Suppress("DEPRECATION")
private fun signingFlags(): Int = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES

@Suppress("DEPRECATION")
private fun certificate(info: PackageInfo): X509Certificate? {
  val signers = if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners else info.signatures
  val encoded = signers?.singleOrNull()?.toByteArray() ?: return null
  return try { CertificateFactory.getInstance("X.509").generateCertificate(encoded.inputStream()) as? X509Certificate }
  catch (_: Exception) { null }
}

@Suppress("DEPRECATION")
private fun version(info: PackageInfo): Long = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()

internal class UpdateCache(private val preferences: SharedPreferences, cacheDir: File) {
  constructor(context: Context) : this(
    context.getSharedPreferences("muster.android.update", Context.MODE_PRIVATE), context.cacheDir,
  )

  private val directory = File(cacheDir, "muster-apk-update")
  private val record = File(directory, "verified.jws")
  private val nextRecord = File(directory, "verified.tmp")
  private val apk = File(directory, "verified.apk")
  val partial = PartialApkStore(directory)

  fun parse(envelope: String, installed: InstalledUpdateApp): SignedUpdate {
    val certificate = installed.certificate ?: throw UpdateRejected("此安装渠道不提供应用内更新。")
    val release = parseVerifiedManifest(envelope, certificate.publicKey, installed.signer, installed.packageName)
    verifiedApkUrl(checkNotNull(installed.manifestUrl), release.apkPath)
    return SignedUpdate(release, envelope)
  }

  fun remember(signed: SignedUpdate, manifestUrl: URI) {
    val highest = preferences.getInt("highest", 0)
    val digest = preferences.getString("digest", null)
    enforceMonotonicRelease(signed.release, highest, digest)
    if (preferences.getString("offer", null) != signed.envelope && !preferences.edit()
        .putInt("highest", signed.release.versionCode)
        .putString("digest", signed.release.sha256)
        .putString("offer", signed.envelope)
        .commit()) {
      throw UpdateRejected("无法保存更新状态，请重试。")
    }
    partial.discardIfDifferent(ApkDownloadIdentity(signed.release, verifiedApkUrl(manifestUrl, signed.release.apkPath)))
  }

  fun offered(installed: InstalledUpdateApp): SignedUpdate? {
    if (!installed.enabled) return null
    val envelope = preferences.getString("offer", null) ?: return null
    return try {
      val signed = parse(envelope, installed)
      enforceMonotonicRelease(signed.release, preferences.getInt("highest", 0), preferences.getString("digest", null))
      signed.takeIf { it.release.versionCode > installed.versionCode }
    } catch (_: UpdateRejected) { null }
  }

  fun ready(installed: InstalledUpdateApp): SignedUpdate? {
    if (!installed.enabled || !record.isFile || record.length() !in 1L..MAX_MANIFEST_BYTES.toLong()) return null
    return try {
      val signed = parse(record.readText(Charsets.US_ASCII), installed)
      if (signed.release.versionCode <= installed.versionCode) {
        record.delete()
        apk.delete()
        null
      } else {
        enforceMonotonicRelease(signed.release, preferences.getInt("highest", 0), preferences.getString("digest", null))
        signed.takeIf { apk.isFile && apk.length() == it.release.sizeBytes }
      }
    } catch (_: Exception) { null }
  }

  fun discardStalePartial(installed: InstalledUpdateApp, offered: SignedUpdate?) {
    val endpoint = installed.manifestUrl
    partial.discardIfDifferent(if (offered != null && endpoint != null) {
      ApkDownloadIdentity(offered.release, verifiedApkUrl(endpoint, offered.release.apkPath))
    } else null)
  }

  fun saveDownloaded(signed: SignedUpdate) {
    try {
      FileOutputStream(nextRecord).use {
        it.write(signed.envelope.toByteArray(Charsets.US_ASCII))
        it.fd.sync()
      }
      if (!partial.file.renameTo(apk) || !nextRecord.renameTo(record)) throw UpdateRejected("无法保存已验证的安装包。")
    } finally { nextRecord.delete() }
  }

  fun file(): File = apk

  fun discardDownloaded() {
    record.delete()
    apk.delete()
  }

  fun orphanSession(): Int = preferences.getInt("installSession", -1)
  fun rememberSession(id: Int): Boolean = preferences.edit().putInt("installSession", id).commit()
  fun forgetSession() { preferences.edit().remove("installSession").apply() }
}
