// Appended to the disposable app delegate alongside PanePage from macos-panes.swift.
private let paneMessage = "textarea[aria-label='Message']"
private let unfinished = "Do not send.\n  Draft in the other tab — café ☕️  "
@MainActor private let probeStore = WKWebsiteDataStore(forIdentifier: UUID(uuidString: CommandLine.arguments[1])!)

private func probeFailure(_ message: String) -> Never {
  FileHandle.standardError.write(Data((message + "\n").utf8))
  exit(1)
}

@MainActor private func probeAlert(_ alert: NSAlert) -> NSApplication.ModalResponse {
  probeFailure(alert.messageText + " " + alert.informativeText)
}

@MainActor private func configureProbe(_ configuration: WKWebViewConfiguration) {
  configuration.websiteDataStore = probeStore
  configuration.userContentController.addUserScript(WKUserScript(source: """
    const originalFetch = window.fetch;
    window.assistAttempts = 0;
    window.fetch = function(input, ...args) {
      const url = new URL(input.url || input, location.href);
      if (url.origin !== location.origin || url.pathname.endsWith('-assist')) {
        window.assistAttempts++;
        return Promise.reject(new Error('Offline restart test'));
      }
      return originalFetch.call(window, input, ...args);
    };
    """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
}

extension Relay {
  func applicationWillTerminate(_ notification: Notification) {
    guard quitting, server?.stopping == true, server?.running == false else {
      probeFailure("The app did not finish stopping its child server.")
    }
    print("Relay server exited during normal quit")
  }

  // Keep the shipping startup path intact except when removing the isolated data store.
  fileprivate func startProbe() -> Bool {
    let args = CommandLine.arguments
    guard args.count == 4, let id = UUID(uuidString: args[1]), RelayOrigin.port != 14321,
      ["write", "read", "cleanup"].contains(args[2])
    else { probeFailure("A private origin, WebKit store and restart phase are required.") }
    let cleanup = args[2] == "cleanup"
    Task {
      do {
        if cleanup {
          let config = WKWebViewConfiguration()
          config.websiteDataStore = .nonPersistent()
          let initializer = WKWebView(frame: .zero, configuration: config)
          defer { withExtendedLifetime(initializer) {} }
          try await WKWebsiteDataStore.remove(forIdentifier: id)
          exit(0)
        }
        for _ in 0..<250 where browsers.isEmpty { try await Task.sleep(nanoseconds: 80_000_000) }
        guard let view = window.contentView as? WKWebView, server?.ready == true else {
          throw PaneFailure("The app did not start its private server and open the workspace.")
        }
        let today = PanePage(view: view)
        if args[2] == "write" {
          try await writeBeforeQuit(today)
        } else {
          try await readAfterRestart(today, route: args[3])
        }
        guard paneWindows.count == 1, paneWindows.values.first?.isVisible == true,
          browsers.count == 2 else { throw PaneFailure("Expected the detached window to remain open at quit.") }
        // Send the menu action from AppKit's run loop. Calling terminate directly
        // from a MainActor task would block the server's dispatch-to-main callback.
        NSApp.perform(#selector(NSApplication.terminate(_:)), with: nil, afterDelay: 0)
      } catch {
        print("window visibility: \(windows.map(\.isVisible)); pane routes: \(Array(paneWindows.keys))")
        if let view = browsers.first {
          print("Page: \((try? await view.evaluateJavaScript("document.body.innerText.slice(0, 800)")) ?? "unavailable")")
        }
        probeFailure(error.localizedDescription)
      }
    }
    return cleanup
  }

  private func checkOffline() async throws {
    for view in browsers {
      try await PanePage(view: view).wait("no assistant calls", "return window.assistAttempts === 0")
    }
  }

  private func writeBeforeQuit(_ today: PanePage) async throws {
    try await today.wait("a fresh Today workspace", """
      return document.querySelector(selector)?.value === '' &&
        document.querySelector('.relay-meta')?.textContent.includes('Chats stay')
      """, ["selector": composer])
    try await today.edit(composer, draft)
    try await today.click("Open panes")
    try await today.click("Split right")
    try await today.edit(paneMessage, unfinished)
    try await today.click("Open tab", in: right)
    try await today.click("Document", in: right + " .pane-action-list")
    try await today.edit(documentField, initial)
    try await today.saved()
    let tab = try await today.view.callAsyncJavaScript("""
      return document.querySelector(scope + ' [role=tab][aria-selected=true]')?.id.slice('pane-tab-'.length)
      """, arguments: ["scope": right], in: nil, contentWorld: .page) as? String
    guard let tab, UUID(uuidString: tab) != nil else { throw PaneFailure("Missing document tab ID.") }
    let route = "#pane/today/" + tab
    let detached = try await popDocument(from: today, route: route, text: initial)
    try await checkOffline()
    // No save wait or close after this edit. The native quit guard must protect it.
    try await detached.edit(documentField, revision)
    print("Quitting with detached \(route)")
  }

  private func readAfterRestart(_ today: PanePage, route: String) async throws {
    try await today.wait("the saved split and original active Document tab without navigation", """
      const tab = document.querySelector(scope + ' [role=tab][aria-selected=true]')
      return document.querySelectorAll('[data-frame-pane]').length === 2 &&
        tab?.id === 'pane-tab-' + route.split('/').pop()
      """, ["scope": right, "route": route])
    try await today.expectDocument(revision)
    try await today.wait("a blank Today composer with the unsent message offered for recovery", """
      const field = document.querySelector(selector)
      return !!field?.getClientRects().length && field.value === '' &&
        document.querySelectorAll('.continue-working > button[aria-label^="Message · "]').length === 1
      """, ["selector": composer])
    print("Automatic launch: web views = \(browsers.count), detached windows = \(paneWindows.count)")
    let label = try await today.view.evaluateJavaScript("""
      document.querySelector('.continue-working > button[aria-label^="Message · "]').getAttribute('aria-label')
      """) as? String
    guard let label else { throw PaneFailure("Missing message recovery button.") }
    try await today.click(label, in: ".continue-working")
    try await today.wait("the exact unsent Today message", """
      return document.querySelector(selector)?.value === text
      """, ["selector": composer, "text": draft])
    try await today.click("Chat", in: right)
    try await today.wait("the exact unsent pane chat", """
      const field = document.querySelector(selector)
      return !!field?.getClientRects().length && field.value === text
      """, ["selector": paneMessage, "text": unfinished])
    try await today.click("Document", in: right)
    try await today.expectDocument(revision)
    _ = try await popDocument(from: today, route: route, text: revision)
    try await checkOffline()
    print("Verified both unsent chats and the edited document in its original popout route")
  }
}
