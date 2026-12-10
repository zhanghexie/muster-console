package expo.modules.musterremoteconnection

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener

private const val NOTIFICATION_ID = 0x4D75
private const val NOTIFICATION_CHANNEL = "muster-remote-connection"
private const val RECOVERY_TIMEOUT_MS = 20_000L

internal fun remoteNotificationsAllowed(context: Context): Boolean {
  if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
  if (Build.VERSION.SDK_INT < 26) return true
  val manager = context.getSystemService(NotificationManager::class.java) ?: return false
  return manager.getNotificationChannel(NOTIFICATION_CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
}

internal fun startRemoteConnectionService(context: Context, run: RemoteRun) {
  val intent = Intent(context, RemoteConnectionService::class.java).setAction(START_ACTION)
    .putExtra(RUN_ID, run.id).putExtra(LEASE_TOKEN, run.leaseToken)
  ContextCompat.startForegroundService(context, intent)
}

class RemoteConnectionPackageReplacedReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED || Build.VERSION.SDK_INT < 34 ||
      RemoteConnectionRun.active() != null) return
    val token = remoteConnectionRecovery(context).consumePackageReplacement() ?: return
    if (!runCatching { remoteNotificationsAllowed(context) }.getOrDefault(false)) return
    val run = RemoteConnectionRun.create(token, recovering = true)
    try { startRemoteConnectionService(context, run) }
    catch (error: Exception) {
      RemoteConnectionRun.finish(run.id, "error", "Android 无法在更新后恢复锁屏连接，请打开 Muster 后重试。")
      Log.w("MusterRemoteConnection", "Android denied lock-screen connection recovery after app update.", error)
    }
  }
}

class RemoteConnectionService : Service(), HeadlessJsTaskEventListener {
  private val handler = Handler(Looper.getMainLooper())
  private val recovery by lazy { remoteConnectionRecovery(this) }
  private var runId = 0
  private var reactContext: ReactContext? = null
  private var taskId: Int? = null
  private var reactInitialization: Pair<ReactHost, ReactInstanceEventListener>? = null
  private var recoveryTimeout: Runnable? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val active = RemoteConnectionRun.active()
    if (intent?.action == STOP_ACTION) {
      val token = intent.data?.takeIf { it.scheme == STOP_LEASE_SCHEME }?.schemeSpecificPart
      if (active != null) {
        if (token != active.leaseToken) return START_STICKY
        if (runId == active.id) end("notification")
        else RemoteConnectionRun.requestStop(active, "notification") { stopSelfResult(startId) }
      } else {
        if (token != null) recovery.stop(token)
        stopSelfResult(startId)
      }
      return START_NOT_STICKY
    }

    if (intent == null) {
      if (active != null) return START_STICKY
      val token = recovery.consume()
      if (token != null && remoteNotificationsAllowed(this)) {
        return start(RemoteConnectionRun.create(token, recovering = true))
      }
      stopSelfResult(startId)
      return START_NOT_STICKY
    }

    val id = intent.getIntExtra(RUN_ID, 0)
    val token = intent.getStringExtra(LEASE_TOKEN)
    if (intent.action == START_ACTION && active != null && active.id == id && active.leaseToken == token) {
      return start(active)
    }
    if (active != null) return START_STICKY
    if (intent.action == START_ACTION) {
      // A pending explicit request can be delivered after its process died.
      // Satisfy the foreground service deadline without reinstating that request.
      runCatching { promote(token.orEmpty()) }
      ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    }
    stopSelfResult(startId)
    return START_NOT_STICKY
  }

  private fun start(run: RemoteRun): Int {
    if (runId == run.id) return START_STICKY
    runId = run.id
    try {
      promote(run.leaseToken)
      run.promoted = true
      if (!remoteNotificationsAllowed(this)) throw RemoteConnectionException("请在系统设置中允许 Muster 远程连接通知。")
      run.stopReason?.let { reason ->
        end(reason)
        return START_NOT_STICKY
      }
      attachReact(run, run.recovering)
      return START_STICKY
    } catch (error: Exception) {
      end("error", (error as? RemoteConnectionException)?.message ?: "Android 无法启动锁屏连接，请检查远程连接通知设置后重试。")
      return START_NOT_STICKY
    }
  }

  private fun attachReact(run: RemoteRun, recovering: Boolean) {
    val host = (application as? ReactApplication)?.reactHost
      ?: throw RemoteConnectionException("请打开 Muster 后重新启用锁屏连接。")
    if (recovering) {
      val timeout = Runnable {
        if (RemoteConnectionRun.active() === run && !RemoteConnectionRun.running) {
          end("error", "恢复锁屏连接超时，请打开 Muster 后重试。")
        }
      }
      recoveryTimeout = timeout
      handler.postDelayed(timeout, RECOVERY_TIMEOUT_MS)
    }
    val existing = host.currentReactContext?.takeIf { it.hasActiveReactInstance() }
    if (existing != null) {
      startTask(run, existing)
      return
    }
    if (!recovering) throw RemoteConnectionException("请打开 Muster 后重新启用锁屏连接。")
    val listener = object : ReactInstanceEventListener {
      override fun onReactContextInitialized(context: ReactContext) {
        if (RemoteConnectionRun.active() !== run || run.stopReason != null || runId != run.id) return
        removeReactInitializationListener()
        try { startTask(run, context) }
        catch (_: Exception) { end("error", "无法恢复锁屏连接，请打开 Muster 后重试。") }
      }
    }
    reactInitialization = host to listener
    host.addReactInstanceEventListener(listener)
    host.start()
  }

  private fun startTask(run: RemoteRun, context: ReactContext) {
    reactContext = context
    val tasks = HeadlessJsTaskContext.getInstance(context)
    tasks.addTaskEventListener(this)
    val arguments = Arguments.createMap().apply { putInt(RUN_ID, run.id) }
    taskId = tasks.startTask(HeadlessJsTaskConfig(REMOTE_TASK, arguments, 0, true))
  }

  private fun removeReactInitializationListener() {
    val previous = reactInitialization
    reactInitialization = null
    previous?.let { (host, listener) -> host.removeReactInstanceEventListener(listener) }
  }

  private fun promote(token: String) {
    if (Build.VERSION.SDK_INT >= 26) {
      val manager = getSystemService(NotificationManager::class.java)
        ?: throw RemoteConnectionException("Android 通知服务不可用，请稍后重试。")
      manager.createNotificationChannel(NotificationChannel(
        NOTIFICATION_CHANNEL, getString(R.string.muster_remote_connection_channel), NotificationManager.IMPORTANCE_LOW
      ))
    }
    val stop = Intent(this, RemoteConnectionService::class.java).setAction(STOP_ACTION)
      .setData(Uri.fromParts(STOP_LEASE_SCHEME, token, null))
    val stopAction = PendingIntent.getService(this, NOTIFICATION_ID, stop, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT)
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
    RemoteConnectionRun.active()?.takeIf { it.id == id }?.let { recovery.stop(it.leaseToken) }
    recoveryTimeout?.let(handler::removeCallbacks)
    recoveryTimeout = null
    removeReactInitializationListener()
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
