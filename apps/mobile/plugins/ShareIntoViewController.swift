import UIKit
import UniformTypeIdentifiers

// The share extension never opens the host app or reads its paired devices.
// Publish one complete, protected directory. An interrupted write stays private.
final class ShareIntoViewController: UIViewController {
  private var started = false
  private let chinese = Locale.preferredLanguages.first?.hasPrefix("zh") == true
  private let store = FileManager.default
  private enum ImportError: Error { case unsupported, busy, tooLarge }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard !started else { return }
    started = true
    let spinner = UIActivityIndicatorView(style: .large)
    spinner.center = view.center
    spinner.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(spinner)
    spinner.startAnimating()
    Task {
      let message: String
      do {
        try await stage()
        message = chinese ? "已保存。打开 Muster，选择工作区后即可编辑和发送。" :
          "Saved. Open Muster and choose a workspace to review and send."
      } catch ImportError.busy {
        message = chinese ? "上次分享还未处理。请先打开 Muster 处理，再重新分享。" :
          "Open Muster to finish the previous share, then share again."
      } catch ImportError.tooLarge {
        message = chinese ? "请最多分享 12,000 字和 8 个文件，每个 16 MB 以内，合计 32 MB 以内。" :
          "Share up to 12,000 characters and 8 files, 16 MB per file and 32 MB in total."
      } catch {
        message = chinese ? "未能保存。请确认文件已下载到本机，或在 Muster 中添加。" :
          "Couldn’t save. Download the files first or attach them in Muster."
      }
      spinner.stopAnimating()
      let notice = UIAlertController(title: "Muster", message: message, preferredStyle: .alert)
      notice.addAction(UIAlertAction(title: chinese ? "完成" : "Done", style: .default) { _ in
        self.extensionContext?.completeRequest(returningItems: nil)
      })
      present(notice, animated: true)
    }
  }

  private func stage() async throws {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "AppGroupId") as? String,
          let root = store.containerURL(forSecurityApplicationGroupIdentifier: group),
          let items = extensionContext?.inputItems as? [NSExtensionItem] else { throw ImportError.unsupported }
    // Only clear abandoned extension writes. Never remove a published share.
    let attributes: Set<URLResourceKey> = [.creationDateKey, .isDirectoryKey]
    for old in (try? store.contentsOfDirectory(at: root, includingPropertiesForKeys: Array(attributes))) ?? [] {
      let name = old.lastPathComponent
      guard name.hasPrefix("Import-"), UUID(uuidString: String(name.dropFirst(7))) != nil,
            let info = try? old.resourceValues(forKeys: attributes), info.isDirectory == true,
            let created = info.creationDate, created.timeIntervalSinceNow < -86400 else { continue }
      try? store.removeItem(at: old)
    }
    let pending = root.appendingPathComponent("PendingShare", isDirectory: true)
    guard !store.fileExists(atPath: pending.path) else { throw ImportError.busy }
    let id = UUID().uuidString
    let temp = root.appendingPathComponent("Import-" + id, isDirectory: true)
    try store.createDirectory(at: temp, withIntermediateDirectories: false, attributes: [.protectionKey: FileProtectionType.complete])
    defer { try? store.removeItem(at: temp) }
    var text = ""
    var files = [[String: String]]()
    var remaining = 32 * 1024 * 1024
    for item in items {
      for source in item.attachments ?? [] {
        if source.hasItemConformingToTypeIdentifier(UTType.url.identifier) && !source.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier),
           let url = try await source.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL, !url.isFileURL {
          text += (text.isEmpty ? "" : "\n") + url.absoluteString
        } else if source.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) &&
                    !source.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) &&
                    source.suggestedName == nil,
                  let value = try await source.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String {
          text += (text.isEmpty ? "" : "\n") + value
        } else {
          guard files.count < 8 else { throw ImportError.tooLarge }
          let (file, count) = try await copy(source, into: temp, limit: min(remaining, 16 * 1024 * 1024))
          remaining -= count
          files.append(file)
        }
        guard text.utf16.count <= 12_000 else { throw ImportError.tooLarge }
      }
    }
    guard !files.isEmpty || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw ImportError.unsupported }
    let data = try JSONSerialization.data(withJSONObject: ["id": id, "text": text, "files": files])
    try data.write(to: temp.appendingPathComponent("share.json"), options: [.atomic, .completeFileProtection])
    try store.moveItem(at: temp, to: pending)
    var url = pending
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? url.setResourceValues(values)
  }

  private func copy(_ source: NSItemProvider, into folder: URL, limit: Int) async throws -> ([String: String], Int) {
    guard let type = source.registeredTypeIdentifiers.compactMap({ UTType($0) }).first(where: {
      $0.conforms(to: .data) && !$0.conforms(to: .url)
    }) else { throw ImportError.unsupported }
    let suggested = source.suggestedName ?? ""
    // The provider revokes access when this callback returns.
    return try await withCheckedThrowingContinuation { continuation in
      source.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
        do {
          guard let url, url.isFileURL else { throw ImportError.unsupported }
          let info = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
          guard info.isRegularFile == true, info.isSymbolicLink != true, let bytes = info.fileSize, bytes > 0 else { throw ImportError.unsupported }
          guard bytes <= limit else { throw ImportError.tooLarge }
          let path = UUID().uuidString
          let copy = folder.appendingPathComponent(path)
          try FileManager.default.copyItem(at: url, to: copy)
          let actual = try copy.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
          guard actual.isRegularFile == true, actual.isSymbolicLink != true, actual.fileSize == bytes else { throw ImportError.unsupported }
          try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: copy.path)
          let name = (suggested as NSString).pathExtension.isEmpty ? url.lastPathComponent : suggested
          continuation.resume(returning: (["path": path, "name": name, "mimeType": type.preferredMIMEType ?? "application/octet-stream"], bytes))
        } catch { continuation.resume(throwing: error) }
      }
    }
  }
}
