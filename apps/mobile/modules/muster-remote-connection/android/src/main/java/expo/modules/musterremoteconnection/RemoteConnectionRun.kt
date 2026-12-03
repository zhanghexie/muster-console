package expo.modules.musterremoteconnection

import expo.modules.kotlin.exception.CodedException
import kotlinx.coroutines.CompletableDeferred
import java.util.concurrent.CopyOnWriteArraySet

internal const val REMOTE_TASK = "MusterRemoteConnection"
internal const val STATUS_EVENT = "onStatusChanged"
internal const val START_ACTION = "expo.modules.musterremoteconnection.START"
internal const val STOP_ACTION = "expo.modules.musterremoteconnection.STOP"
internal const val RUN_ID = "runId"

internal class RemoteConnectionException(message: String) : CodedException(message)

internal data class ConnectionStatus(val running: Boolean, val runId: Int, val reason: String? = null) {
  fun payload(): Map<String, Any> = if (reason == null) mapOf("running" to running, RUN_ID to runId)
  else mapOf("running" to running, RUN_ID to runId, "reason" to reason)
}

internal class RemoteRun(val id: Int) {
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

  fun create(): RemoteRun = RemoteRun(++sequence).also { current = it }

  fun acknowledge(id: Int): Boolean {
    val run = current?.takeIf { it.id == id && it.promoted && it.stopReason == null } ?: return false
    if (!running) {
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
