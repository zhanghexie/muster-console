import ExpoModulesCore
import Network

// Only a process-local generation crosses the bridge. Never expose network
// names, addresses or any VPN details to diagnostics or to a paired host.
public final class MusterNetworkRouteModule: Module {
  private let monitor = NWPathMonitor()
  private let queue = DispatchQueue(label: "muster.mobile.route")
  private let lock = NSLock()
  private var lastPath: NWPath?
  private var generation: UInt64 = 0

  public func definition() -> ModuleDefinition {
    Name("MusterNetworkRoute")
    Events("onNetworkRouteChanged")

    OnCreate { [weak self] in
      guard let self else { return }
      self.monitor.pathUpdateHandler = { [weak self] path in self?.changed(path) }
      self.monitor.start(queue: self.queue)
    }

    Function("getDefaultNetworkRoute") { () -> String? in
      self.lock.lock()
      defer { self.lock.unlock() }
      // Empty means not yet observed, null is a confirmed offline state.
      guard let path = self.lastPath else { return "" }
      return path.status == .unsatisfied ? nil : String(self.generation)
    }

    OnDestroy {
      self.monitor.cancel()
    }
  }

  private func changed(_ path: NWPath) {
    lock.lock()
    if path == lastPath {
      lock.unlock()
      return
    }
    lastPath = path
    generation &+= 1
    let token = String(generation)
    lock.unlock()
    sendEvent("onNetworkRouteChanged", ["available": path.status != .unsatisfied, "token": token])
  }
}
