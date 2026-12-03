package expo.modules.musterremoteconnection

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.os.Process
import android.provider.Settings
import android.util.AtomicFile
import androidx.annotation.RequiresApi
import java.io.File
import kotlin.math.abs

private const val REPLACEMENT_EXIT_SKEW_MS = 30_000L
private const val REPLACEMENT_MAX_AGE_MS = 120_000L
private const val RECENT_EXIT_LIMIT = 8

internal data class RemoteConnectionMarker(val token: String, val pid: Int, val bootCount: Int) {
  fun encode(): String = "$token $pid $bootCount"

  companion object {
    private val tokenPattern = Regex("[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")

    fun decode(value: String): RemoteConnectionMarker? {
      val parts = value.split(' ')
      if (parts.size != 3 || !tokenPattern.matches(parts[0])) return null
      val pid = parts[1].toIntOrNull()?.takeIf { it > 0 } ?: return null
      val bootCount = parts[2].toIntOrNull()?.takeIf { it >= 0 } ?: return null
      return RemoteConnectionMarker(parts[0], pid, bootCount)
    }
  }
}

internal data class RemoteConnectionExit(val pid: Int, val reason: Int, val timestamp: Long)

internal class RemoteConnectionRecovery(
  private val read: () -> RemoteConnectionMarker?,
  private val write: (RemoteConnectionMarker) -> Unit,
  private val clear: () -> Boolean,
  private val pid: Int,
  private val bootCount: Int,
  private val previousExit: (Int) -> RemoteConnectionExit?,
  private val isCurrentPackageReplacement: (RemoteConnectionExit) -> Boolean,
) {
  fun arm(token: String) {
    if (bootCount >= 0) write(RemoteConnectionMarker(token, pid, bootCount))
  }

  fun stop(token: String? = null) {
    if (token == null || read()?.token == token) clear()
  }

  // The null intent of an ordinary system restart cannot resume a package replacement.
  fun consume(): String? = consume(packageReplacement = false)

  // This entry point is reserved for the app's protected MY_PACKAGE_REPLACED receiver.
  fun consumePackageReplacement(): String? = consume(packageReplacement = true)

  private fun consume(packageReplacement: Boolean): String? {
    val marker = read() ?: return null
    if (packageReplacement && marker.pid == pid) return null
    val previousProcess = marker.bootCount == bootCount && marker.pid != pid
    val exit = if (previousProcess) previousExit(marker.pid) else null
    val verifiedReplacement = exit?.reason == ApplicationExitInfo.REASON_PACKAGE_UPDATED &&
      isCurrentPackageReplacement(exit)
    if (!packageReplacement && verifiedReplacement) return null
    if (!clear() || !previousProcess) return null

    val eligible = if (packageReplacement) verifiedReplacement else !remoteConnectionExitPreventsRestart(exit?.reason)
    return marker.token.takeIf { eligible }
  }
}

internal fun remoteConnectionReplacementIsCurrent(
  sdk: Int,
  exit: RemoteConnectionExit,
  latestExit: RemoteConnectionExit?,
  updatedAt: Long?,
  now: Long,
): Boolean =
  sdk >= 34 && exit == latestExit && updatedAt != null && updatedAt > 0 && exit.timestamp > 0 &&
    updatedAt <= now && exit.timestamp <= now && now - updatedAt <= REPLACEMENT_MAX_AGE_MS &&
    abs(exit.timestamp - updatedAt) <= REPLACEMENT_EXIT_SKEW_MS

internal fun remoteConnectionRecovery(context: Context): RemoteConnectionRecovery {
  val markerFile = File(context.noBackupFilesDir, "muster-remote-connection")
  val marker = AtomicFile(markerFile)
  return RemoteConnectionRecovery(
    read = {
      runCatching {
        marker.openRead().bufferedReader().use { RemoteConnectionMarker.decode(it.readLine().orEmpty()) }
      }.getOrNull()
    },
    write = { value ->
      runCatching {
        val output = marker.startWrite()
        try {
          output.write(value.encode().toByteArray(Charsets.UTF_8))
          marker.finishWrite(output)
        } catch (error: Exception) {
          marker.failWrite(output)
          throw error
        }
      }
    },
    clear = {
      runCatching {
        marker.delete()
        // openRead can otherwise recover a previous copy after the failed deletion.
        !markerFile.exists() && !File("${markerFile.path}.bak").exists() && !File("${markerFile.path}.new").exists()
      }.getOrDefault(false)
    },
    pid = Process.myPid(),
    bootCount = runCatching { Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1) }
      .getOrDefault(-1),
    previousExit = { pid -> if (Build.VERSION.SDK_INT >= 30) recentMainProcessExit(context, pid, 1) else null },
    isCurrentPackageReplacement = { exit ->
      val sdk = Build.VERSION.SDK_INT
      if (sdk < 34) false else {
        val latestExit = recentMainProcessExit(context, 0, RECENT_EXIT_LIMIT)
        val updatedAt = runCatching { context.packageManager.getPackageInfo(context.packageName, 0).lastUpdateTime }
          .getOrNull()
        remoteConnectionReplacementIsCurrent(sdk, exit, latestExit, updatedAt, System.currentTimeMillis())
      }
    },
  )
}

@RequiresApi(30)
private fun recentMainProcessExit(context: Context, pid: Int, limit: Int): RemoteConnectionExit? =
  runCatching {
    val app = context.applicationInfo
    context.getSystemService(ActivityManager::class.java)
      ?.getHistoricalProcessExitReasons(context.packageName, pid, limit)
      ?.firstOrNull { (pid == 0 || it.pid == pid) && it.processName == app.processName && it.packageUid == app.uid }
      ?.let { RemoteConnectionExit(it.pid, it.reason, it.timestamp) }
  }.getOrNull()

internal fun remoteConnectionExitPreventsRestart(reason: Int?): Boolean =
  when (reason) {
    ApplicationExitInfo.REASON_USER_REQUESTED,
    ApplicationExitInfo.REASON_USER_STOPPED,
    ApplicationExitInfo.REASON_PERMISSION_CHANGE,
    ApplicationExitInfo.REASON_PACKAGE_STATE_CHANGE,
    ApplicationExitInfo.REASON_PACKAGE_UPDATED,
    ApplicationExitInfo.REASON_EXIT_SELF,
    ApplicationExitInfo.REASON_CRASH,
    ApplicationExitInfo.REASON_CRASH_NATIVE,
    ApplicationExitInfo.REASON_ANR,
    ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> true
    else -> false
  }
