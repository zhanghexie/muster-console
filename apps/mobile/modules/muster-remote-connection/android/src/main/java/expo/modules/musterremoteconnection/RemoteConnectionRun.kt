package expo.modules.musterremoteconnection

import expo.modules.kotlin.exception.CodedException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeout
import java.util.UUID
import java.util.concurrent.CopyOnWriteArraySet

internal const val REMOTE_TASK = "MusterRemoteConnection"
internal const val STATUS_EVENT = "onStatusChanged"
internal const val START_ACTION = "expo.modules.musterremoteconnection.START"
internal const val STOP_ACTION = "expo.modules.musterremoteconnection.STOP"
internal const val RUN_ID = "runId"
internal const val LEASE_TOKEN = "leaseToken"
internal const val STOP_LEASE_SCHEME = "muster-remote-lease"

internal class RemoteConnectionException(message: String) : CodedException(message)

internal data class ConnectionStatus(val running: Boolean, val runId: Int, val reason: String? = null) {
  fun payload(): Map<String, Any> = if (reason == null) mapOf("running" to running, RUN_ID to runId)
  else mapOf("running" to running, RUN_ID to runId, "reason" to reason)
}

internal class RemoteRun(val id: Int, val leaseToken: String, val recovering: Boolean) {
  val ready = CompletableDeferred<Unit>()
  val ended = CompletableDeferred<Unit>()
  var promoted = false
  var stopReason: String? = null
}

/** Run transitions on the Android main thread. The synchronous JS status read can run on another thread. */
internal object RemoteConnectionRun {
  private var sequence = 0
  private var current: RemoteRun? = null
  private val listeners = CopyOnWriteArraySet<(ConnectionStatus) -> Unit>()

  @Volatile var running = false
    private set

  fun observe(listener: (ConnectionStatus) -> Unit) { listeners.add(listener) }
  fun unobserve(listener: (ConnectionStatus) -> Unit) { listeners.remove(listener) }

  fun active(): RemoteRun? = current

  fun create(leaseToken: String = UUID.randomUUID().toString(), recovering: Boolean = false): RemoteRun =
    RemoteRun(++sequence, leaseToken, recovering).also { current = it }

  suspend fun awaitStartup(run: RemoteRun, timeoutMs: Long, stopService: () -> Boolean) {
    try { withTimeout(timeoutMs) { run.ready.await() } }
    catch (_: TimeoutCancellationException) {
      val failure = RemoteConnectionException("锁屏连接启动超时，请返回 Muster 后重试。")
      requestStop(run, "error", failure, stopService)
      throw failure
    }
  }

  fun requestStop(run: RemoteRun, reason: String, startupFailure: RemoteConnectionException? = null, stopService: () -> Boolean) {
    if (current !== run) return
    val stopReason = run.stopReason ?: reason
    run.stopReason = stopReason
    if (startupFailure != null) run.ready.completeExceptionally(startupFailure)
    // Keep the run available to onStartCommand until the required promotion.
    if (run.promoted && !stopService()) finish(run.id, stopReason)
  }

  fun acknowledge(id: Int, armRecovery: (RemoteRun) -> Unit = {}): Boolean {
    val run = current?.takeIf { it.id == id && it.promoted && it.stopReason == null } ?: return false
    if (!running) {
      armRecovery(run)
      running = true
      run.ready.complete(Unit)
      publish(ConnectionStatus(true, id))
    }
    return true
  }

  fun finish(id: Int, reason: String, message: String? = null) {
    val run = current?.takeIf { it.id == id } ?: return
    current = null
    running = false
    run.ready.completeExceptionally(RemoteConnectionException(message ?: "后台连接已停止。"))
    run.ended.complete(Unit)
    publish(ConnectionStatus(false, id, reason))
  }

  private fun publish(status: ConnectionStatus) {
    listeners.forEach { notify -> runCatching { notify(status) } }
  }
}
