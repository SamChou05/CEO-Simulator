// Appended to the disposable app delegate alongside PanePage from macos-panes.swift.
private let paneMessage = "textarea[aria-label='Message']"
private let unfinished = "Do not send.\n  Draft in the other tab — café ☕️  "

private let moved = "Monday delivery.\nConfirm artwork."
private let localCopy = "  Keep this separate.\nFollow up after lunch. ☕️  "

extension Relay {
  fileprivate func runScenario(_ today: PanePage, phase: String, route: String) async throws {
    if phase == "write" {
      try await writeBeforeQuit(today)
    } else if phase == "recovered" {
      try await today.expectDocument(localCopy + "OK")
      try await today.wait("only one recovered document", """
        const tabs = [...document.querySelectorAll(scope + ' [role=tab]')]
        return tabs.filter(tab => tab.textContent.includes('Recovered')).length === 1 &&
          !document.querySelector('.pane-alert') &&
          ![...document.querySelectorAll('button')].some(b => b.textContent.startsWith('Recovery ('))
        """, ["scope": right])
      try await today.click("Document", in: right)
      try await today.expectDocument(moved)
      _ = try await popDocument(from: today, route: route, text: moved)
      try await checkOffline()
      print("Verified recovered draft and independent popout after another quit")
    } else {
      try await readAfterRestart(today, route: route)
    }
    guard paneWindows.count == 1, paneWindows.values.first?.isVisible == true,
      browsers.count == 2 else { throw PaneFailure("Expected the detached window to remain open at quit.") }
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
    let peer = try await popDocument(from: today, route: route, text: revision)
    try await checkOffline()
    print("Verified both unsent chats and the edited document in its original popout route")
    // Delay the peer's notification. Both editors still commit through the real store.
    try await peer.wait("suppress the popout notification", """
      const post = BroadcastChannel.prototype.postMessage
      BroadcastChannel.prototype.postMessage = function(message) {
        if (!this.name.startsWith('relay:pane-')) return post.call(this, message)
      }
      return true
      """)
    try await peer.edit(documentField, moved)
    try await peer.saved()
    try await today.edit(documentField, localCopy)
    try await today.click("Recovery (1)")
    try await today.wait("the exact conflicting text", """
      return document.querySelector('.pane-recovery textarea')?.value === text
      """, ["text": localCopy])
    try await today.click("Keep as new tab", in: ".pane-recovery")
    try await today.wait("a recovered tab ready to continue typing", """
      const el = document.activeElement
      return el?.matches(selector) && el.value === text && el.selectionStart === text.length
      """, ["selector": documentField, "text": localCopy])
    try await today.edit(documentField, localCopy + "OK")
    try await peer.expectDocument(moved)
    try await checkOffline()
  }
}
