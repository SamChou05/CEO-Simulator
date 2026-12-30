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
      ["write", "abrupt", "read", "recovered", "cleanup"].contains(args[2])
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
        try await runScenario(today, phase: args[2], route: args[3])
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

}
