import Foundation

struct RelayInstallation {
  let root: URL
  let node: URL
  let watcher: URL
  let portable: Bool

  init(bundle: Bundle) throws {
    guard let watcher = bundle.url(forResource: "watch-parent", withExtension: "mjs")
    else { throw CocoaError(.fileReadNoSuchFile) }
    self.watcher = watcher
    portable = bundle.object(forInfoDictionaryKey: "RelayBundled") as? Bool == true
    if portable {
      root = watcher.deletingLastPathComponent().appendingPathComponent("workspace")
      node = bundle.bundleURL.appendingPathComponent("Contents/Helpers/node")
    } else {
      guard let directory = bundle.object(forInfoDictionaryKey: "RelayRoot") as? String,
        let executable = bundle.object(forInfoDictionaryKey: "RelayNode") as? String
      else { throw CocoaError(.fileReadNoSuchFile) }
      root = URL(fileURLWithPath: directory)
      node = URL(fileURLWithPath: executable)
    }
    guard !node.path.contains(":") else { throw CocoaError(.fileReadInvalidFileName) }
  }

  var paths: [String] {
    [
      node.deletingLastPathComponent().path, "/opt/homebrew/bin", "/usr/local/bin",
      "/usr/bin", "/bin", "/usr/sbin", "/sbin",
      FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".local/bin").path,
    ]
  }

  static func canLaunch(_ path: String) -> Bool {
    let files = FileManager.default
    var folder: ObjCBool = false
    return path.hasPrefix("/") && files.fileExists(atPath: path, isDirectory: &folder)
      && !folder.boolValue && files.isExecutableFile(atPath: path)
  }

  func findCLI() -> String? {
    paths.map { $0 + "/codex" }.first(where: Self.canLaunch)
  }
}

// Keep WebKit storage (including local drafts) on a stable, app-specific origin.
enum RelayOrigin {
  static let port = 14321
  static let url = URL(string: "http://127.0.0.1:\(port)/")!

  static func accepts(_ request: URL?) -> Bool {
    guard let request else { return false }
    return request.scheme == url.scheme && request.host == url.host && request.port == port
      && request.user == nil && request.password == nil
  }

  static func acceptsFrame(_ request: URL?, main: Bool, scheme: String, host: String, port: Int)
    -> Bool
  {
    main && accepts(request) && scheme == url.scheme && host == url.host && port == Self.port
  }

  static func isReady(_ line: String) -> Bool {
    line == "Relay available at http://127.0.0.1:\(port)"
  }
}

struct RelayDraftExport {
  let name: String
  private let data: Data

  init?(_ body: Any) {
    guard let fields = body as? [String: Any], fields.count == 2,
      let name = Self.validatedString(fields["name"], maxUnits: 200), Self.acceptsName(name),
      let text = Self.validatedString(fields["text"], maxUnits: 100_000)
    else { return nil }
    self.name = name
    data = Data(text.utf8)
  }

  private static func validatedString(_ input: Any?, maxUnits: Int) -> String? {
    // Check the bridge's raw UTF-16 before converting to Swift String, which
    // can otherwise repair an unpaired surrogate.
    guard let value = input as? NSString, value.length <= maxUnits else { return nil }
    if value.length == 0 { return "" }
    var units = [UInt16](repeating: 0, count: value.length)
    value.getCharacters(&units, range: NSRange(location: 0, length: units.count))
    var needsLowSurrogate = false
    for unit in units {
      let lowSurrogate = (0xDC00...0xDFFF).contains(unit)
      if needsLowSurrogate {
        guard lowSurrogate else { return nil }
        needsLowSurrogate = false
      } else {
        guard unit != 0, !lowSurrogate else { return nil }
        needsLowSurrogate = (0xD800...0xDBFF).contains(unit)
      }
    }
    return needsLowSurrogate ? nil : value as String
  }

  private static func acceptsName(_ name: String) -> Bool {
    let invalid = CharacterSet(charactersIn: "/\\:")
      .union(.controlCharacters).union(.newlines)
    let path = name as NSString
    return path.length <= 200 && !name.hasPrefix(".")
      && name == name.trimmingCharacters(in: .whitespacesAndNewlines)
      && name.rangeOfCharacter(from: invalid) == nil
      && ["txt", "md"].contains(path.pathExtension.lowercased())
  }

  func writeNewCopy(to destination: URL) throws {
    guard destination.isFileURL, !destination.hasDirectoryPath,
      Self.acceptsName(destination.lastPathComponent)
    else { throw CocoaError(.fileWriteInvalidFileName) }
    // The exclusive write also protects against a destination created while
    // the save panel was open, including a file or symbolic link.
    try data.write(to: destination, options: .withoutOverwriting)
  }
}

@MainActor
final class RelayServer {
  private let child = Process()
  private let lifetime = Pipe()
  private let output = Pipe()
  private(set) var ready = false
  private(set) var stopping = false
  var running: Bool { child.isRunning }

  init(installation: RelayInstallation, cli: String?) throws {
    let root = installation.root
    let node = installation.node
    let watcher = installation.watcher
    let files = FileManager.default
    let entry = root.appendingPathComponent("server/index.mjs")
    guard files.isExecutableFile(atPath: node.path),
      files.isReadableFile(atPath: watcher.path),
      files.isReadableFile(atPath: entry.path),
      files.isReadableFile(atPath: root.appendingPathComponent("dist/index.html").path)
    else { throw CocoaError(.fileReadNoSuchFile) }

    child.executableURL = node
    child.arguments = ["--import", watcher.absoluteString, entry.path]
    child.currentDirectoryURL = installation.portable ? files.homeDirectoryForCurrentUser : root
    child.standardInput = lifetime
    child.standardOutput = output
    var env = ProcessInfo.processInfo.environment
    env["PORT"] = String(RelayOrigin.port)
    env["NODE_OPTIONS"] = nil
    env["NODE_PATH"] = nil
    // Finder does not inherit shell initialization. An explicit user
    // selection binds just Codex, never arbitrary tools in its directory.
    env["PATH"] = installation.paths.joined(separator: ":")
    if let cli { env["CODEX_BIN"] = cli }
    child.environment = env
  }

  func start(onReady: @escaping () -> Void, onExit: @escaping () -> Void) throws {
    child.terminationHandler = { _ in
      DispatchQueue.main.async { onExit() }
    }
    try child.run()
    // Only this child's listen callback can unlock the window. Never probe
    // an open port or attach to an existing workspace.
    Task {
      do {
        for try await line in output.fileHandleForReading.bytes.lines {
          if !ready && !stopping && running && RelayOrigin.isReady(line) {
            ready = true
            onReady()
          }
        }
      } catch {
        stop()
      }
    }
  }

  func stop() {
    guard !stopping, running else { return }
    stopping = true
    try? lifetime.fileHandleForWriting.close()
    // The watchdog in the child normally handles this. Bound shutdown even
    // if its event loop is stuck, targeting only this still-running child.
    DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [self] in
      if running { kill(child.processIdentifier, SIGKILL) }
    }
  }
}
