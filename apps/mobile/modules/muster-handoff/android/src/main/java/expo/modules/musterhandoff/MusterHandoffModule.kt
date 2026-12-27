package expo.modules.musterhandoff

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.IntentCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.UUID

private const val CHANNEL = "muster-task-alerts"
private const val OPEN = "com.muster.mobile.OPEN_TASK"
private const val MAX_FILE = 16 * 1024 * 1024

class MusterHandoffModule : Module() {
  private val context: Context get() = requireNotNull(appContext.reactContext?.applicationContext)
  private var initialRead = false
  private var cleaned = false
  private var pendingShare: Intent? = null
  private var pendingAlert: String? = null

  @Synchronized private fun accept(intent: Intent) {
    if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
    when (intent.action) {
      OPEN -> pendingAlert = intent.data?.lastPathSegment
      Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> pendingShare = Intent(intent)
    }
  }

  @Synchronized private fun captureInitial() {
    if (initialRead) return
    val activity = appContext.currentActivity ?: return
    initialRead = true
    activity.intent?.let(::accept)
  }

  override fun definition() = ModuleDefinition {
    Name("MusterHandoff")
    Events("onHandoff")
    View(MusterRowGestureView::class) {
      Prop("trailingWidth") { view: MusterRowGestureView, width: Float -> view.trailingWidth = width }
    }

    OnNewIntent { intent ->
      captureInitial()
      accept(intent)
      sendEvent("onHandoff", emptyMap<String, Any>())
    }
    AsyncFunction("takeAlert") {
      synchronized(this@MusterHandoffModule) {
        captureInitial()
        pendingAlert.also { pendingAlert = null }
      }
    }
    AsyncFunction("allowAlerts") { channel: String ->
      if (Build.VERSION.SDK_INT >= 26) {
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(
          NotificationChannel(CHANNEL, channel, NotificationManager.IMPORTANCE_DEFAULT)
        )
      }
      allowed()
    }
    AsyncFunction("alertsAllowed") { allowed() }
    AsyncFunction("postAlert") { token: String, title: String, body: String ->
      check(allowed())
      val launch = requireNotNull(context.packageManager.getLaunchIntentForPackage(context.packageName))
        .setAction(OPEN).setData(Uri.parse("muster-task://open/$token"))
        .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      val tap = PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
      val notification = NotificationCompat.Builder(context, CHANNEL)
        .setSmallIcon(R.drawable.muster_task_alert)
        .setContentTitle(title).setContentText(body).setContentIntent(tap)
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setAutoCancel(true).build()
      context.getSystemService(NotificationManager::class.java).notify(token, 1, notification)
    }
    AsyncFunction("clearAlert") { token: String ->
      context.getSystemService(NotificationManager::class.java).cancel(token, 1)
    }
    AsyncFunction("clearAlerts") {
      val manager = context.getSystemService(NotificationManager::class.java)
      manager.activeNotifications.filter { it.id == 1 && it.tag != null }.forEach { manager.cancel(it.tag, it.id) }
    }
    AsyncFunction("takeShare") {
      if (!cleaned) {
        cleaned = true
        // Discard normally happens on acceptance/cancellation. Clean abandoned
        // staged copies after process termination on a subsequent launch.
        val cutoff = System.currentTimeMillis() - 86_400_000L
        context.cacheDir.listFiles()?.forEach { entry ->
          if (entry.name.startsWith("MusterShare-") && entry.lastModified() < cutoff &&
            runCatching { UUID.fromString(entry.name.removePrefix("MusterShare-")) }.isSuccess) {
            entry.deleteRecursively()
          }
        }
      }
      val intent = synchronized(this@MusterHandoffModule) {
        captureInitial()
        pendingShare.also { pendingShare = null }
      }
      intent?.let { stage(it) }
    }
    AsyncFunction("discardShare") { id: String ->
      val safeId = UUID.fromString(id)
      File(context.cacheDir, "MusterShare-$safeId").deleteRecursively()
      Unit
    }
  }

  private fun allowed(): Boolean {
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
    return Build.VERSION.SDK_INT < 26 ||
      context.getSystemService(NotificationManager::class.java).getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
  }

  // A provider's reported size and filename are untrusted. Bound the copy
  // itself, keep names for display only, and never follow file or web URLs.
  private fun stage(intent: Intent): Map<String, Any> {
    val multiple = intent.action == Intent.ACTION_SEND_MULTIPLE
    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
    val streams = if (multiple) {
      IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
    } else listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
    require(text.length <= 12000 && streams.size <= 8 && (text.isNotBlank() || streams.isNotEmpty()))
    val id = UUID.randomUUID().toString()
    val directory = File(context.cacheDir, "MusterShare-$id")
    val resolver = context.contentResolver
    var remaining = 2 * MAX_FILE
    try {
      if (streams.isNotEmpty()) check(directory.mkdir())
      val files = streams.map { uri ->
        require(uri.scheme == "content")
        val authority = requireNotNull(uri.authority)
        require(!authority.contains('@') && !authority.startsWith(context.packageName))
        val column = OpenableColumns.DISPLAY_NAME
        val name = runCatching {
          resolver.query(uri, arrayOf(column), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(it.getColumnIndexOrThrow(column)) else null
          }
        }.getOrNull() ?: uri.lastPathSegment.orEmpty()
        val copy = File(directory, UUID.randomUUID().toString())
        val size = requireNotNull(resolver.openInputStream(uri)).use { input ->
          copy.outputStream().use { output -> copySharedStream(input, output, minOf(remaining, MAX_FILE)) }
        }
        remaining -= size
        mapOf("uri" to Uri.fromFile(copy).toString(), "name" to name.take(160),
          "mimeType" to (resolver.getType(uri) ?: intent.type.orEmpty()))
      }
      return mapOf("id" to id, "text" to text, "files" to files)
    } catch (failure: Exception) {
      directory.deleteRecursively()
      throw failure
    }
  }
}
