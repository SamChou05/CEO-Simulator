import AppKit
import WebKit

// AppKit can terminate a WKWebView without sending the page a beforeunload
// event. Check the same pending writes before tearing down the local server.
@MainActor
final class RelayQuitCheck: NSObject {
  private weak var view: WKWebView?
  private var timer: Timer?
  private var deadline: TimeInterval = 0
  private var checking = false
  private var completion: (@MainActor (Bool) -> Void)?

  func check(
    _ view: WKWebView, timeout: TimeInterval = 3,
    completion: @escaping @MainActor (Bool) -> Void
  ) {
    guard timer == nil else { return }
    self.view = view
    self.completion = completion
    deadline = ProcessInfo.processInfo.systemUptime + timeout
    // terminateLater runs a modal run loop. The deadline also covers an
    // unresponsive web process, independently of the JavaScript callback.
    let tick = Timer(timeInterval: 0.08, target: self, selector: #selector(poll), userInfo: nil, repeats: true)
    timer = tick
    RunLoop.main.add(tick, forMode: .common)
    RunLoop.main.add(tick, forMode: .modalPanel)
    poll()
  }

  @objc private func poll() {
    guard let timer else { return }
    guard let view, ProcessInfo.processInfo.systemUptime < deadline else {
      finish(false)
      return
    }
    guard !checking else { return }
    checking = true
    view.evaluateJavaScript("window.dispatchEvent(new Event('relay:can-quit', {cancelable: true}))") {
      [weak self] value, error in
      guard let self, self.timer === timer else { return }
      self.checking = false
      guard error == nil, let saved = value as? Bool else {
        self.finish(false)
        return
      }
      if saved { self.finish(true) }
    }
  }

  func cancel() {
    timer?.invalidate()
    timer = nil
    checking = false
    completion = nil
  }

  private func finish(_ saved: Bool) {
    let done = completion
    cancel()
    done?(saved)
  }
}
