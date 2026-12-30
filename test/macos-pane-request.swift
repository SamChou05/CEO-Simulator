// Appended to the isolated Relay delegate with PanePage and the Mac restart probe.
private let requestField = "dialog[open] textarea[aria-label='Ask across panes']"
private let requestText = "  Harbour launch — Montréal café ☕️\nCompare both dates and keep the final figures.   "

extension Relay {
  fileprivate func hideProbeWindow() {
    window.alphaValue = 0
    window.ignoresMouseEvents = true
    window.setContentSize(NSSize(width: 840, height: 560))
  }

  fileprivate func runScenario(_ page: PanePage, phase: String, route: String) async throws {
    guard !NSApp.isActive, window.alphaValue == 0, window.ignoresMouseEvents else {
      throw PaneFailure("Expected an inactive, invisible fixture.")
    }
    try await page.wait("Today at 840 × 560", """
      return innerWidth === 840 && innerHeight === 560 && !!document.querySelector('.relay-meta')
      """)
    _ = try await page.view.evaluateJavaScript("""
      window.requestCopies = () => Object.keys(localStorage)
        .filter(key => key.startsWith('relay:pane-request:')).map(key => localStorage.getItem(key))
      window.canQuit = () => window.dispatchEvent(new Event('relay:can-quit', {cancelable: true}))
      window.trustedEscapes = 0
      document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && event.isTrusted) window.trustedEscapes++
      }, true)
      """)
    if phase == "write" {
      try await failAndRetry(page)
      try await page.click("Return to workspace")
      try await page.click("Open panes")
    }
    try await resumeRequest(page)
    if phase == "write" {
      // Leave a fresh sharing selection in place when quitting. The next process
      // must require a new decision even though it can recover the same text.
      try await selectAllPanes(page)
    } else if route == "review" {
      try await pauseOnCitation(page)
    } else {
      try await page.edit(requestField, "")
      try await page.wait("no copies after clearing", "return !requestCopies().length && canQuit()")
      try await page.click("Close pane review")
    }
    try await checkOffline()
  }

  // Intercept one proposal locally. Keep the ordinary offline guard in place
  // for any other request, including an accidental resubmission after restart.
  private func pauseOnCitation(_ page: PanePage) async throws {
    try await selectAllPanes(page)
    _ = try await page.view.evaluateJavaScript("""
      const offlineFetch = window.fetch
      window.reviewCalls = 0
      window.fetch = async (url, options) => {
        if (url !== '/api/desks/pane-assist') return offlineFetch(url, options)
        const {panes} = JSON.parse(options.body)
        const {tab, revision, text} = panes.find(p => p.kind === 'document')
        window.reviewCalls++
        return Response.json({result: {
          answer: 'Confirm coverage.',
          citations: [{tab, revision, quote: text}],
          edits: [{tab, revision, before: text, after: text + ' Check Friday.'}],
          commands: []
        }})
      }
      true
      """)
    try await page.click("Ask Relay", in: "dialog[open]")
    try await page.wait("select edit and inspect citation before applying", """
      const dialog = document.querySelector('dialog[open]')
      const change = dialog?.querySelector('input[type=checkbox]')
      const link = dialog?.querySelector('.pr-citations button')
      if (!change || change.disabled || !link || link.disabled) return false
      if (!change.checked) change.click()
      if (!change.checked || dialog.querySelector('.pr-actions .primary')?.disabled) return false
      link.click()
      return true
      """)
    try await page.wait("paused review with one saved question", """
      const field = document.querySelector(selector)
      return document.activeElement === field && field.value === source &&
        field.value.slice(field.selectionStart, field.selectionEnd) === source &&
        reviewCalls === 1 && requestCopies().length === 1 && requestCopies()[0] === text && canQuit()
      """, ["selector": documentField, "source": initial, "text": requestText])
  }

  private func selectAllPanes(_ page: PanePage) async throws {
    try await page.wait("selecting all panes", """
      const input = document.querySelector('dialog[open] input[aria-label="All panes"]')
      if (!input || input.disabled) return false
      if (!input.checked) input.click()
      return input.checked
      """)
    try await page.wait("the selected saved document is in the disclosure", """
      return document.querySelector('dialog[open] .pr-scope pre')?.textContent === text
      """, ["text": initial])
  }

  private func escapeRequest(_ page: PanePage, count: Int, text: String) async throws {
    // Deliver a native Escape directly to this window. Dispatching a DOM
    // KeyboardEvent would skip WebKit's default dialog cancellation behavior.
    for type: NSEvent.EventType in [.keyDown, .keyUp] {
      guard let event = NSEvent.keyEvent(
        with: type, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
        windowNumber: window.windowNumber, context: nil, characters: "\u{1b}",
        charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53)
      else { throw PaneFailure("Could not create Escape.") }
      window.sendEvent(event)
    }
    try await page.wait("trusted Escape keeps the latest text and blocks quit", """
      return trustedEscapes === count && !canQuit() &&
        document.querySelector(selector)?.value === text &&
        !!document.querySelector('dialog[open] .pr-discard [role=alert]')?.getClientRects().length
      """, ["selector": requestField, "count": count, "text": text])
  }

  private func failAndRetry(_ page: PanePage) async throws {
    try await page.click("Open panes")
    try await page.click("Split right")
    try await page.click("Open tab", in: right)
    try await page.click("Document", in: right + " .pane-action-list")
    try await page.edit(documentField, initial)
    try await page.saved()
    try await page.click("Ask across panes")
    let privateText = "Compare https://example.org/notes"
    try await page.edit(requestField, privateText)
    try await selectAllPanes(page)
    try await escapeRequest(page, count: 1, text: privateText)
    try await page.wait("URL kept in memory only", "return requestCopies().length === 0")
    try await page.click("Keep editing")
    try await page.edit(requestField, "Earlier request")
    try await page.wait("first save", "return requestCopies()[0] === 'Earlier request' && canQuit()")

    // Fail only recovery writes in this disposable page. Keep the prior copy readable.
    _ = try await page.view.evaluateJavaScript("""
      const originalSet = Storage.prototype.setItem
      window.writeFailures = 0
      Storage.prototype.setItem = function(key, value) {
        if (key.startsWith('relay:pane-request:')) {
          window.writeFailures++
          throw new DOMException('Full', 'QuotaExceededError')
        }
        return originalSet.call(this, key, value)
      }
      window.restoreStorage = () => { Storage.prototype.setItem = originalSet }
      true
      """)
    try await page.edit(requestField, requestText)
    try await page.wait("storage warning with quit blocked before Escape", """
      return !canQuit() && document.querySelector('dialog[open] [role=alert]')?.innerText.includes('Storage is unavailable')
      """)
    try await escapeRequest(page, count: 2, text: requestText)
    try await page.click("Retry save")
    try await page.wait("failed retry retains the previous copy and current edit", """
      return writeFailures >= 2 && !canQuit() && requestCopies().length === 1 && requestCopies()[0] === 'Earlier request' &&
        document.querySelector(selector)?.value === text
      """, ["selector": requestField, "text": requestText])
    _ = try await page.view.evaluateJavaScript("restoreStorage()")
    try await page.click("Retry save")
    try await page.wait("retry saves exactly one current copy and permits quit", """
      return canQuit() && requestCopies().length === 1 && requestCopies()[0] === text &&
        !document.querySelector('dialog[open] [role=alert]') &&
        document.querySelector('dialog[open] input[aria-label="All panes"]')?.checked
      """, ["text": requestText])
    try await page.click("Close pane review")
  }

  private func resumeRequest(_ page: PanePage) async throws {
    try await page.expectDocument(initial)
    try await page.click("Ask across panes")
    try await page.wait("blank composer, one recovery choice, no preselected panes", """
      const dialog = document.querySelector('dialog[open]')
      const summary = dialog?.querySelector('.pr-requests summary')
      if (summary?.textContent !== 'Unfinished requests (1)' || dialog.querySelector('input:checked') ||
          document.querySelector(selector)?.value !== '' || requestCopies().length !== 1 ||
          requestCopies()[0] !== text) return false
      summary.click()
      return true
      """, ["selector": requestField, "text": requestText])
    try await page.click("Resume request")
    try await page.wait("exact unsent request without sharing or approval", """
      const dialog = document.querySelector('dialog[open]')
      const editor = document.querySelector(selector)
      const ask = dialog?.querySelector('.pr-actions button.primary')
      const preview = dialog?.querySelector('details pre')
      return editor?.value === text && document.activeElement === editor &&
        dialog.querySelector('input[aria-label="All panes"]')?.checked === false &&
        !dialog.querySelector('input:checked, .pr-scope pre, .pr-requests, .pr-answer, .pr-question') &&
        !!preview && JSON.parse(preview.textContent).panes.length === 0 &&
        ask?.innerText.trim() === 'Ask Relay' && ask.disabled &&
        requestCopies().length === 1 && requestCopies()[0] === text && canQuit() && !window.assistAttempts
      """, ["selector": requestField, "text": requestText])
  }
}
