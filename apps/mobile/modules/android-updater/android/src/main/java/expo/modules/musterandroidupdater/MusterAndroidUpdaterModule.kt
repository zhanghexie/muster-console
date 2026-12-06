package expo.modules.musterandroidupdater

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.CancellationException
import kotlin.coroutines.coroutineContext

private const val INSTALL_TOKEN = "expo.modules.musterandroidupdater.INSTALL_TOKEN"
// The PackageInstaller constant for this extra was introduced in SDK 36.1.
private const val DEVELOPER_VERIFICATION_FAILURE_REASON =
  "android.content.pm.extra.DEVELOPER_VERIFICATION_FAILURE_REASON"
private val updateStatus = UpdateStatusTracker()

internal enum class InstallPhase { PREPARING, AWAITING_CONFIRMATION, HANDED_TO_ANDROID }

internal enum class InstallRequest { START, CONTINUE, REPLACE, WAIT }

internal fun resolveInstallRequest(versionCode: Int, activeVersion: Int?, phase: InstallPhase?): InstallRequest = when {
  activeVersion == null -> InstallRequest.START
  activeVersion == versionCode -> InstallRequest.CONTINUE
  versionCode > activeVersion && phase == InstallPhase.AWAITING_CONFIRMATION -> InstallRequest.REPLACE
  else -> InstallRequest.WAIT
}

internal fun terminalInstallState(status: Int, hasExtra: (String) -> Boolean): String = when (status) {
  PackageInstaller.STATUS_SUCCESS -> "installed"
  PackageInstaller.STATUS_FAILURE_ABORTED ->
    if (hasExtra(DEVELOPER_VERIFICATION_FAILURE_REASON)) "verification-failed" else "cancelled"
  else -> "failed"
}

class UpdateInstallReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    listener?.invoke(intent)
  }

  companion object {
    @Volatile internal var listener: ((Intent) -> Unit)? = null
  }
}

class MusterAndroidUpdaterModule : Module() {
  private val work = updateStatus.work
  private val context get() = appContext.reactContext?.applicationContext ?: throw UpdateRejected("更新服务尚未启动。")
  private val cache by lazy { UpdateCache(context) }
  private val installListener: (Intent) -> Unit = ::installStatus
  @Volatile private var install: ActiveInstall? = null

  override fun definition() = ModuleDefinition {
    Name("MusterAndroidUpdater")
    Events("onDownloadProgress", "onDownloadStatus", "onInstallStatus")

    OnCreate { UpdateInstallReceiver.listener = installListener }
    OnDestroy {
      if (UpdateInstallReceiver.listener === installListener) UpdateInstallReceiver.listener = null
    }

    AsyncFunction("getStatus") Coroutine { -> status() }
    AsyncFunction("check") Coroutine { -> checkUpdate() }
    AsyncFunction("setChannel") Coroutine { channel: String -> setChannel(channel) }
    AsyncFunction("download") Coroutine { versionCode: Int -> download(versionCode) }
    AsyncFunction("install") Coroutine { versionCode: Int -> requestInstall(versionCode) }
    AsyncFunction("openPermissionSettings") Coroutine { -> openPermissionSettings() }
  }

  private suspend fun status(): Map<String, Any?> = withContext(Dispatchers.IO) {
    updateStatus.read { statusLocked(housekeeping = true) }.display()
  }

  private fun statusLocked(installed: InstalledUpdateApp = cache.selected(installedUpdateApp(context)), housekeeping: Boolean = false): UpdateStatusSnapshot {
    if (housekeeping) clearInterruptedSession()
    val offer = cache.offered(installed)
    if (housekeeping) cache.discardStalePartial(installed, offer)
    return UpdateStatusSnapshot(installed, offer, cache.ready(installed, offer), installing = install != null)
  }

  private fun loadStatus(): UpdateStatusSnapshot = updateStatus.load { statusLocked(housekeeping = true) }

  private suspend fun setChannel(raw: String): Map<String, Any?> = withContext(Dispatchers.IO) {
    val channel = UpdateChannel.fromId(raw) ?: throw UpdateRejected("更新渠道无效。")
    if (!work.tryLock()) throw UpdateRejected("正在处理应用更新，请稍后切换渠道。")
    try {
      val snapshot = loadStatus()
      val installed = snapshot.installed
      if (!installed.canSwitchChannel) throw UpdateRejected("此安装包不支持切换更新渠道。")
      if (installed.channel == channel) return@withContext snapshot.display()
      if (install != null) throw UpdateRejected("请完成或取消 Android 安装后再切换渠道。")
      cache.selectChannel(channel)
      loadStatus().display()
    } finally { work.unlock() }
  }

  private suspend fun checkUpdate(): Map<String, Any>? = withContext(Dispatchers.IO) {
    work.withLock {
      val installed = loadStatus().installed
      if (!installed.enabled) return@withLock null
      val operation = coroutineContext
      val feeds = installed.github?.let { github ->
        networkFailure { github.feeds(installed.channel) { readGitHubReleaseList(it) { operation.ensureActive() } } }
      } ?: installed.feeds()
      val offers = readChannelOffers(feeds) { feed ->
        val githubVersion = feed.githubVersionName
        val signed = cache.parse(readManifest(feed.url, githubAsset = githubVersion != null) { operation.ensureActive() }, installed)
        requireReleaseInFeed(signed.release, feed.channel, installed.canSwitchChannel)
        if (githubVersion != null && signed.release.versionName != githubVersion) {
          throw UpdateRejected("GitHub 的版本标签与已签名清单不一致。")
        }
        signed
      }
      val signed = cache.remember(offers, installed::apkUrl)
      val release = signed.release
      if (release.versionCode <= installed.versionCode) {
        cache.discardStalePartial(installed, null)
        updateStatus.load { statusLocked(installed) }
        return@withLock null
      }
      updateStatus.load { statusLocked(installed) }
      release.display()
    }
  }

  private suspend fun download(versionCode: Int): Map<String, Any> = withContext(Dispatchers.IO) {
    work.withLock {
      var initial: UpdateStatusSnapshot? = null
      val settled = try {
        val snapshot = loadStatus()
        initial = snapshot
        val installed = requireEnabled(snapshot.installed)
        val alreadyDownloaded = snapshot.downloaded
        if (alreadyDownloaded?.release?.versionCode == versionCode) return@withLock alreadyDownloaded.release.display()
        val signed = snapshot.offered?.takeIf { it.release.versionCode == versionCode }
          ?: throw UpdateRejected("请重新检查更新后再下载。")
        val progress = UpdateDownloadProgress(versionCode, 0, signed.release.sizeBytes)
        updateStatus.beginDownload(snapshot, progress)
        sendProgress(progress)
        val operation = coroutineContext
        downloadVerified(installed, signed) { operation.ensureActive() }
        snapshot.copy(downloaded = signed)
      } catch (error: Exception) {
        val message = when (error) {
          is UpdateRejected -> error.message ?: "无法下载更新，请稍后重试。"
          is CancellationException -> "下载已中断，可以重试。"
          else -> "无法下载更新，请稍后重试。"
        }
        initial?.let { snapshot ->
          val latest = runCatching { statusLocked(snapshot.installed) }.getOrDefault(snapshot)
          updateStatus.finishDownload(latest, UpdateDownloadFailure(versionCode, message))
        }
        sendDownloadStatus(versionCode, "failed", message)
        throw error
      }
      updateStatus.finishDownload(settled)
      sendDownloadStatus(versionCode, "completed")
      checkNotNull(settled.downloaded).release.display()
    }
  }

  private fun downloadVerified(installed: InstalledUpdateApp, signed: SignedUpdate, checkActive: () -> Unit) {
    val release = signed.release
    val url = installed.apkUrl(release)
    networkFailure { downloadApk(url, cache.partial, release, checkActive, githubAsset = installed.github != null) { bytes ->
      sendProgress(UpdateDownloadProgress(release.versionCode, bytes, release.sizeBytes))
    } }
    var retain = false
    try {
      checkActive()
      verifyArchive(context, cache.partial.file, release, installed)
      checkActive()
      cache.saveDownloaded(signed)
    } catch (cancelled: CancellationException) {
      retain = true
      throw cancelled
    } finally { cache.partial.finish(ApkDownloadIdentity(release, url), retain) }
  }

  private suspend fun requestInstall(versionCode: Int): String = withContext(Dispatchers.IO) {
    work.withLock {
      val snapshot = loadStatus()
      val installed = requireEnabled(snapshot.installed)
      if (withContext(Dispatchers.Main) { reusePendingInstall(versionCode) }) return@withLock "requested"
      val signed = snapshot.downloaded?.takeIf { it.release.versionCode == versionCode }
        ?: throw UpdateRejected("请先下载安装包。")
      if (Build.VERSION.SDK_INT >= 26 && !context.packageManager.canRequestPackageInstalls()) {
        return@withLock "permission-required"
      }
      withContext(Dispatchers.Main) {
        if (foregroundActivity() == null) throw UpdateRejected("请返回 Muster 后点按安装。")
      }
      val operation = coroutineContext
      val file = cache.file()
      try {
        verifyApkHash(file, signed.release) { operation.ensureActive() }
        verifyArchive(context, file, signed.release, installed)
      } catch (error: UpdateRejected) {
        cache.discardDownloaded()
        updateStatus.load { statusLocked(installed) }
        throw error
      }
      operation.ensureActive()
      withContext(Dispatchers.Main) { replaceUnconfirmedInstall(versionCode) }
      startInstall(file, signed.release, installed) { operation.ensureActive() }
      "requested"
    }
  }

  private fun reusePendingInstall(versionCode: Int): Boolean {
    val pending = install
    return when (resolveInstallRequest(versionCode, pending?.versionCode, pending?.phase)) {
      InstallRequest.CONTINUE -> {
        showConfirmation(checkNotNull(pending))
        true
      }
      InstallRequest.WAIT -> throw UpdateRejected("Android 正在处理另一个版本的安装，请完成或取消后再试。")
      InstallRequest.START, InstallRequest.REPLACE -> false
    }
  }

  private fun replaceUnconfirmedInstall(versionCode: Int) {
    val pending = install ?: return
    if (resolveInstallRequest(versionCode, pending.versionCode, pending.phase) != InstallRequest.REPLACE) {
      throw UpdateRejected("Android 正在处理另一个版本的安装，请完成或取消后再试。")
    }
    val installer = context.packageManager.packageInstaller
    try {
      installer.abandonSession(pending.id)
    } catch (failure: SecurityException) {
      if (installer.getSessionInfo(pending.id) != null) throw failure
    }
    endInstall(pending, null)
  }

  private fun startInstall(file: File, release: UpdateManifest, installed: InstalledUpdateApp, checkActive: () -> Unit) {
    val installer = context.packageManager.packageInstaller
    val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
      setAppPackageName(installed.packageName)
      setSize(release.sizeBytes)
      if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
      if (Build.VERSION.SDK_INT >= 33) setPackageSource(PackageInstaller.PACKAGE_SOURCE_DOWNLOADED_FILE)
    }
    val id = installer.createSession(params)
    try {
      val token = digestHex(ByteArray(16).also { SecureRandom().nextBytes(it) })
      val target = Intent(context, UpdateInstallReceiver::class.java).putExtra(INSTALL_TOKEN, token)
      val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
      val callback = PendingIntent.getBroadcast(context, id, target, flags)
      install = ActiveInstall(id, release.versionCode, token, callback)
      if (!cache.rememberSession(id)) throw UpdateRejected("无法保存安装状态，请重试。")
      installer.openSession(id).use { session ->
        session.openWrite("base.apk", 0, release.sizeBytes).use { output ->
          val buffer = ByteArray(65_536)
          val digest = MessageDigest.getInstance("SHA-256")
          var total = 0L
          file.inputStream().use { input ->
            while (true) {
              checkActive()
              val count = input.read(buffer)
              if (count == -1) break
              total += count
              if (total > release.sizeBytes) break
              digest.update(buffer, 0, count)
              output.write(buffer, 0, count)
            }
          }
          if (total != release.sizeBytes || digestHex(digest.digest()) != release.sha256) {
            cache.discardDownloaded()
            throw UpdateRejected("安装包校验失败，请重新下载。")
          }
          session.fsync(output)
        }
        checkActive()
        session.commit(callback.intentSender)
      }
    } catch (error: Exception) {
      install?.callback?.cancel()
      install = null
      cache.forgetSession()
      runCatching { installer.abandonSession(id) }
      throw error
    }
  }

  @Suppress("DEPRECATION")
  private fun installStatus(intent: Intent) {
    val active = install ?: return
    if (intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1) != active.id || intent.getStringExtra(INSTALL_TOKEN) != active.token) return
    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
    when (status) {
      PackageInstaller.STATUS_PENDING_USER_ACTION -> {
        active.confirmation = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
          else intent.getParcelableExtra(Intent.EXTRA_INTENT) as? Intent
        if (active.confirmation == null) endInstall(active, "failed", abandon = true)
        else showConfirmation(active)
      }
      else -> endInstall(active, terminalInstallState(status, intent::hasExtra))
    }
  }

  private fun showConfirmation(active: ActiveInstall) {
    val confirmation = active.confirmation ?: return
    val activity = foregroundActivity()
    if (activity == null) {
      sendInstallStatus(active, "confirmation-ready")
      return
    }
    try {
      activity.startActivity(confirmation)
      active.handedToAndroid = true
      active.confirmation = null
      sendInstallStatus(active, "confirmation-opened")
    } catch (_: Exception) { endInstall(active, "failed", abandon = true) }
  }

  private fun endInstall(active: ActiveInstall, state: String?, abandon: Boolean = false) {
    install = null
    active.callback.cancel()
    cache.forgetSession()
    if (abandon) runCatching { context.packageManager.packageInstaller.abandonSession(active.id) }
    if (state != null) sendInstallStatus(active, state)
  }

  private fun clearInterruptedSession() {
    if (install != null) return
    val previous = cache.orphanSession()
    if (previous >= 0) {
      runCatching { context.packageManager.packageInstaller.abandonSession(previous) }
      cache.forgetSession()
    }
  }

  private fun requireEnabled(installed: InstalledUpdateApp = installedUpdateApp(context)): InstalledUpdateApp = installed.also {
    if (!it.enabled) throw UpdateRejected("此安装渠道不提供应用内更新。")
  }

  private fun foregroundActivity(): Activity? = appContext.currentActivity?.takeIf { activity ->
    !activity.isFinishing && !activity.isDestroyed &&
      (activity as? LifecycleOwner)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) == true
  }

  private suspend fun openPermissionSettings() = withContext(Dispatchers.Main) {
    requireEnabled()
    val activity = foregroundActivity() ?: throw UpdateRejected("请返回 Muster 后打开系统设置。")
    if (Build.VERSION.SDK_INT >= 26) {
      activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")))
    }
  }

  private fun sendProgress(progress: UpdateDownloadProgress) {
    updateStatus.progress(progress)
    // A destroyed JS runtime cannot undo native progress or cache promotion.
    runCatching { sendEvent("onDownloadProgress", progress.display()) }
  }

  private fun sendDownloadStatus(versionCode: Int, state: String, message: String? = null) {
    val event = mutableMapOf<String, Any>("versionCode" to versionCode, "state" to state)
    if (message != null) event["message"] = message
    runCatching { sendEvent("onDownloadStatus", event) }
  }

  private fun sendInstallStatus(active: ActiveInstall, state: String) = sendEvent("onInstallStatus", mapOf(
    "versionCode" to active.versionCode, "state" to state,
  ))

  private inline fun <T> networkFailure(operation: () -> T): T = try { operation() } catch (_: IOException) {
    throw UpdateRejected("无法读取更新文件，请检查网络或可用存储空间后重试。")
  }

  private data class ActiveInstall(val id: Int, val versionCode: Int, val token: String, val callback: PendingIntent) {
    var confirmation: Intent? = null
    var handedToAndroid = false
    val phase: InstallPhase get() = when {
      handedToAndroid -> InstallPhase.HANDED_TO_ANDROID
      confirmation != null -> InstallPhase.AWAITING_CONFIRMATION
      else -> InstallPhase.PREPARING
    }
  }
}
