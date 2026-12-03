package expo.modules.musterremoteconnection

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener

private const val NOTIFICATION_ID = 0x4D75
private const val NOTIFICATION_CHANNEL = "muster-remote-connection"

internal fun remoteNotificationsAllowed(context: Context): Boolean {
  if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
  if (Build.VERSION.SDK_INT < 26) return true
  val manager = context.getSystemService(NotificationManager::class.java) ?: return false
  return manager.getNotificationChannel(NOTIFICATION_CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
}

class RemoteConnectionService : Service(), HeadlessJsTaskEventListener {
  private var runId = 0
  private var reactContext: ReactContext? = null
  private var taskId: Int? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val id = intent?.getIntExtra(RUN_ID, 0) ?: 0
    if (intent?.action == STOP_ACTION) {
      if (runId == id && id != 0) end("notification")
      else if (runId == 0) stopSelfResult(startId)
      return START_NOT_STICKY
    }
    val run = RemoteConnectionRun.active()
    if (intent?.action != START_ACTION || run?.id != id) {
      if (runId == 0) stopSelfResult(startId)
      return START_NOT_STICKY
    }
    if (runId == id) return START_NOT_STICKY
    if (runId != 0) finish("system")
    runId = id
    try {
      promote(run.id)
      run.promoted = true
      if (!remoteNotificationsAllowed(this)) throw RemoteConnectionException("请在系统设置中允许 Muster 远程连接通知。")
      run.stopReason?.let { reason ->
        end(reason)
        return START_NOT_STICKY
      }
      val context = (application as? ReactApplication)?.reactHost?.currentReactContext
      if (context == null || !context.hasActiveReactInstance()) {
        throw RemoteConnectionException("请打开 Muster 后重新启用锁屏连接。")
      }
      reactContext = context
      val tasks = HeadlessJsTaskContext.getInstance(context)
      tasks.addTaskEventListener(this)
      val arguments = Arguments.createMap().apply { putInt(RUN_ID, id) }
      // Use the existing app runtime so React Native can continue its network
      // timers while paused. A new runtime or a wake lock is never requested.
      taskId = tasks.startTask(HeadlessJsTaskConfig(REMOTE_TASK, arguments, 0, true))
    } catch (error: Exception) {
      end("error", (error as? RemoteConnectionException)?.message ?: "Android 无法启动锁屏连接，请检查远程连接通知设置后重试。")
    }
    return START_NOT_STICKY
  }

  private fun promote(id: Int) {
    if (Build.VERSION.SDK_INT >= 26) {
      val manager = getSystemService(NotificationManager::class.java)
        ?: throw RemoteConnectionException("Android 通知服务不可用，请稍后重试。")
      manager.createNotificationChannel(NotificationChannel(
        NOTIFICATION_CHANNEL, getString(R.string.muster_remote_connection_channel), NotificationManager.IMPORTANCE_LOW
      ))
    }
    val stop = Intent(this, RemoteConnectionService::class.java).setAction(STOP_ACTION).putExtra(RUN_ID, id)
    val stopAction = PendingIntent.getService(this, id, stop, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT)
    val notification = NotificationCompat.Builder(this, NOTIFICATION_CHANNEL)
      .setSmallIcon(R.drawable.muster_remote_notification)
      .setContentTitle(getString(R.string.muster_remote_connection_title))
      .setContentText(getString(R.string.muster_remote_connection_text))
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .setDeleteIntent(stopAction)
      .addAction(0, getString(R.string.muster_remote_connection_stop), stopAction)
    packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
      notification.setContentIntent(PendingIntent.getActivity(this, NOTIFICATION_ID, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
    }
    val serviceType = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING else 0
    ServiceCompat.startForeground(this, NOTIFICATION_ID, notification.build(), serviceType)
  }

  override fun onHeadlessJsTaskStart(taskId: Int) = Unit

  override fun onHeadlessJsTaskFinish(taskId: Int) {
    if (this.taskId == taskId && runId != 0) end("system")
  }

  override fun onDestroy() {
    val active = RemoteConnectionRun.active()
    finish(active?.takeIf { it.id == runId }?.stopReason ?: "system")
    super.onDestroy()
  }

  private fun end(reason: String, message: String? = null) {
    finish(reason, message)
    stopSelf()
  }

  private fun finish(reason: String, message: String? = null) {
    val id = runId
    runId = 0
    if (id == 0) return
    val task = taskId
    taskId = null
    val tasks = reactContext?.let { HeadlessJsTaskContext.getInstance(it) }
    reactContext = null
    tasks?.removeTaskEventListener(this)
    RemoteConnectionRun.finish(id, reason, message)
    if (task != null) tasks?.finishTask(task)
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
  }
}
