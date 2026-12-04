package expo.modules.musterandroidupdater

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex

internal data class UpdateDownloadProgress(val versionCode: Int, val receivedBytes: Long, val sizeBytes: Long) {
  fun display(): Map<String, Any> = mapOf(
    "versionCode" to versionCode,
    "receivedBytes" to receivedBytes.toDouble(),
    "sizeBytes" to sizeBytes.toDouble(),
  )
}

internal data class UpdateDownloadFailure(val versionCode: Int, val message: String) {
  fun display(): Map<String, Any> = mapOf("versionCode" to versionCode, "message" to message)
}

internal data class UpdateStatusSnapshot(
  val installed: InstalledUpdateApp,
  val offered: SignedUpdate?,
  val downloaded: SignedUpdate?,
  val downloading: UpdateDownloadProgress? = null,
  val downloadFailure: UpdateDownloadFailure? = null,
  val installing: Boolean = false,
) {
  fun display(): Map<String, Any?> = mapOf(
    "enabled" to installed.enabled,
    "versionCode" to installed.versionCode.toDouble(),
    "versionName" to installed.versionName,
    "channel" to installed.channel.id,
    "canSwitchChannel" to installed.canSwitchChannel,
    "installing" to installing,
    "available" to offered?.release?.display(),
    "downloaded" to downloaded?.release?.display(),
    "downloading" to downloading?.display(),
    "downloadFailure" to downloadFailure?.display(),
  )

  fun visibleFailure(failure: UpdateDownloadFailure?): UpdateDownloadFailure? = failure?.takeIf {
    it.versionCode == offered?.release?.versionCode && it.versionCode != downloaded?.release?.versionCode
  }
}

/** Writers own [work]. Busy readers observe one immutable value without queuing behind them. */
internal class UpdateStatusTracker {
  val work = Mutex()
  private val current = MutableStateFlow<Result<UpdateStatusSnapshot>?>(null)

  suspend fun read(refresh: () -> UpdateStatusSnapshot): UpdateStatusSnapshot {
    if (!work.tryLock()) {
      // Every writer publishes local status (including an initialization failure)
      // before slow work, so the first reader only waits for local initialization.
      return current.filterNotNull().first().getOrThrow()
    }
    return try { load(refresh) } finally { work.unlock() }
  }

  fun load(refresh: () -> UpdateStatusSnapshot): UpdateStatusSnapshot {
    val previous = current.value?.getOrNull()
    return try {
      val snapshot = refresh()
      val loaded = snapshot.copy(downloadFailure = snapshot.visibleFailure(previous?.downloadFailure))
      current.value = Result.success(loaded)
      loaded
    } catch (error: Exception) {
      if (previous == null) current.value = Result.failure(error)
      throw error
    }
  }

  fun beginDownload(snapshot: UpdateStatusSnapshot, progress: UpdateDownloadProgress) {
    current.value = Result.success(snapshot.copy(downloading = progress, downloadFailure = null))
  }

  fun progress(progress: UpdateDownloadProgress) {
    val previous = current.value?.getOrNull() ?: return
    if (previous.downloading?.versionCode == progress.versionCode) {
      current.value = Result.success(previous.copy(downloading = progress))
    }
  }

  fun finishDownload(snapshot: UpdateStatusSnapshot, failure: UpdateDownloadFailure? = null) {
    current.value = Result.success(snapshot.copy(downloading = null, downloadFailure = snapshot.visibleFailure(failure)))
  }
}
