// Appended to the disposable app delegate and the shared restart probe.
private let reportTitle = "Sunset café status"
private let steps = "  Inspect Montréal booth ☕️\nRequest two tables and four chairs.  "
private let output = "Bring the permit.\n  Collect signs.  "
private let continueEntry = ".continue-working button[aria-label^='Entry · ']"

extension Relay {
  fileprivate func runScenario(_ page: PanePage, phase: String, route: String) async throws {
    guard !NSApp.isActive, window.alphaValue == 0, window.ignoresMouseEvents else {
      throw PaneFailure("Expected an invisible, inactive fixture.")
    }
    try await page.wait("Today at 840 × 560", """
      return innerWidth === 840 && innerHeight === 560 && !!document.querySelector('.relay-meta')
      """)
    if phase == "write" {
      try await delayConfirmation(page)
    } else {
      try await reopenConfirmedReport(page)
    }
    try await checkOffline()
  }

  private func delayConfirmation(_ page: PanePage) async throws {
    try await page.wait("choosing Client update", """
      const starter = [...document.querySelectorAll('.routine-starters button')]
        .find(button => button.querySelector('strong')?.textContent === 'Client update')
      if (!starter || starter.disabled) return false
      starter.click()
      return true
      """)
    try await page.click("Create workspace")
    try await page.edit("input[aria-label='Entry title']", reportTitle)
    try await page.edit("textarea[aria-label='Next steps']", steps)
    try await page.edit(".routine-output textarea", output)

    // SQLite actually commits the save. Hold both ways the editor can learn
    // this before quitting. A live refresh alone can otherwise confirm it.
    _ = try await page.view.evaluateJavaScript("""
      const send = window.fetch
      window.receipt = { saves: 0, refreshHeld: false }
      window.fetch = async (input, ...args) => {
        if ((input.url || input).endsWith('/api/desks/routines')) {
          const operation = JSON.parse(args[0].body).action
          if (operation === 'save') {
            receipt.saves++
            const response = await send.call(window, input, ...args)
            receipt.status = response.status
            return new Promise(() => {})
          }
          if (operation === 'inspect' && receipt.saves) {
            receipt.refreshHeld = true
            return new Promise(() => {})
          }
        }
        return send.call(window, input, ...args)
      }
      true
      """)
    try await page.click("Save entry")
    try await page.wait("committed save with receipt and refresh still pending", """
      return receipt.saves === 1 && receipt.status === 200 && receipt.refreshHeld &&
        document.querySelector("input[aria-label='Entry title']")?.disabled
      """)
    try await page.click("Today", in: ".space-links")
    try await page.wait("one pending report in Continue working before normal quit", """
      return document.querySelectorAll(selector).length === 1 &&
        document.querySelector(selector).getAttribute('aria-label').includes(title)
      """, ["selector": continueEntry, "title": reportTitle])
  }

  private func reopenConfirmedReport(_ page: PanePage) async throws {
    _ = try await page.view.evaluateJavaScript("""
      const observe = window.fetch
      window.replayedSaves = 0
      window.fetch = (input, ...args) => {
        if ((input.url || input).endsWith('/api/desks/routines') && JSON.parse(args[0].body).action === 'save')
          window.replayedSaves++
        return observe.call(window, input, ...args)
      }
      true
      """)
    try await page.wait("the pending report on relaunch", """
      return document.querySelector(selector)?.getAttribute('aria-label').includes(title)
      """, ["selector": continueEntry, "title": reportTitle])
    guard let label = try await page.view.callAsyncJavaScript("""
      return document.querySelector(selector).getAttribute('aria-label')
      """, arguments: ["selector": continueEntry], in: nil, contentWorld: .page) as? String
    else { throw PaneFailure("Missing report recovery button.") }
    try await page.click(label, in: ".continue-working")
    try await page.wait("history loaded and the pending recovery copy reconciled", """
      return !!document.querySelector('.routine-history li') &&
        !Object.keys(localStorage).some(key => key.startsWith('relay:routine-recovery:'))
      """)
    if let warning = try await page.view.evaluateJavaScript(
      "document.querySelector('.routine-recovery [role=alert]')?.innerText") as? String
    {
      throw PaneFailure("Continue working reported an error for a confirmed save: " + warning)
    }
    try await page.wait("the matching saved entry ready to open", """
      const box = document.querySelector('.routine-dialog[open]')
      return box?.querySelector('h2')?.innerText === 'Saved entry' &&
        box.querySelector('h3')?.innerText === title &&
        [...box.querySelectorAll('textarea')].some(field => field.value === output)
      """, ["title": reportTitle, "output": output])
    try await page.click("Open entry", in: ".routine-dialog[open]")
    try await page.wait("exact saved report without another save or recovery warning", """
      const rows = document.querySelectorAll('.routine-history li')
      return replayedSaves === 0 && rows.length === 1 && !!rows[0].querySelector('[aria-current=true]') &&
        document.querySelector("input[aria-label='Entry title']")?.value === title &&
        document.querySelector("textarea[aria-label='Next steps']")?.value === steps &&
        document.querySelector('.routine-output textarea')?.value === output &&
        document.querySelector('.routine-entry button[type=submit]')?.disabled &&
        !document.querySelector('.routine-recovery .routine-open, .routine-recovery [role=alert]')
      """, ["title": reportTitle, "steps": steps, "output": output])
  }
}
