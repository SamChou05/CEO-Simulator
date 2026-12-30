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
  private let browsers: [WKWebView]
  private let timeout: TimeInterval
  private let beforeCheck: @MainActor () -> Void
  private(set) var outcome: Outcome?

  init(browsers: [WKWebView], timeout: TimeInterval, beforeCheck: @escaping @MainActor () -> Void) {
    self.browsers = browsers
    self.timeout = timeout
    self.beforeCheck = beforeCheck
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    let started = ProcessInfo.processInfo.systemUptime
    beforeCheck()
    let complete: @MainActor (Bool) -> Void = { [self] safeToQuit in
      outcome = Outcome(
        safeToQuit: safeToQuit, elapsed: ProcessInfo.processInfo.systemUptime - started,
        usedModalLoop: RunLoop.current.currentMode == .modalPanel)
      // Let the test inspect the result and reload the page without exiting.
      sender.reply(toApplicationShouldTerminate: false)
    }
    if browsers.count == 1 {
      check.check(browsers[0], timeout: timeout, completion: complete)
    } else {
      check.check(browsers, timeout: timeout, completion: complete)
    }
    return .terminateLater
  }
}

@MainActor
private func nativeQuit(
  _ browsers: [WKWebView], timeout: TimeInterval = 3, beforeCheck: @escaping @MainActor () -> Void = {}
) throws -> QuitDelegate.Outcome {
  let delegate = QuitDelegate(browsers: browsers, timeout: timeout, beforeCheck: beforeCheck)
  NSApp.delegate = delegate
  defer { NSApp.delegate = nil }
  NSApp.terminate(nil)
  guard let result = delegate.outcome, result.usedModalLoop else {
    throw CheckFailed("AppKit did not deliver the quit result in its modal run loop.")
  }
  return result
}

@MainActor
private func waitForPage(
  _ browser: WKWebView, _ label: String, _ script: String, _ arguments: [String: Any] = [:]
) async throws {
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
    try await waitForPage(browser, label, script, arguments)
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
    try nativeQuit([browser], timeout: timeout) {
      if releaseSave { browser.evaluateJavaScript("window.quitFixture.release()") }
    }
  }
}

@MainActor
private func offscreenWindow(_ browser: WKWebView) -> NSWindow {
  let window = NSWindow(contentRect: browser.frame, styleMask: [.titled], backing: .buffered, defer: false)
  window.contentView = browser
  return window
}

@MainActor
private struct QuitProbe {
  let browser: WKWebView
  let window: NSWindow

  init(blockParity parity: Int) {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    browser = WKWebView(frame: NSRect(x: 0, y: 0, width: 340, height: 240), configuration: config)
    window = offscreenWindow(browser)
    browser.loadHTMLString("""
      <script>
        window.quitPolls = 0;
        window.addEventListener('relay:can-quit', (event) => {
          const round = ++window.quitPolls;
          if (round < 5 && round % 2 === \(parity)) event.preventDefault();
        });
      </script>
      """, baseURL: nil)
  }

  func ready() async throws {
    try await waitForPage(browser, "loading the quit probe", "return window.quitPolls === 0;")
  }

  func pollCount() async throws -> Int? {
    try await browser.evaluateJavaScript("window.quitPolls") as? Int
  }
}

// Keep evaluations unresolved until the test explicitly delivers a late reply.
@MainActor
private final class StalledQuitView: WKWebView {
  private var replies: [@MainActor @Sendable (Any?, Error?) -> Void] = []

  override func evaluateJavaScript(
    _ javaScriptString: String,
    completionHandler: (@MainActor @Sendable (Any?, Error?) -> Void)? = nil
  ) {
    if let completionHandler { replies.append(completionHandler) }
  }

  func reply(_ saved: Bool) -> Bool {
    guard !replies.isEmpty else { return false }
    replies.removeFirst()(saved, nil)
    return true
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

      // Attach the offscreen windows before sending AppKit its first quit request.
      let first = QuitProbe(blockParity: 0)
      let second = QuitProbe(blockParity: 1)
      try await first.ready()
      try await second.ready()
      let windows = [first.browser, second.browser]
      let together = try nativeQuit(windows)
      guard together.safeToQuit,
        try await first.pollCount() == 5, try await second.pollCount() == 5
      else { throw CheckFailed("Expected both windows to clear in the same round, got \(together).") }
      print("Verified independently clearing windows must both clear in the same quit round")

      let stalled = StalledQuitView(frame: NSRect(x: 0, y: 0, width: 340, height: 240))
      let stalledWindow = offscreenWindow(stalled)
      let stalledOutcome = try nativeQuit([stalled, first.browser], timeout: 0.5)
      guard !stalledOutcome.safeToQuit, stalledOutcome.elapsed >= 0.45, stalledOutcome.elapsed < 3,
        try await first.pollCount() == 6, stalled.reply(true)
      else { throw CheckFailed("Expected a bounded quit with one stalled window, got \(stalledOutcome).") }
      print("Verified a stalled window cannot block the native quit timeout or the peer evaluation")

      let reused = RelayQuitCheck()
      var abandonedCompletion = false
      reused.check([stalled, first.browser]) { _ in abandonedCompletion = true }
      reused.cancel()
      var sentReplies = false
      let timedOut = await withCheckedContinuation { continuation in
        reused.check([stalled], timeout: 0.5) { saved in continuation.resume(returning: !saved) }
        sentReplies = stalled.reply(true) && stalled.reply(false)
      }
      guard sentReplies, timedOut, !abandonedCompletion else {
        throw CheckFailed("A reply from a cancelled quit check affected the next attempt.")
      }
      let reusedSuccessfully = await withCheckedContinuation { continuation in
        reused.check(windows) { saved in continuation.resume(returning: saved) }
      }
      guard reusedSuccessfully else { throw CheckFailed("Could not reuse the cancelled quit checker.") }
      print("Verified cancellation, late replies and successful reuse of the quit checker")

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

      withExtendedLifetime((first.window, second.window, stalledWindow)) {}
    } catch {
      FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
      exit(1)
    }
  }
}
