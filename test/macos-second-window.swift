// Appended to a temporary copy of Relay.swift so the fixture can drive the
// private menu without enabling test commands in the shipping application.
@MainActor private let testStore = WKWebsiteDataStore.nonPersistent()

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
  }
}

@main @MainActor
struct WindowCheck {
  static func main() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    precondition(NSApp.activationPolicy() == .prohibited)
    try await Relay().exerciseMenu()
  }
}
