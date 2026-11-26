// Command-line harness only. No AppKit, WebKit, server sockets or providers.
import Foundation

@main
struct CheckDesktop {
  @MainActor
  static func main() async throws {
    let args = CommandLine.arguments
    let bundle = Bundle(url: URL(fileURLWithPath: args[1]))!
    let app = bundle.bundleURL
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
