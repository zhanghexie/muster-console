package expo.modules.musterremoteconnection

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Handler
import android.os.Looper

/** Callbacks for the current default route can overlap with loss of an old route. */
internal class NetworkRouteChanges(private val publish: (String?) -> Unit) {
  private var current: String? = null

  fun available(token: String) {
    if (current == token) return
    current = token
    publish(token)
  }

  fun lost(token: String) {
    if (current != token) return
    current = null
    publish(null)
  }
}

internal class AndroidNetworkRoutes(private val publish: (String?) -> Unit) {
  private val main = Handler(Looper.getMainLooper())
  private var registration: Pair<ConnectivityManager, ConnectivityManager.NetworkCallback>? = null

  fun read(context: Context): String? = manager(context).activeNetwork?.networkHandle?.toString()

  fun start(context: Context) {
    main.post {
      if (registration != null) return@post
      val changes = NetworkRouteChanges(publish)
      val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
          main.post {
            if (registration?.second === this) changes.available(network.networkHandle.toString())
          }
        }

        override fun onLost(network: Network) {
          main.post {
            if (registration?.second === this) changes.lost(network.networkHandle.toString())
          }
        }
      }
      try {
        val connectivity = manager(context)
        connectivity.registerDefaultNetworkCallback(callback)
        registration = connectivity to callback
      } catch (_: RuntimeException) {
        // When system registration fails, WebRTC and app lifecycle still cover reconnect.
      }
    }
  }

  fun stop() {
    main.post {
      val (connectivity, callback) = registration ?: return@post
      registration = null
      try { connectivity.unregisterNetworkCallback(callback) }
      catch (_: IllegalArgumentException) { /* The system already released it. */ }
    }
  }

  private fun manager(context: Context): ConnectivityManager =
    checkNotNull(context.getSystemService(ConnectivityManager::class.java))
}
