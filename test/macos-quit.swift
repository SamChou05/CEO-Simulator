import AppKit
import WebKit

private let composer = "textarea[aria-label='Message Relay']"
private let savedDraft = "  Check café hours ☕️\nConfirm the handoff.  "
private let volatileDraft = "This unsent edit could not be saved."

private struct CheckFailed: LocalizedError {
  let errorDescription: String?

  init(_ description: String) { errorDescription = description }
}

@MainActor
private final class QuitDelegate: NSObject, NSApplicationDelegate {
  struct Outcome {
    let safeToQuit: Bool
    let elapsed: TimeInterval
    let usedModalLoop: Bool
  }

  private let check = RelayQuitCheck()
  private let browser: WKWebView
  private let timeout: TimeInterval
  private let releaseSave: Bool
  private(set) var outcome: Outcome?

  init(browser: WKWebView, timeout: TimeInterval, releaseSave: Bool) {
    self.browser = browser
    self.timeout = timeout
    self.releaseSave = releaseSave
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    let started = ProcessInfo.processInfo.systemUptime
    if releaseSave {
      browser.evaluateJavaScript("window.quitFixture.release()")
    }
    check.check(browser, timeout: timeout) { [self] safeToQuit in
      outcome = Outcome(
        safeToQuit: safeToQuit, elapsed: ProcessInfo.processInfo.systemUptime - started,
        usedModalLoop: RunLoop.current.currentMode == .modalPanel)
      // Let the test inspect the result and reload the page without exiting.
      sender.reply(toApplicationShouldTerminate: false)
    }
    return .terminateLater
  }
}

@MainActor
private struct QuitPage {
  let browser: WKWebView

  init(origin: URL) {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.userContentController.addUserScript(WKUserScript(source: """
      (() => {
        const fixture = window.quitFixture = { mode: 'idle', opens: 0, commits: 0, providerRequests: 0 };
        const fetch = window.fetch.bind(window);
        window.fetch = (input, options) => {
          if (new URL(input instanceof Request ? input.url : input, location.href).pathname === '/api/desks/routine-assist') {
            fixture.providerRequests++;
            return Promise.reject(new Error('Unexpected request to generate a chat reply.'));
          }
          return fetch(input, options);
        };
        const open = IDBFactory.prototype.open;
        IDBFactory.prototype.open = function(...args) {
          if (args[0] !== 'relay-chat' || fixture.mode === 'idle') return open.apply(this, args);
          fixture.opens++;
          if (fixture.mode === 'fail') throw new DOMException('Injected save failure.', 'QuotaExceededError');
          const request = open.apply(this, args);
          const gate = new Promise(resolve => fixture.release = resolve);
          const wrapped = {
            get result() { return request.result; },
            get error() { return request.error; },
            get transaction() { return request.transaction; },
          };
          for (const event of ['blocked', 'error', 'upgradeneeded']) {
            request.addEventListener(event, (e) => wrapped['on' + event]?.(e));
          }
          request.onsuccess = (e) => {
            gate.then(() => setTimeout(() => wrapped.onsuccess?.(e), 350));
          };
          return wrapped;
        };
        const transaction = IDBDatabase.prototype.transaction;
        IDBDatabase.prototype.transaction = function(...args) {
          const tx = transaction.apply(this, args);
          if (this.name === 'relay-chat' && tx.mode === 'readwrite') {
            tx.addEventListener('complete', () => fixture.commits++);
          }
          return tx;
        };
      })();
      """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    browser = WKWebView(frame: NSRect(x: 0, y: 0, width: 1320, height: 820), configuration: config)
    browser.load(URLRequest(url: URL(string: "/#start", relativeTo: origin)!.absoluteURL))
  }

  func wait(_ label: String, _ script: String, _ arguments: [String: Any] = [:]) async throws {
    var lastError: Error?
    for _ in 0..<120 {
      do {
        if try await browser.callAsyncJavaScript(script, arguments: arguments, in: nil,
          contentWorld: .page) as? Bool == true { return }
      } catch {
        lastError = error
      }
      try await Task.sleep(for: .milliseconds(100))
    }
    throw CheckFailed("Failed \(label)" + (lastError.map { ": " + $0.localizedDescription } ?? ""))
  }

  func edit(_ message: String, mode: String) async throws {
    try await wait("loading the production chat composer", """
      return document.querySelector(selector)?.value === '' &&
        document.querySelector('.relay-meta')?.textContent.includes('Chats stay in this browser.');
      """, ["selector": composer])
    try await wait("intercepting the composer’s first save", """
      const fixture = window.quitFixture;
      if (fixture.mode === 'idle') {
        fixture.mode = mode;
        const field = document.querySelector(selector);
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, message);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return fixture.opens === 1 && fixture.commits === 0 && fixture.providerRequests === 0;
      """, ["selector": composer, "message": message, "mode": mode])
  }

  func attemptQuit(timeout: TimeInterval, releaseSave: Bool) throws -> QuitDelegate.Outcome {
    let delegate = QuitDelegate(browser: browser, timeout: timeout, releaseSave: releaseSave)
    NSApp.delegate = delegate
    defer { NSApp.delegate = nil }
    NSApp.terminate(nil)
    guard let result = delegate.outcome, result.usedModalLoop else {
      throw CheckFailed("AppKit did not deliver the quit result in its modal run loop.")
    }
    return result
  }
}

@main @MainActor
struct QuitSmoke {
  static func main() async {
    do {
      let args = CommandLine.arguments
      guard args.count == 2, let origin = URL(string: args[1]), origin.scheme == "http",
        origin.host == "127.0.0.1", let port = origin.port, port != 14321
      else { throw CheckFailed("Expected a disposable Relay origin.") }
      NSApplication.shared.setActivationPolicy(.prohibited)
      guard NSApp.activationPolicy() == .prohibited else {
        throw CheckFailed("Expected an offscreen AppKit application.")
      }

      let delayed = QuitPage(origin: origin)
      try await delayed.edit(savedDraft, mode: "delay")
      let success = try delayed.attemptQuit(timeout: 3, releaseSave: true)
      guard success.safeToQuit, success.elapsed >= 0.35, success.elapsed < 3.5 else {
        throw CheckFailed("Expected the quit check to wait for a durable write, got \(success).")
      }
      let committed = try await delayed.browser.evaluateJavaScript("""
        window.quitFixture.commits === 1 && window.quitFixture.providerRequests === 0
        """) as? Bool
      guard committed == true else { throw CheckFailed("Quit was approved before the draft was saved.") }
      delayed.browser.reload()
      try await delayed.wait("recovering the exact draft after reload", """
        return window.quitFixture.mode === 'idle' && window.quitFixture.providerRequests === 0 &&
          document.querySelector(selector)?.value === message;
        """, ["selector": composer, "message": savedDraft])
      print("Verified AppKit waited for the save and the draft reopened after reload")

      let failed = QuitPage(origin: origin)
      try await failed.edit(volatileDraft, mode: "fail")
      let failure = try failed.attemptQuit(timeout: 1, releaseSave: false)
      guard !failure.safeToQuit, failure.elapsed >= 0.95, failure.elapsed < 3 else {
        throw CheckFailed("Expected a bounded timeout for the failed write, got \(failure).")
      }
      try await failed.wait("retaining the failed save in the open page", """
        return window.quitFixture.commits === 0 && window.quitFixture.providerRequests === 0 &&
          document.querySelector(selector)?.value === message &&
          document.querySelector('.relay-meta')?.textContent.includes('Only in this tab.');
        """, ["selector": composer, "message": volatileDraft])
      print("Verified AppKit requested confirmation after the failed save timed out")
    } catch {
      FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
      exit(1)
    }
  }
}
