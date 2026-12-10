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
internal const val BETA_RELEASE_URL_METADATA = "expo.modules.musterandroidupdater.BETA_RELEASE_URL"
private const val GITHUB_REPOSITORY_METADATA = "expo.modules.musterandroidupdater.GITHUB_REPOSITORY"
private val DEBUG_SUBJECT = Regex("(^|,)CN=Android Debug(,|$)", RegexOption.IGNORE_CASE)

internal data class InstalledUpdateApp(
  val packageName: String,
  val versionCode: Long,
  val versionName: String,
  val certificate: X509Certificate?,
  val manifestUrl: URI?,
  val betaManifestUrl: URI? = null,
  val channel: UpdateChannel = UpdateChannel.STABLE,
  val github: GitHubUpdateRepository? = null,
) {
  val enabled: Boolean get() = certificate != null && (manifestUrl != null || github != null)
  val canSwitchChannel: Boolean get() = enabled && (betaManifestUrl != null || github != null)
  val signer: String get() = sha256(checkNotNull(certificate).encoded)

  fun apkUrl(release: UpdateManifest): URI =
    github?.apkUrl(release) ?: verifiedApkUrl(checkNotNull(manifestUrl), release.apkPath)

  fun feeds(): List<ManifestFeed> = buildList {
    if (manifestUrl != null) add(ManifestFeed(UpdateChannel.STABLE, manifestUrl))
    if (channel == UpdateChannel.BETA && betaManifestUrl != null) add(ManifestFeed(UpdateChannel.BETA, betaManifestUrl))
  }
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
  val beta = app.metaData?.getString(BETA_RELEASE_URL_METADATA)?.let { raw -> url?.let { configuredBetaManifest(it, raw) } }
  val github = app.metaData?.getString(GITHUB_REPOSITORY_METADATA)?.let(::GitHubUpdateRepository)
  if (url != null && github != null) throw UpdateRejected("同一安装包只能使用一种更新源。")
  val signer = if ((url != null || github != null) && app.flags and ApplicationInfo.FLAG_DEBUGGABLE == 0) certificate(info) else null
  val trusted = signer?.takeIf { validPermanentKey(it.publicKey) && !DEBUG_SUBJECT.containsMatchIn(it.subjectX500Principal.name) }
  return InstalledUpdateApp(name, version(info), info.versionName.orEmpty(), trusted, url, beta, github = github)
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

  fun selected(installed: InstalledUpdateApp): InstalledUpdateApp {
    if (!installed.canSwitchChannel) return installed
    val saved = UpdateChannel.fromId(preferences.getString("channel", null))
    return installed.copy(channel = saved ?: defaultUpdateChannel(installed.versionName, betaConfigured = true))
  }

  fun selectChannel(channel: UpdateChannel) {
    if (!preferences.edit().putString("channel", channel.id).remove("offer").remove("offerFeed").commit()) {
      throw UpdateRejected("无法保存更新渠道，请重试。")
    }
    discardDownloaded()
    partial.discard()
  }

  fun parse(envelope: String, installed: InstalledUpdateApp): SignedUpdate {
    val certificate = installed.certificate ?: throw UpdateRejected("此安装渠道不提供应用内更新。")
    val release = parseVerifiedManifest(envelope, certificate.publicKey, installed.signer, installed.packageName)
    installed.apkUrl(release)
    return SignedUpdate(release, envelope)
  }

  fun remember(offers: List<FeedOffer>, apkUrl: (UpdateManifest) -> URI): SignedUpdate {
    val selected = newestChannelOffer(offers)
    offers.forEach { (feed, signed) -> enforceKnownRelease(signed.release, feed) }
    val signed = selected.signed
    val identity = ApkDownloadIdentity(signed.release, apkUrl(signed.release))
    val editor = preferences.edit()
    var changed = false
    for ((feed, candidate) in offers) {
      if (candidate.release.versionCode != highest(feed)) {
        editor.putInt(feed.preference("highest"), candidate.release.versionCode)
          .putString(feed.preference("digest"), candidate.release.sha256)
        changed = true
      }
    }
    if (preferences.getString("offer", null) != signed.envelope || offerFeed() != selected.channel) {
      editor.putString("offer", signed.envelope).putString("offerFeed", selected.channel.id)
      changed = true
    }
    if (changed && !editor.commit()) throw UpdateRejected("无法保存更新状态，请重试。")
    partial.discardIfDifferent(identity)
    return signed
  }

  fun offered(installed: InstalledUpdateApp): SignedUpdate? {
    if (!installed.enabled) return null
    val envelope = preferences.getString("offer", null) ?: return null
    val feed = offerFeed()
    if (feed == UpdateChannel.BETA && installed.channel != UpdateChannel.BETA) return null
    return try {
      val signed = parse(envelope, installed)
      requireReleaseInFeed(signed.release, feed, installed.canSwitchChannel)
      enforceKnownRelease(signed.release, feed)
      signed.takeIf { it.release.versionCode > installed.versionCode }
    } catch (_: UpdateRejected) { null }
  }

  fun ready(installed: InstalledUpdateApp, offered: SignedUpdate?): SignedUpdate? {
    if (!installed.enabled || !record.isFile || record.length() !in 1L..MAX_MANIFEST_BYTES.toLong()) return null
    return try {
      val signed = parse(record.readText(Charsets.US_ASCII), installed)
      if (signed.release.versionCode <= installed.versionCode) {
        record.delete()
        apk.delete()
        null
      } else {
        // A channel switch clears the committed offer before removing cache files. Even if
        // cleanup is interrupted, a dual-channel build cannot expose the previous download.
        if (installed.canSwitchChannel && signed.release != offered?.release) return null
        enforceKnownRelease(signed.release, offerFeed())
        signed.takeIf { apk.isFile && apk.length() == it.release.sizeBytes }
      }
    } catch (_: Exception) { null }
  }

  fun discardStalePartial(installed: InstalledUpdateApp, offered: SignedUpdate?) {
    partial.discardIfDifferent(offered?.let { ApkDownloadIdentity(it.release, installed.apkUrl(it.release)) })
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

  private fun UpdateChannel.preference(key: String): String = if (this == UpdateChannel.STABLE) key else "$key.beta"
  private fun highest(channel: UpdateChannel): Int = preferences.getInt(channel.preference("highest"), 0)
  private fun digest(channel: UpdateChannel): String? = preferences.getString(channel.preference("digest"), null)
  private fun offerFeed(): UpdateChannel = UpdateChannel.fromId(preferences.getString("offerFeed", null)) ?: UpdateChannel.STABLE

  private fun enforceKnownRelease(release: UpdateManifest, feed: UpdateChannel) {
    enforceMonotonicRelease(release, highest(feed), digest(feed))
    val peer = if (feed == UpdateChannel.STABLE) UpdateChannel.BETA else UpdateChannel.STABLE
    if (highest(peer) == release.versionCode && digest(peer) != release.sha256) {
      throw UpdateRejected("不同更新渠道的同一版本指向不同安装包。")
    }
  }

  fun orphanSession(): Int = preferences.getInt("installSession", -1)
  fun rememberSession(id: Int): Boolean = preferences.edit().putInt("installSession", id).commit()
  fun forgetSession() { preferences.edit().remove("installSession").apply() }
}
