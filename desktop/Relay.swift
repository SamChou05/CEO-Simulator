import AppKit
import WebKit
#if RELAY_SPARKLE
  import Sparkle
#endif

@main
@MainActor
final class Relay: NSObject, NSApplicationDelegate, WKNavigationDelegate {
  private var window: NSWindow!
  private var web: WKWebView?
  private var server: RelayServer?
  private var installation: RelayInstallation?
  private let preferences = UserDefaults.standard
  private var background: Bool { preferences.bool(forKey: "KeepRunning") }
  private var quitting = false
  private var failed = false

  #if RELAY_SPARKLE
    private var updates: SPUStandardUpdaterController?

    @objc private func toggleChecks() {
      guard let updater = updates?.updater else { return }
      if updater.automaticallyChecksForUpdates { updater.automaticallyDownloadsUpdates = false }
      updater.automaticallyChecksForUpdates.toggle()
    }

    @objc private func toggleDownloads() {
      guard let updater = updates?.updater, updater.automaticallyChecksForUpdates else { return }
      updater.automaticallyDownloadsUpdates.toggle()
    }
  #endif

  static func main() {
    let app = NSApplication.shared
    let delegate = Relay()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    withExtendedLifetime(delegate) { app.run() }
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    installMenu()
    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1320, height: 820),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentMinSize = NSSize(width: 840, height: 560)
    window.title = "Relay"
    window.center()
    if let screen = window.screen {
      window.setFrame(window.frame.intersection(screen.visibleFrame), display: false)
    }
    let status = NSTextField(labelWithString: "Opening Relay…")
    status.translatesAutoresizingMaskIntoConstraints = false
    let content = window.contentView!
    content.addSubview(status)
    NSLayoutConstraint.activate([
      status.centerXAnchor.constraint(equalTo: content.centerXAnchor),
      status.centerYAnchor.constraint(equalTo: content.centerYAnchor),
    ])
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)

    do {
      let files = try RelayInstallation(bundle: .main)
      installation = files
      if ProcessInfo.processInfo.environment["CODEX_BIN"] == nil,
        !RelayInstallation.canLaunch(selectedCLI ?? files.findCLI() ?? "")
      {
        configureCLI()
      }
      let child = try RelayServer(installation: files, cli: selectedCLI)
      server = child
      try child.start(onReady: showWorkspace, onExit: serverExited)
      DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [self] in
        if !child.ready && !quitting {
          fail("The local server took too long to start. Check your build and reopen Relay.")
        }
      }
    } catch {
      fail("Check your copy of Relay.app. Reinstall it if its runtime or workspace is missing.")
    }
  }

  private func showWorkspace() {
    guard !failed && !quitting else { return }
    let view = WKWebView(frame: window.contentView!.bounds)
    view.navigationDelegate = self
    web = view
    window.contentView = view
    window.makeFirstResponder(view)
    // Start in Today on first use and honor the last selected workspace on return.
    view.load(URLRequest(url: URL(string: "#start", relativeTo: RelayOrigin.url)!.absoluteURL))
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let allowed =
      navigationAction.targetFrame?.isMainFrame == true
      && RelayOrigin.accepts(navigationAction.request.url) && server?.running == true
    decisionHandler(allowed ? .allow : .cancel)
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    let response = navigationResponse.response as? HTTPURLResponse
    let allowed =
      navigationResponse.isForMainFrame && RelayOrigin.accepts(response?.url)
      && response?.statusCode == 200 && response?.mimeType == "text/html"
    decisionHandler(allowed ? .allow : .cancel)
    if navigationResponse.isForMainFrame && !allowed {
      fail("Check the Relay build and reopen the app.")
    }
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    if (error as? URLError)?.code != .cancelled {
      fail("The workspace didn’t load. Check the Relay build and reopen the app.")
    }
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    fail("WebKit closed the workspace. Reopen Relay to continue.")
  }

  private func serverExited() {
    web?.stopLoading()
    window.contentView = nil
    web = nil
    if quitting {
      NSApp.reply(toApplicationShouldTerminate: true)
    } else {
      fail(
        server?.ready == true
          ? "The local server stopped. Reopen Relay to continue."
          : "Check that another Relay server isn’t using this workspace or port \(RelayOrigin.port). If needed, rebuild Relay."
      )
    }
  }

  private func fail(_ message: String) {
    guard !failed && !quitting else { return }
    failed = true
    server?.stop()
    let alert = NSAlert()
    alert.messageText = "Relay is unavailable"
    alert.informativeText = message
    alert.addButton(withTitle: "Quit")
    alert.runModal()
    NSApp.terminate(nil)
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    !background
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    showWindow()
    return true
  }

  @objc private func showWindow() {
    guard !quitting, let window else { return }
    window.makeKeyAndOrderFront(nil)
  }

  @objc private func toggleBackground(_ item: NSMenuItem) {
    preferences.set(!background, forKey: "KeepRunning")
    item.state = background ? .on : .off
  }

  private var selectedCLI: String? {
    ProcessInfo.processInfo.environment["CODEX_BIN"] ?? preferences.string(forKey: "CodexPath")
  }

  @objc private func configureCLI() {
    guard let installation else { return }
    let alert = NSAlert()
    alert.messageText = "Set up Codex"
    if ProcessInfo.processInfo.environment["CODEX_BIN"] != nil {
      alert.informativeText =
        "CODEX_BIN selects the executable for this launch. To change it, quit Relay and update the environment or reopen from Finder."
      alert.runModal()
      return
    }
    let path = selectedCLI ?? installation.findCLI()
    let status =
      path.map { "Selected executable\n" + $0 } ?? "Relay couldn’t find the Codex command."
    let timing = server == nil ? "" : "\n\nChanges take effect after you quit and reopen Relay."
    alert.informativeText =
      status
      + "\n\nInstall Codex and run codex login in Terminal. Use command -v codex to find its location. You can paste that path in the chooser with ⇧⌘G. Relay uses the CLI’s sign-in."
      + timing
    alert.addButton(withTitle: "Choose Codex…")
    alert.addButton(withTitle: server == nil ? "Continue Offline" : "Cancel")
    if selectedCLI != nil { alert.addButton(withTitle: "Use Automatic Search") }
    switch alert.runModal() {
    case .alertThirdButtonReturn:
      preferences.removeObject(forKey: "CodexPath")
    case .alertFirstButtonReturn:
      let chooser = NSOpenPanel()
      chooser.title = "Choose the Codex executable"
      chooser.message =
        "Choose only a trusted Codex executable. Relay will run it with your account’s permissions."
      chooser.prompt = "Use for Codex"
      chooser.showsHiddenFiles = true
      guard chooser.runModal() == .OK, let url = chooser.url else { return }
      guard RelayInstallation.canLaunch(url.path) else {
        let invalid = NSAlert()
        invalid.messageText = "Choose an executable file"
        invalid.informativeText = "Try again from Relay → Set Up Codex."
        invalid.runModal()
        return
      }
      preferences.set(url.path, forKey: "CodexPath")
    default:
      break
    }
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard let server, server.running else { return .terminateNow }
    quitting = true
    web?.stopLoading()
    window.orderOut(nil)
    server.stop()
    return .terminateLater
  }

  private func installMenu() {
    let bar = NSMenu()
    let app = NSMenu(title: "Relay")
    bar.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = app
    app.addItem(withTitle: "Set Up Codex…", action: #selector(configureCLI), keyEquivalent: "")
      .target = self
    let keep = app.addItem(
      withTitle: "Keep Running When Window Closes", action: #selector(toggleBackground(_:)),
      keyEquivalent: "")
    keep.target = self
    keep.state = background ? .on : .off
    #if RELAY_SPARKLE
      let controller = SPUStandardUpdaterController(
        startingUpdater: true, updaterDelegate: nil, userDriverDelegate: nil)
      updates = controller
      app.addItem(.separator())
      app.addItem(
        withTitle: "Check for Updates…",
        action: #selector(SPUStandardUpdaterController.checkForUpdates(_:)), keyEquivalent: ""
      ).target = controller
      app.addItem(
        withTitle: "Automatically Check for Updates", action: #selector(toggleChecks),
        keyEquivalent: ""
      ).target = self
      app.addItem(
        withTitle: "Install Updates on Quit", action: #selector(toggleDownloads), keyEquivalent: ""
      ).target = self
    #endif
    app.addItem(.separator())
    app.addItem(
      withTitle: "Hide Relay", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    app.addItem(
      withTitle: "Quit Relay", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    let edit = NSMenu(title: "Edit")
    bar.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = edit
    for (title, action, key) in [
      ("Undo", "undo:", "z"), ("Redo", "redo:", "Z"), ("Cut", "cut:", "x"),
      ("Copy", "copy:", "c"), ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a"),
    ] {
      edit.addItem(withTitle: title, action: NSSelectorFromString(action), keyEquivalent: key)
    }
    let windows = NSMenu(title: "Window")
    bar.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = windows
    windows.addItem(withTitle: "Show Relay", action: #selector(showWindow), keyEquivalent: "0")
      .target = self
    windows.addItem(
      withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    windows.addItem(
      withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    NSApp.mainMenu = bar
  }
}

#if RELAY_SPARKLE
  extension Relay: NSMenuItemValidation {
    func validateMenuItem(_ item: NSMenuItem) -> Bool {
      guard let updater = updates?.updater else { return true }
      if item.action == #selector(toggleChecks) {
        item.state = updater.automaticallyChecksForUpdates ? .on : .off
      } else if item.action == #selector(toggleDownloads) {
        let enabled = updater.automaticallyChecksForUpdates
        item.state = enabled && updater.automaticallyDownloadsUpdates ? .on : .off
        return enabled
      }
      return true
    }
  }
#endif
