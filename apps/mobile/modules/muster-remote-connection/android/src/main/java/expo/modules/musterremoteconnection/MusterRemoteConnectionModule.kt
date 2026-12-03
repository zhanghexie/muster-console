package expo.modules.musterremoteconnection

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

private const val START_TIMEOUT_MS = 6_000L
private const val STOP_TIMEOUT_MS = 6_000L
private const val ROUTE_EVENT = "onNetworkRouteChanged"

class MusterRemoteConnectionModule : Module() {
  private var owner: Pair<Context, Int>? = null
  private val listener: (ConnectionStatus) -> Unit = { sendEvent(STATUS_EVENT, it.payload()) }
  private val routes = AndroidNetworkRoutes { token ->
    sendEvent(ROUTE_EVENT, mapOf("available" to (token != null), "token" to (token ?: "")))
  }

  override fun definition() = ModuleDefinition {
    Name("MusterRemoteConnection")
    Events(STATUS_EVENT, ROUTE_EVENT)

    OnCreate { RemoteConnectionRun.observe(listener) }
    OnDestroy {
      routes.stop()
      RemoteConnectionRun.unobserve(listener)
      val previous = owner
      owner = null
      if (previous != null) Handler(Looper.getMainLooper()).post {
        val run = RemoteConnectionRun.active()?.takeIf { it.id == previous.second }
        if (run != null) requestStop(previous.first, run, "system")
      }
    }

    OnStartObserving(ROUTE_EVENT) {
      appContext.reactContext?.applicationContext?.let(routes::start)
    }
    OnStopObserving(ROUTE_EVENT) { routes.stop() }
    Function("getDefaultNetworkRoute") {
      val context = appContext.reactContext?.applicationContext ?: error("Android network state is unavailable")
      routes.read(context)
    }
    Function("isRunning") { RemoteConnectionRun.running }
    Function("notificationsAllowed") { appContext.reactContext?.applicationContext?.let(::remoteNotificationsAllowed) }
    AsyncFunction("openNotificationSettings") Coroutine { ->
      withContext(Dispatchers.Main.immediate) { openNotificationSettings() }
    }
    AsyncFunction("start") Coroutine { -> startConnection() }
    AsyncFunction("stop") Coroutine { -> stopConnection() }
    AsyncFunction("headlessReady") Coroutine { id: Int ->
      withContext(Dispatchers.Main.immediate) {
        val context = appContext.reactContext?.applicationContext ?: return@withContext false
        val accepted = RemoteConnectionRun.acknowledge(id) { run ->
          remoteConnectionRecovery(context).arm(run.leaseToken)
        }
        if (accepted) owner = context to id
        accepted
      }
    }
  }

  private fun openNotificationSettings() {
    val activity = appContext.currentActivity ?: throw RemoteConnectionException("请返回 Muster 后打开通知设置。")
    if (Build.VERSION.SDK_INT >= 26) {
      try {
        activity.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
          .putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName))
        return
      } catch (_: ActivityNotFoundException) { /* Open the app's settings on Android builds without this screen. */ }
    }
    activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null)))
  }

  private suspend fun startConnection() = withContext(Dispatchers.Main.immediate) {
    val activity = appContext.currentActivity
    if (activity == null || activity.isFinishing || activity.isDestroyed ||
      (activity as? LifecycleOwner)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) != true) {
      throw RemoteConnectionException("请返回 Muster 后启用锁屏连接。")
    }
    val context = activity.applicationContext
    if (!remoteNotificationsAllowed(context)) {
      throw RemoteConnectionException("请在系统设置中允许 Muster 远程连接通知。")
    }
    val active = RemoteConnectionRun.active()
    val run = active ?: RemoteConnectionRun.create().also { remoteConnectionRecovery(context).stop() }
    if (run.stopReason != null) throw RemoteConnectionException("正在停止后台连接，请稍后重试。")
    owner = context to run.id
    if (active == null) {
      try {
        ContextCompat.startForegroundService(context, serviceIntent(context).setAction(START_ACTION)
          .putExtra(RUN_ID, run.id).putExtra(LEASE_TOKEN, run.leaseToken))
      } catch (_: Exception) {
        val message = "Android 拒绝启动锁屏连接，请确认 Muster 在前台后重试。"
        RemoteConnectionRun.finish(run.id, "error", message)
        throw RemoteConnectionException(message)
      }
    }
    RemoteConnectionRun.awaitStartup(run, START_TIMEOUT_MS) { stopService(context, run) }
  }

  private suspend fun stopConnection() = withContext(Dispatchers.Main.immediate) {
    val run = RemoteConnectionRun.active() ?: return@withContext
    val context = appContext.reactContext?.applicationContext ?: owner?.first
      ?: throw RemoteConnectionException("暂时无法停止锁屏连接，请从通知停止。")
    requestStop(context, run, "app")
    try { withTimeout(STOP_TIMEOUT_MS) { run.ended.await() } }
    catch (_: TimeoutCancellationException) { throw RemoteConnectionException("后台连接仍在停止，请稍后重试。") }
  }

  private fun requestStop(context: Context, run: RemoteRun, reason: String) {
    RemoteConnectionRun.requestStop(run, reason) { stopService(context, run) }
  }

  private fun stopService(context: Context, run: RemoteRun): Boolean {
    remoteConnectionRecovery(context).stop(run.leaseToken)
    return context.stopService(serviceIntent(context))
  }

  private fun serviceIntent(context: Context) = Intent(context, RemoteConnectionService::class.java)
}
