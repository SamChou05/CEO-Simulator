// Command-line harness only. No AppKit, WebKit, server sockets or providers.
import CoreFoundation
import Foundation

func checkFileAccess(in folder: URL) throws {
  let page = RelayOrigin.url.appendingPathComponent("workspace")
  precondition(RelayOrigin.acceptsFrame(page, main: true, scheme: "http", host: "127.0.0.1", port: 14321))
  precondition(!RelayOrigin.acceptsFrame(page, main: false, scheme: "http", host: "127.0.0.1", port: 14321))
  precondition(!RelayOrigin.acceptsFrame(page, main: true, scheme: "https", host: "127.0.0.1", port: 14321))
  precondition(!RelayOrigin.acceptsFrame(page, main: true, scheme: "http", host: "localhost", port: 14321))
  precondition(!RelayOrigin.acceptsFrame(page, main: true, scheme: "http", host: "127.0.0.1", port: 14322))
  precondition(!RelayOrigin.acceptsFrame(
    URL(string: "http://outside.invalid/"), main: true, scheme: "http", host: "127.0.0.1", port: 14321))

  for name in [
    "", ".txt", ".private.md", "../draft.md", "/tmp/draft.txt", "folder\\draft.txt", "disk:draft.txt",
    "draft.md ", " draft.md", "draft.json", "draft", "draft\n.md", "draft\u{0}.md", "draft\u{202E}.md",
    String(repeating: "🧪", count: 99) + ".md",
  ] {
    precondition(RelayDraftExport(["name": name, "text": "Draft"]) == nil)
  }
  let unpaired = CFStringCreateWithCharacters(nil, [0xD800], 1)! as NSString
  precondition(unpaired.character(at: 0) == 0xD800)
  precondition(RelayDraftExport(["name": "Draft.txt", "text": unpaired]) == nil)
  precondition(RelayDraftExport(["name": unpaired, "text": "valid"]) == nil)
  precondition(RelayDraftExport(["name": "Draft.txt", "text": "bad\u{0}text"]) == nil)
  precondition(RelayDraftExport(["name": "Draft.txt", "text": "valid", "path": "/tmp/file"]) == nil)
  precondition(RelayDraftExport(["name": "Draft.txt", "text": 12]) == nil)
  precondition(RelayDraftExport(["name": "Draft.txt"]) == nil)
  precondition(RelayDraftExport(["name": "Draft.txt", "text": String(repeating: "🧪", count: 50_000)]) != nil)
  precondition(RelayDraftExport(["name": "Draft.txt", "text": String(repeating: "🧪", count: 50_001)]) == nil)
  precondition(RelayDraftExport(["name": String(repeating: "🧪", count: 98) + "a.MD", "text": ""]) != nil)

  let files = FileManager.default
  let text = "# Draft 🧪\r\n\tKeep this whitespace. \n"
  let draft = RelayDraftExport(["name": "Draft.md", "text": text])!
  let empty = RelayDraftExport(["name": "Empty.TXT", "text": ""])!
  precondition(draft.name == "Draft.md")
  let destination = folder.appendingPathComponent(draft.name)
  let emptyDestination = folder.appendingPathComponent(empty.name)
  try draft.writeNewCopy(to: destination)
  try empty.writeNewCopy(to: emptyDestination)
  let savedData = try Data(contentsOf: destination)
  let emptyData = try Data(contentsOf: emptyDestination)
  precondition(savedData == Data(text.utf8))
  precondition(emptyData.isEmpty)

  let alias = folder.appendingPathComponent("Link.md")
  let dangling = folder.appendingPathComponent("Dangling.txt")
  let missing = folder.appendingPathComponent("Missing.txt")
  try files.createSymbolicLink(at: alias, withDestinationURL: destination)
  try files.createSymbolicLink(at: dangling, withDestinationURL: missing)
  for target in [destination, alias, dangling, folder.appendingPathComponent("Other.json"), page] {
    do {
      try empty.writeNewCopy(to: target)
      preconditionFailure("An existing or invalid destination was written")
    } catch {}
  }
  let unchanged = try Data(contentsOf: destination)
  precondition(unchanged == savedData)
  precondition(!files.fileExists(atPath: missing.path))
}

@main
struct CheckDesktop {
  @MainActor
  static func main() async throws {
    let args = CommandLine.arguments
    let bundle = Bundle(url: URL(fileURLWithPath: args[1]))!
    let app = bundle.bundleURL
    if args[2] == "files" {
      try checkFileAccess(in: app.deletingLastPathComponent())
      return
    }
    let installation = try RelayInstallation(bundle: bundle)
    precondition(!RelayInstallation.canLaunch(installation.root.path))
    precondition(RelayInstallation.canLaunch(installation.node.path))
    precondition(!RelayInstallation.canLaunch("codex"))
    if args[2] == "portable" {
      precondition(installation.portable)
      precondition(installation.root.path == app.path + "/Contents/Resources/workspace")
      precondition(installation.node.path == app.path + "/Contents/Helpers/node")
      precondition(installation.paths.first == app.path + "/Contents/Helpers")
      return
    }
    let origin = "http://127.0.0.1:14321"
    precondition(RelayOrigin.url.absoluteString == origin + "/")
    precondition(RelayOrigin.accepts(URL(string: origin + "/?test#section")))
    for url in [
      "http://localhost:14321", "https://127.0.0.1:14321", "http://127.0.0.1:4321",
      "http://127.0.0.1:14321.example.invalid", "http://user@127.0.0.1:14321",
      "http://127.0.0.1:14321@outside.invalid", "file:///etc/hosts", "javascript:alert(1)",
    ] {
      precondition(!RelayOrigin.accepts(URL(string: url)))
    }
    for line in [
      "Relay available at http://localhost:14321", "Relay available at " + origin + "0",
      "Relay available at " + origin + "/unsafe", "other " + origin,
    ] {
      precondition(!RelayOrigin.isReady(line))
    }
    let child = try RelayServer(installation: installation, cli: "/fixture/custom codex")
    let done = AsyncStream.makeStream(of: Void.self)
    try child.start(
      onReady: {
        precondition(child.ready && child.running)
        child.stop()
        child.stop()
      },
      onExit: { done.continuation.finish() })
    for await _ in done.stream {}
    precondition(!child.running)
    precondition(child.ready == (args[2] == "ready"))
  }
}
