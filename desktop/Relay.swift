import AppKit
import UniformTypeIdentifiers
import WebKit
#if RELAY_SPARKLE
  import Sparkle
#endif

@main
@MainActor
final class Relay: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate,
  WKUIDelegate, WKScriptMessageHandlerWithReply, NSOpenSavePanelDelegate
{
  private static let minimumContentSize = NSSize(width: 840, height: 560)
  private static let saveDraftMessage = "saveDraft"
  private static let openPaneMessage = "openPane"
  private static let closePaneMessage = "closePane"
  private var window: NSWindow!
  private var secondWindow: NSWindow?
  private var paneWindows: [String: NSWindow] = [:]
  private var paneCloseChecks: [String: RelayQuitCheck] = [:]
  private var windows: [NSWindow] { [window, secondWindow].compactMap { $0 } + paneWindows.values }
  private var browsers: [WKWebView] { windows.compactMap { $0.contentView as? WKWebView } }
  private var server: RelayServer?
  private var installation: RelayInstallation?
  private let preferences = UserDefaults.standard
  private var background: Bool { preferences.bool(forKey: "KeepRunning") }
  private var quitting = false
  private let quitCheck = RelayQuitCheck()
  private var failed = false
  private var filePanel: NSSavePanel?
  private weak var panelOwner: WKWebView?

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
    window = makeWindow(title: "Relay")
    window.setFrameAutosaveName("Relay Workspace")
    fitWindowToScreens()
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

  private func makeWindow(title: String) -> NSWindow {
    let workspace = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1320, height: 820),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered, defer: false)
    // Keep both workspace pages alive when hidden. Pane windows are released in windowWillClose.
    workspace.isReleasedWhenClosed = false
    workspace.delegate = self
    workspace.collectionBehavior.insert(.fullScreenPrimary)
    workspace.contentMinSize = Self.minimumContentSize
    workspace.title = title
    workspace.center()
    return workspace
  }

  private func showWorkspace() {
    guard !failed && !quitting else { return }
    loadWorkspace(in: window, route: "#start")
  }

  private func loadWorkspace(in window: NSWindow, route: String) {
    let configuration = WKWebViewConfiguration()
    let handlers = window === self.window || window === secondWindow
      ? [Self.saveDraftMessage, Self.openPaneMessage] : [Self.closePaneMessage]
    for name in handlers {
      configuration.userContentController.addScriptMessageHandler(
        self, contentWorld: .page, name: name)
    }
    let view = WKWebView(frame: window.contentView!.bounds, configuration: configuration)
    view.navigationDelegate = self
    view.uiDelegate = self
    window.contentView = view
    window.makeFirstResponder(view)
    view.load(URLRequest(url: URL(string: route, relativeTo: RelayOrigin.url)!.absoluteURL))
  }

  @objc private func showSecondWindow() {
    guard !failed, !quitting, server?.ready == true, server?.running == true else { return }
    if let secondWindow {
      show(secondWindow)
      return
    }
    let other = makeWindow(title: "Relay — Second Window")
    secondWindow = other
    other.setFrame(window.frame.offsetBy(dx: 28, dy: -28), display: false)
    other.setFrameAutosaveName("Relay Second Workspace")
    fitWindowToScreens()
    loadWorkspace(in: other, route: "#personal")
    show(other)
  }

  private static func paneRoute(_ body: Any) -> String? {
    let uuid = #"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"#
    guard let request = body as? [String: String], request.count == 2,
      let space = request["space"], let tab = request["tab"],
      space.range(of: #"\A(today|coding|content|operations|custom-\#(uuid))\z"#, options: .regularExpression) != nil,
      tab.range(of: #"\A\#(uuid)\z"#, options: [.regularExpression, .caseInsensitive]) != nil
    else { return nil }
    return "#pane/\(space)/\(tab)"
  }

  private func showPane(_ route: String, from owner: NSWindow) {
    if let pane = paneWindows[route] {
      paneCloseChecks.removeValue(forKey: route)?.cancel()
      show(pane)
      return
    }
    let pane = makeWindow(title: "Relay — Pane")
    paneWindows[route] = pane
    pane.setFrame(owner.frame.offsetBy(dx: 28, dy: -28), display: false)
    pane.setFrameAutosaveName("Relay Pane " + route)
    fit(pane)
    loadWorkspace(in: pane, route: route)
    show(pane)
  }

  private func paneRoute(for owner: NSWindow) -> String? {
    paneWindows.first { $0.value === owner }?.key
  }

  private func workspaceRoute(for owner: NSWindow) -> String {
    paneRoute(for: owner) ?? (owner === window ? "#start" : "#personal")
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    guard let route = paneRoute(for: sender), let browser = sender.contentView as? WKWebView
    else { return true }
    guard !quitting, paneCloseChecks[route] == nil else { return false }
    let check = RelayQuitCheck()
    paneCloseChecks[route] = check
    check.check(browser) { [weak self, weak sender, weak browser] saved in
      guard let self else { return }
      paneCloseChecks.removeValue(forKey: route)
      guard !quitting, let sender, let browser, sender.contentView === browser else { return }
      if saved {
        sender.close()
      } else {
        let alert = NSAlert()
        alert.messageText = "This pane has unsaved changes"
        alert.informativeText = "Relay couldn’t confirm your changes were saved. Check your draft before closing."
        alert.beginSheetModal(for: sender)
      }
    }
    return false
  }

  func windowWillClose(_ notification: Notification) {
    guard let pane = notification.object as? NSWindow, let route = paneRoute(for: pane) else { return }
    paneCloseChecks.removeValue(forKey: route)?.cancel()
    // The tab may reopen before AppKit releases its previous window.
    pane.setFrameAutosaveName("")
    if let browser = pane.contentView as? WKWebView { detach(browser) }
    pane.contentView = nil
    paneWindows.removeValue(forKey: route)
  }

  private func trustsFrame(_ frame: WKFrameInfo, in view: WKWebView, pane: String? = nil) -> Bool {
    guard !failed, !quitting, let server, server.ready, server.running, !server.stopping,
      let owner = view.window, owner.contentView === view, owner.isVisible, RelayOrigin.accepts(view.url)
    else { return false }
    if let pane {
      guard owner === paneWindows[pane], view.url?.absoluteString == RelayOrigin.url.absoluteString + pane
      else { return false }
    } else if owner !== window && owner !== secondWindow {
      return false
    }
    let origin = frame.securityOrigin
    return RelayOrigin.acceptsFrame(
      frame.request.url, main: frame.isMainFrame, scheme: origin.protocol, host: origin.host,
      port: origin.port)
  }

  func webView(
    _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void
  ) {
    guard trustsFrame(frame, in: webView), !parameters.allowsDirectories,
      let window = webView.window, filePanel == nil, window.attachedSheet == nil
    else {
      completionHandler(nil)
      return
    }

    let panel = NSOpenPanel()
    panel.canChooseFiles = true
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.resolvesAliases = false
    filePanel = panel
    panelOwner = webView
    panel.beginSheetModal(for: window) { [weak self, weak webView, weak panel] response in
      guard let self, let panel, filePanel === panel else {
        completionHandler(nil)
        return
      }
      filePanel = nil
      defer { panelOwner = nil }
      guard response == .OK, let webView, panelOwner === webView,
        trustsFrame(frame, in: webView), !panel.urls.isEmpty,
        parameters.allowsMultipleSelection || panel.urls.count == 1,
        panel.urls.allSatisfy({ url in
          guard url.isFileURL,
            let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
          else { return false }
          return values.isRegularFile == true && values.isSymbolicLink == false
        })
      else {
        completionHandler(nil)
        return
      }
      completionHandler(panel.urls)
    }
  }

  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping @MainActor (Any?, String?) -> Void
  ) {
    if message.name == Self.openPaneMessage || message.name == Self.closePaneMessage {
      let closing = message.name == Self.closePaneMessage
      guard let view = message.webView, controller === view.configuration.userContentController,
        let route = Self.paneRoute(message.body), let owner = view.window,
        trustsFrame(message.frameInfo, in: view, pane: closing ? route : nil),
        !closing || (owner.attachedSheet == nil && paneCloseChecks[route] == nil)
      else {
        replyHandler(false, nil)
        return
      }
      // Acknowledgement accepts the request. Both close controls still wait for pending writes.
      replyHandler(true, nil)
      if closing {
        owner.performClose(nil)
      } else {
        showPane(route, from: owner)
      }
      return
    }
    guard message.name == Self.saveDraftMessage, let view = message.webView,
      controller === view.configuration.userContentController, trustsFrame(message.frameInfo, in: view)
    else {
      replyHandler(nil, "This page cannot export a draft.")
      return
    }
    guard let window = view.window, filePanel == nil, window.attachedSheet == nil else {
      replyHandler(nil, "Finish the open file dialog first.")
      return
    }
    guard let draft = RelayDraftExport(message.body) else {
      replyHandler(nil, "Use a .txt or .md filename and valid text up to 100,000 characters.")
      return
    }

    let panel = NSSavePanel()
    panel.title = "Export a Copy"
    panel.message = "Choose a new filename for this copy."
    panel.nameFieldStringValue = draft.name
    let ext = (draft.name as NSString).pathExtension.lowercased()
    panel.allowedContentTypes = [UTType(filenameExtension: ext, conformingTo: .text) ?? .plainText]
    panel.isExtensionHidden = false
    panel.delegate = self
    filePanel = panel
    panelOwner = view
    let frame = message.frameInfo
    panel.beginSheetModal(for: window) { [weak self, weak view, weak panel] response in
      guard let self, let panel, filePanel === panel else {
        replyHandler(nil, "The draft export was interrupted.")
        return
      }
      filePanel = nil
      defer { panelOwner = nil }
      guard let view, panelOwner === view, trustsFrame(frame, in: view) else {
        replyHandler(nil, "The workspace changed before saving the copy.")
        return
      }
      guard response == .OK else {
        replyHandler(false, nil)
        return
      }
      guard let destination = panel.url else {
        replyHandler(nil, "Choose a location for the draft copy.")
        return
      }
      do {
        try draft.writeNewCopy(to: destination)
        replyHandler(true, nil)
      } catch let error as CocoaError where error.code == .fileWriteFileExists {
        replyHandler(nil, "A file with that name already exists. Choose a new filename.")
      } catch {
        replyHandler(nil, "Could not save the draft copy. Choose a writable location and try again.")
      }
    }
  }

  func panel(_ sender: Any, validate url: URL) throws {
    if FileManager.default.fileExists(atPath: url.path) {
      throw NSError(
        domain: NSCocoaErrorDomain, code: CocoaError.fileWriteFileExists.rawValue,
        userInfo: [NSLocalizedDescriptionKey: "A file with that name already exists. Choose a new filename."])
    }
  }

  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    if webView === panelOwner {
      panelOwner = nil
      filePanel?.cancel(nil)
    }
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
      workspaceFailed(webView, "Check the Relay build and reopen the app.")
    }
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    if (error as? URLError)?.code != .cancelled {
      workspaceFailed(webView, "The workspace didn’t load. Check the Relay build and reopen the app.")
    }
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    workspaceFailed(webView, "WebKit closed the workspace. Reopen Relay to continue.")
  }

  private func detach(_ browser: WKWebView) {
    if browser === panelOwner {
      panelOwner = nil
      filePanel?.cancel(nil)
    }
    browser.navigationDelegate = nil
    browser.uiDelegate = nil
    browser.stopLoading()
    for name in [Self.saveDraftMessage, Self.openPaneMessage, Self.closePaneMessage] {
      browser.configuration.userContentController.removeScriptMessageHandler(
        forName: name, contentWorld: .page)
    }
  }

  private func workspaceFailed(_ browser: WKWebView, _ message: String) {
    guard !quitting, let owner = browser.window, browsers.contains(where: { $0 === browser })
    else { return }
    // A failed WebKit process must not bring down the other window.
    guard browsers.count > 1 else {
      fail(message)
      return
    }
    detach(browser)
    owner.contentView = NSTextField(labelWithString: "This workspace could not load.")
    let alert = NSAlert()
    alert.messageText = "This window is unavailable"
    alert.informativeText = message
    alert.addButton(withTitle: "Reload Window")
    alert.addButton(withTitle: "Close")
    alert.beginSheetModal(for: owner) { [weak self, weak owner] choice in
      guard let self, let owner, !quitting, server?.running == true else { return }
      if choice == .alertFirstButtonReturn {
        loadWorkspace(in: owner, route: workspaceRoute(for: owner))
      } else {
        owner.close()
      }
    }
  }

  private func serverExited() {
    quitCheck.cancel()
    for check in paneCloseChecks.values { check.cancel() }
    paneCloseChecks.removeAll()
    filePanel?.cancel(nil)
    for browser in browsers { detach(browser) }
    for owner in windows { owner.contentView = nil }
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

  func applicationDidChangeScreenParameters(_ notification: Notification) {
    fitWindowToScreens()
  }

  func windowDidExitFullScreen(_ notification: Notification) {
    fitWindowToScreens()
  }

  private func fitWindowToScreens() {
    for workspace in windows { fit(workspace) }
  }

  private func fit(_ window: NSWindow) {
    guard !window.styleMask.contains(.fullScreen),
      let main = NSScreen.main ?? NSScreen.screens.first
    else { return }
    let minimum = window.frameRect(
      forContentRect: NSRect(origin: .zero, size: Self.minimumContentSize)
    ).size
    let frame = Self.visibleWindowFrame(
      window.frame, on: NSScreen.screens.map(\.visibleFrame), fallback: main.visibleFrame,
      minimum: minimum)
    let content = window.contentRect(forFrameRect: frame).size
    window.contentMinSize = NSSize(
      width: min(Self.minimumContentSize.width, content.width),
      height: min(Self.minimumContentSize.height, content.height))
    if frame != window.frame { window.setFrame(frame, display: window.isVisible) }
  }

  private static func visibleWindowFrame(
    _ frame: NSRect, on screens: [NSRect], fallback: NSRect, minimum: NSSize
  ) -> NSRect {
    var bounds = fallback
    var overlap: CGFloat = 0
    for screen in screens {
      let intersection = frame.intersection(screen)
      guard !intersection.isEmpty else { continue }
      let area = intersection.width * intersection.height
      if area > overlap {
        overlap = area
        bounds = screen
      }
    }
    let width = min(max(frame.width, minimum.width), bounds.width)
    let height = min(max(frame.height, minimum.height), bounds.height)
    if overlap == 0 {
      return NSRect(x: bounds.midX - width / 2, y: bounds.midY - height / 2, width: width, height: height)
    }
    return NSRect(
      x: min(max(frame.minX, bounds.minX), bounds.maxX - width),
      y: min(max(frame.maxY - height, bounds.minY), bounds.maxY - height),
      width: width, height: height)
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    showWindow()
    return true
  }

  @objc private func showWindow() {
    guard !quitting, let window else { return }
    show(window)
  }

  private func show(_ window: NSWindow) {
    if !(window.contentView is WKWebView), window.attachedSheet == nil, server?.ready == true {
      loadWorkspace(in: window, route: workspaceRoute(for: window))
    }
    if window.isMiniaturized { window.deminiaturize(nil) }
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
    guard !quitting else { return .terminateLater }
    quitting = true
    filePanel?.cancel(nil)
    let active = browsers.filter { RelayOrigin.accepts($0.url) }
    if !active.isEmpty, !failed {
      quitCheck.check(active) { [weak self] saved in
        self?.finishQuit(saved: saved)
      }
    } else {
      finishQuit(saved: true)
    }
    return .terminateLater
  }

  private func finishQuit(saved: Bool) {
    guard quitting, let server, server.running else { return }
    if !saved {
      let alert = NSAlert()
      alert.messageText = "Some changes may be lost if you quit."
      alert.informativeText =
        "Relay couldn’t confirm that all local changes were saved. Stay open to check your work or save a copy."
      alert.addButton(withTitle: "Stay Open")
      alert.addButton(withTitle: "Quit Anyway").hasDestructiveAction = true
      let choice = alert.runModal()
      guard server.running else { return }
      if choice != .alertSecondButtonReturn {
        quitting = false
        NSApp.reply(toApplicationShouldTerminate: false)
        NSApp.unhide(nil)
        for workspace in windows where !workspace.isVisible { show(workspace) }
        return
      }
    }
    for browser in browsers { browser.stopLoading() }
    for workspace in windows { workspace.orderOut(nil) }
    server.stop()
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
    let view = NSMenu(title: "View")
    bar.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = view
    let fullScreen = view.addItem(
      withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
    fullScreen.keyEquivalentModifierMask = [.control, .command]
    let windows = NSMenu(title: "Window")
    bar.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = windows
    windows.addItem(withTitle: "Show Relay", action: #selector(showWindow), keyEquivalent: "0")
      .target = self
    let second = windows.addItem(
      withTitle: "Show Second Window", action: #selector(showSecondWindow), keyEquivalent: "n")
    second.keyEquivalentModifierMask = [.command, .shift]
    second.target = self
    windows.addItem(
      withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    windows.addItem(
      withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
    windows.addItem(
      withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    NSApp.mainMenu = bar
    NSApp.windowsMenu = windows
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
