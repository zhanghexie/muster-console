import ExpoModulesCore
import UserNotifications
import UIKit

private let event = Notification.Name("MusterOpenTask")
private let center = UNUserNotificationCenter.current()

// Retain a cold-start tap until the JS surface has subscribed.
public final class MusterNotificationDelegate: ExpoAppDelegateSubscriber, UNUserNotificationCenterDelegate {
  fileprivate static var pending: String?

  public func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    center.delegate = self
    return true
  }

  public func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                     withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    completionHandler([.banner, .list])
  }

  public func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                     withCompletionHandler completionHandler: @escaping () -> Void) {
    if response.actionIdentifier == UNNotificationDefaultActionIdentifier,
       let token = response.notification.request.content.userInfo["musterTask"] as? String {
      DispatchQueue.main.async {
        Self.pending = token
        NotificationCenter.default.post(name: event, object: nil)
      }
    }
    completionHandler()
  }
}

public final class MusterHandoffModule: Module {
  private var observer: NSObjectProtocol?
  private let store = FileManager.default
  private var cleaned = false

  public func definition() -> ModuleDefinition {
    Name("MusterHandoff")
    Events("onHandoff")

    OnCreate { [weak self] in
      self?.observer = NotificationCenter.default.addObserver(forName: event, object: nil, queue: .main) { [weak self] _ in
        self?.sendEvent("onHandoff", [:])
      }
    }
    OnDestroy { if let observer = self.observer { NotificationCenter.default.removeObserver(observer) } }
    AsyncFunction("takeAlert") { () -> String? in
      defer { MusterNotificationDelegate.pending = nil }
      return MusterNotificationDelegate.pending
    }.runOnQueue(.main)

    AsyncFunction("allowAlerts") { () async throws -> Bool in
      try await center.requestAuthorization(options: [.alert, .sound])
    }
    AsyncFunction("alertsAllowed") { () async -> Bool in
      let settings = await center.notificationSettings()
      return settings.authorizationStatus == .authorized && settings.alertSetting == .enabled
    }
    AsyncFunction("postAlert") { (token: String, title: String, body: String) async throws in
      let content = UNMutableNotificationContent()
      content.title = title
      content.body = body
      content.userInfo = ["musterTask": token]
      content.sound = .default
      try await center.add(UNNotificationRequest(identifier: token, content: content, trigger: nil))
    }
    AsyncFunction("clearAlert") { (token: String) in
      center.removePendingNotificationRequests(withIdentifiers: [token])
      center.removeDeliveredNotifications(withIdentifiers: [token])
    }
    AsyncFunction("clearAlerts") { () async in
      let tokens = await center.deliveredNotifications().compactMap { $0.request.content.userInfo["musterTask"] as? String }
      center.removeDeliveredNotifications(withIdentifiers: tokens)
    }

    AsyncFunction("takeShare") { () throws -> [String: Any]? in try self.takeShare() }
    AsyncFunction("discardShare") { (id: String) in
      guard UUID(uuidString: id) != nil, let folder = self.cache(id) else { return }
      try? self.store.removeItem(at: folder)
    }
  }

  private func cache(_ id: String) -> URL? {
    store.urls(for: .cachesDirectory, in: .userDomainMask).first?.appendingPathComponent("MusterShare-" + id, isDirectory: true)
  }

  private func takeShare() throws -> [String: Any]? {
    // On normal dismissal JS discards the import immediately. Reap leftovers
    // from a terminated app without touching the encrypted draft store.
    if !cleaned, let cache = store.urls(for: .cachesDirectory, in: .userDomainMask).first {
      cleaned = true
      let prefix = "MusterShare-"
      for old in (try? store.contentsOfDirectory(at: cache, includingPropertiesForKeys: [.creationDateKey])) ?? [] {
        guard old.lastPathComponent.hasPrefix(prefix),
              UUID(uuidString: String(old.lastPathComponent.dropFirst(prefix.count))) != nil,
              let created = try? old.resourceValues(forKeys: [.creationDateKey]).creationDate,
              created.timeIntervalSinceNow < -86400 else { continue }
        try? store.removeItem(at: old)
      }
    }
    guard let group = Bundle.main.object(forInfoDictionaryKey: "ExpoShareIntoAppGroupId") as? String,
          let root = store.containerURL(forSecurityApplicationGroupIdentifier: group) else { return nil }
    let pending = root.appendingPathComponent("PendingShare", isDirectory: true)
    guard store.fileExists(atPath: pending.path) else { return nil }
    let manifest = try Data(contentsOf: pending.appendingPathComponent("share.json"))
    guard let payload = try JSONSerialization.jsonObject(with: manifest) as? [String: Any],
          let id = payload["id"] as? String, UUID(uuidString: id) != nil, let folder = cache(id),
          let text = payload["text"] as? String, text.utf16.count <= 12000,
          let files = payload["files"] as? [[String: String]], files.count <= 8 else {
      throw CocoaError(.fileReadCorruptFile)
    }
    let mapped = try files.map { file -> [String: String] in
      guard let path = file["path"], UUID(uuidString: path) != nil else { throw CocoaError(.fileReadCorruptFile) }
      return ["uri": folder.appendingPathComponent(path).absoluteString,
              "name": file["name"] ?? path, "mimeType": file["mimeType"] ?? "application/octet-stream"]
    }
    try store.moveItem(at: pending, to: folder)
    try? store.removeItem(at: folder.appendingPathComponent("share.json"))
    if files.isEmpty { try? store.removeItem(at: folder) }
    return ["id": id, "text": text, "files": mapped]
  }
}
