import AppKit
import WebKit

// AppKit can terminate a WKWebView without sending the page a beforeunload
// event. Check the same pending writes before tearing down the local server.
@MainActor
final class RelayQuitCheck: NSObject {
  private struct Participant {
    weak var view: WKWebView?
  }

  private struct Round {
    var remaining: Int
    var clear = true
  }

  private var participants: [Participant] = []
  private var timer: Timer?
  private var deadline: TimeInterval = 0
  private var round: Round?
  private var completion: (@MainActor (Bool) -> Void)?

  func check(
    _ view: WKWebView, timeout: TimeInterval = 3,
    completion: @escaping @MainActor (Bool) -> Void
  ) {
    check([view], timeout: timeout, completion: completion)
  }

  func check(
    _ views: [WKWebView], timeout: TimeInterval = 3,
    completion: @escaping @MainActor (Bool) -> Void
  ) {
    guard timer == nil else { return }
    var seen = Set<ObjectIdentifier>()
    participants = views.compactMap { view in
      seen.insert(ObjectIdentifier(view)).inserted ? Participant(view: view) : nil
    }
    self.completion = completion
    deadline = ProcessInfo.processInfo.systemUptime + timeout
    // terminateLater runs a modal run loop. The deadline also covers an
    // unresponsive web process, independently of the JavaScript callback.
    let tick = Timer(timeInterval: 0.08, target: self, selector: #selector(poll), userInfo: nil, repeats: true)
    timer = tick
    RunLoop.main.add(tick, forMode: .common)
    RunLoop.main.add(tick, forMode: .modalPanel)
    if !participants.isEmpty { poll() }
  }

  @objc private func poll() {
    guard let timer else { return }
    guard ProcessInfo.processInfo.systemUptime < deadline else {
      finish(false)
      return
    }
    guard round == nil else { return }
    let views = participants.compactMap(\.view)
    guard views.count == participants.count else {
      finish(false)
      return
    }
    guard !views.isEmpty else {
      finish(true)
      return
    }
    round = Round(remaining: views.count)
    for view in views {
      guard self.timer === timer else { return }
      view.evaluateJavaScript("window.dispatchEvent(new Event('relay:can-quit', {cancelable: true}))") {
        [weak self] value, error in
        guard let self, self.timer === timer, var round = self.round else { return }
        guard ProcessInfo.processInfo.systemUptime < deadline,
          error == nil, let saved = value as? Bool
        else {
          self.finish(false)
          return
        }
        round.clear = round.clear && saved
        round.remaining -= 1
        if round.remaining == 0 {
          self.round = nil
          if round.clear { self.finish(true) }
        } else {
          self.round = round
        }
      }
    }
  }

  func cancel() {
    timer?.invalidate()
    timer = nil
    participants = []
    round = nil
    completion = nil
  }

  private func finish(_ saved: Bool) {
    let done = completion
    cancel()
    done?(saved)
  }
}
