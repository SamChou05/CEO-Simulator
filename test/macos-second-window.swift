// Appended to a temporary copy of Relay.swift so the fixture can drive the
// private menu without enabling test commands in the shipping application.
@MainActor private let testStore = WKWebsiteDataStore.nonPersistent()

@MainActor private func configureTestPage(_ configuration: WKWebViewConfiguration) {
  configuration.websiteDataStore = testStore
  configuration.userContentController.addUserScript(WKUserScript(
    source: "window.initialRelayURL = location.href", injectionTime: .atDocumentStart,
    forMainFrameOnly: true))
}

extension Relay {
  fileprivate func exerciseMenu() async throws {
    installMenu()
    window = makeWindow(title: "Test workspace")
    let files = try RelayInstallation(bundle: Bundle(path: CommandLine.arguments[1])!)
    let child = try RelayServer(installation: files, cli: nil)
    server = child
    defer {
      for browser in browsers { detach(browser) }
      child.stop()
    }
    try child.start(onReady: {}, onExit: {})
    for _ in 0..<200 where !child.ready {
      try await Task.sleep(nanoseconds: 50_000_000)
    }
    precondition(child.ready && RelayOrigin.port != 14321)
    showWorkspace()
    let primary = browsers[0]
    let menu = NSApp.windowsMenu!
    let index = menu.indexOfItem(withTitle: "Show Second Window")
    let item = menu.item(at: index)!
    precondition(item.keyEquivalent == "n" && item.keyEquivalentModifierMask == [.command, .shift])
    menu.performActionForItem(at: index)
    precondition(windows.count == 2 && browsers.count == 2)
    let secondary = browsers[1]
    precondition(primary !== secondary && secondary.window === secondWindow)
    for browser in browsers {
      for _ in 0..<150 where browser.isLoading || browser.url == nil {
        try await Task.sleep(nanoseconds: 50_000_000)
      }
      precondition(RelayOrigin.accepts(browser.url))
    }
    _ = try await secondary.evaluateJavaScript("""
      window.unsavedParagraph = 'Draft in window two'
      localStorage.setItem('shared-window-test', 'visible')
      """)
    secondWindow?.close()
    menu.performActionForItem(at: index)
    precondition(browsers.count == 2 && browsers[0] === primary && browsers[1] === secondary)
    let preserved = try await secondary.evaluateJavaScript("window.unsavedParagraph") as? String
    let shared = try await primary.evaluateJavaScript("localStorage.getItem('shared-window-test')") as? String
    precondition(preserved == "Draft in window two" && shared == "visible")
    panelOwner = secondary
    webView(primary, didStartProvisionalNavigation: nil)
    precondition(panelOwner === secondary)
    webView(secondary, didStartProvisionalNavigation: nil)
    precondition(panelOwner == nil)
    print("Second window retained its page and shared storage.")
    try await exercisePanes(primary, secondary)
  }

  private func exercisePanes(_ primary: WKWebView, _ secondary: WKWebView) async throws {
    let tab = UUID().uuidString.lowercased()
    let otherTab = UUID().uuidString.lowercased()
    let custom = "custom-" + UUID().uuidString.lowercased()
    let route = "#pane/today/\(tab)"
    let otherRoute = "#pane/\(custom)/\(otherTab)"
    func request(_ source: WKWebView, _ body: [String: Any], expect: Bool) async throws {
      let reply = try await source.callAsyncJavaScript(
        "return await window.webkit.messageHandlers.openPane.postMessage(body)",
        arguments: ["body": body], in: nil, contentWorld: .page)
      precondition(reply as? Bool == expect, "Unexpected reply for \(body)")
    }
    func waitForPane(_ route: String) async throws -> WKWebView {
      let pane = paneWindows[route]!
      let view = pane.contentView as! WKWebView
      for _ in 0..<150 where view.isLoading || view.url == nil {
        try await Task.sleep(nanoseconds: 50_000_000)
      }
      let initial = try await view.evaluateJavaScript("window.initialRelayURL") as? String
      precondition(initial == RelayOrigin.url.absoluteString + route)
      let isolated = try await view.evaluateJavaScript("""
        !window.webkit?.messageHandlers?.openPane && !window.webkit?.messageHandlers?.saveDraft &&
          !!window.webkit?.messageHandlers?.closePane &&
          localStorage.getItem('shared-window-test') === 'visible'
        """)
      precondition(isolated as? Bool == true)
      return view
    }
    let valid = ["space": "today", "tab": tab]
    let canClose = try await secondary.evaluateJavaScript("!!window.webkit.messageHandlers.closePane")
    precondition(canClose as? Bool == false)
    // The primary is loaded but has never been shown.
    try await request(primary, valid, expect: false)
    let nested = try await secondary.callAsyncJavaScript("""
      const frame = document.body.appendChild(document.createElement('iframe'))
      try { return await frame.contentWindow.webkit.messageHandlers.openPane.postMessage(body) }
      finally { frame.remove() }
      """, arguments: ["body": valid], in: nil, contentWorld: .page)
    precondition(nested as? Bool == false)
    for invalid: [String: Any] in [
      ["space": "unknown", "tab": tab], ["space": "custom-" + tab + "/..", "tab": tab],
      ["space": "today", "tab": tab + "\n"], ["space": "today", "tab": "https://example.com"],
      ["space": "today", "tab": "00000000-0000-1000-8000-000000000000"],
      ["space": "today", "tab": "00000000-0000-4000-0000-000000000000"],
      ["space": "today", "tab": tab, "url": "https://example.com"],
      ["space": "today"], ["space": "today", "tab": 3],
    ] {
      try await request(secondary, invalid, expect: false)
    }
    precondition(windows.count == 2)
    try await request(secondary, valid, expect: true)
    weak var released: WKWebView?
    do {
      let view = try await waitForPane(route)
      released = view
      let pane = paneWindows[route]!
      _ = try await view.evaluateJavaScript("""
        window.pendingDraft = 'Unfinished edits'
        window.addEventListener('relay:can-quit', event => {
          if (window.pendingDraft) event.preventDefault()
        })
        """)
      window.makeKeyAndOrderFront(nil)
      try await request(primary, valid, expect: true)
      precondition(windows.count == 3 && paneWindows[route]?.contentView === view)
      try await request(primary, ["space": custom, "tab": otherTab], expect: true)
      let other = try await waitForPane(otherRoute)
      precondition(browsers.count == 4 && view !== other && secondWindow?.contentView === secondary)
      precondition(!pane.frameAutosaveName.isEmpty && pane.frameAutosaveName != other.window?.frameAutosaveName)
      let denied = try await view.callAsyncJavaScript("""
        const close = window.webkit.messageHandlers.closePane
        if (await close.postMessage(other) || await close.postMessage({...body, extra:true})) return false
        const frame = document.body.appendChild(document.createElement('iframe'))
        try { return await frame.contentWindow.webkit.messageHandlers.closePane.postMessage(body) === false }
        finally { frame.remove() }
        """, arguments: ["body": valid, "other": ["space": custom, "tab": otherTab]],
        in: nil, contentWorld: .page)
      precondition(denied as? Bool == true && paneCloseChecks.isEmpty && paneWindows.count == 2)
      // A page that navigated elsewhere on the same origin no longer owns this route.
      _ = try await view.evaluateJavaScript("history.replaceState(null, '', '#start')")
      let stale = try await view.callAsyncJavaScript(
        "return await window.webkit.messageHandlers.closePane.postMessage(body)",
        arguments: ["body": valid], in: nil, contentWorld: .page)
      precondition(stale as? Bool == false)
      _ = try await view.callAsyncJavaScript("history.replaceState(null, '', route)",
        arguments: ["route": route], in: nil, contentWorld: .page)
      let clear = await withCheckedContinuation { continuation in
        quitCheck.check(browsers, timeout: 0.3) { continuation.resume(returning: $0) }
      }
      precondition(!clear, "The open pane must veto a quit while writing")
      let accepted = try await view.callAsyncJavaScript(
        "return await window.webkit.messageHandlers.closePane.postMessage(body)",
        arguments: ["body": valid], in: nil, contentWorld: .page)
      precondition(accepted as? Bool == true)
      for _ in 0..<100 where pane.attachedSheet == nil {
        try await Task.sleep(nanoseconds: 50_000_000)
      }
      precondition(pane.contentView === view && paneCloseChecks[route] == nil)
      let pending = try await view.evaluateJavaScript("window.pendingDraft") as? String
      precondition(pending == "Unfinished edits")
      pane.endSheet(pane.attachedSheet!)
      for _ in 0..<50 where pane.attachedSheet != nil {
        try await Task.sleep(nanoseconds: 50_000_000)
      }
      pane.performClose(nil)
      try await Task.sleep(nanoseconds: 240_000_000)
      precondition(paneCloseChecks[route] != nil && pane.contentView === view)
      _ = try await view.evaluateJavaScript("""
        localStorage.setItem('persisted-draft', window.pendingDraft)
        window.pendingDraft = null
        """)
      for _ in 0..<100 where paneWindows[route] != nil {
        try await Task.sleep(nanoseconds: 50_000_000)
      }
      precondition(pane.contentView == nil && windows.count == 3 && browsers.count == 3)
    }
    for _ in 0..<50 where released != nil {
      try await Task.sleep(nanoseconds: 50_000_000)
    }
    precondition(released == nil)
    try await request(secondary, valid, expect: true)
    let reopened = try await waitForPane(route)
    let draft = try await reopened.evaluateJavaScript("localStorage.getItem('persisted-draft')")
    precondition(draft as? String == "Unfinished edits")
    print("Pane windows validated routes, reused tabs, waited for writes and released closed pages.")
  }
}

@main @MainActor
struct WindowCheck {
  static func main() {
    NSApplication.shared.setActivationPolicy(.prohibited)
    precondition(NSApp.activationPolicy() == .prohibited)
    Task { @MainActor in
      do {
        try await Relay().exerciseMenu()
        exit(0)
      } catch {
        FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
        exit(1)
      }
    }
    NSApp.run()
  }
}
