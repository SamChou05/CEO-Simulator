// Runs inside an invisible isolated Mac fixture. Supply an in-memory file to avoid the system picker.
extension Relay {
  fileprivate func runScenario(_ page: PanePage, phase: String, route: String) async throws {
    guard !NSApp.isActive, window.alphaValue == 0, window.ignoresMouseEvents else {
      throw PaneFailure("Expected an inactive, invisible fixture.")
    }
    try await page.wait("Today at 840 × 560", """
      return innerWidth === 840 && innerHeight === 560 && !!document.querySelector('.relay-meta')
      """)
    try await page.click("Import a plan")
    let owner = "Product launch owner responsible for coordinating the final go-live checklist"
    let title = "Published launch milestone for the customer communications calendar — public description"
    let date = "Published launch milestone for the customer communications calendar — confirmed release date"
    let headers = [owner] + (1...39).map { "Regional distribution approval for market \($0) — status at sign-off" }
      + [title, date, "Status"] + (1...9).map { "Sales enablement session \($0) — required attendees for each market" }
    let row = ["Mina"] + Array(repeating: "Ready", count: 39) + ["Prepare café launch", "2028-02-29", "Planned"]
      + Array(repeating: "Sales", count: 9)
    let csv = headers.joined(separator: ",") + "\r\n" + row.joined(separator: ",")
    try await page.wait("providing the launch export", """
      const input = document.querySelector('.linked-import input[type=file]')
      if (!input) return false
      const files = new DataTransfer()
      files.items.add(new File([csv], 'Launch.csv', { type: 'text/csv' }))
      input.files = files.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      window.mapped = []
      document.addEventListener('change', event => {
        if (event.isTrusted && event.target.matches('.linked-import-mapping select'))
          mapped.push(event.target.value)
      }, true)
      return true
      """, ["csv": csv])
    try await page.wait("missing Title blocks import", """
      return document.querySelector('.linked-import footer [role=alert]')?.textContent.includes('Match one column to Title') &&
        document.querySelector('.linked-import button[type=submit]')?.disabled
      """)
    func key(_ code: UInt16 = 48, _ chars: String = "\t") async throws {
      for type: NSEvent.EventType in [.keyDown, .keyUp] {
        guard let event = NSEvent.keyEvent(
          with: type, location: .zero, modifierFlags: code == 48 ? [.option] : [],
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
          context: nil, characters: chars, charactersIgnoringModifiers: chars, isARepeat: false,
          keyCode: code)
        else { throw PaneFailure("Could not create a keyboard event.") }
        window.sendEvent(event)
      }
      try await Task.sleep(for: .milliseconds(45))
    }
    func tabTo(_ name: String) async throws {
      for _ in 0..<48 {
        if try await page.view.callAsyncJavaScript("""
          const el = document.activeElement
          const r = el.getBoundingClientRect()
          return (el.getAttribute('aria-label') || el.textContent.trim()) === name &&
            el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2))
          """, arguments: ["name": name], in: nil, contentWorld: .page) as? Bool == true { return }
        try await key()
      }
      throw PaneFailure("Could not reach " + name)
    }
    func expectMapping(_ header: String, _ value: String) async throws {
      try await page.wait("focus and full heading for " + header, """
        const el = document.activeElement
        const heading = el.closest('label')?.querySelector('span')
        const box = document.querySelector('.linked-import-content').getBoundingClientRect()
        const r = el.getBoundingClientRect()
        return el.tagName === 'SELECT' && el.value === value && heading?.textContent === header &&
          heading.getBoundingClientRect().top >= box.top && r.bottom <= box.bottom &&
          el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2))
        """, ["header": header, "value": value])
    }
    func turn(_ direction: String) async throws {
      try await tabTo(direction + " columns in Launch.csv")
      try await key(49, " ")
    }
    try await tabTo("Map " + owner)
    try await key(31, "o")
    try await expectMapping(owner, "owner")
    try await turn("Next")
    try await expectMapping(title, "")
    try await key(17, "t")
    try await key()
    try await expectMapping(date, "")
    try await key(17, "t")
    try await page.wait("duplicate Title blocks import without losing the date control", """
      return document.querySelector('.linked-import footer [role=alert]')?.textContent.includes('Match only one column to Title') &&
        document.querySelector('.linked-import button[type=submit]')?.disabled &&
        document.activeElement.getAttribute('aria-label') === 'Map ' + date
      """, ["date": date])
    // Let the native select's incremental search expire before choosing Date.
    try await Task.sleep(for: .milliseconds(1200))
    try await key(2, "d")
    try await page.wait("Title fixed and leap day previewed with first-page Owner", """
      return mapped.join() === 'owner,title,title,date' && !document.querySelector('.linked-import footer [role=alert]') &&
        document.querySelector('.linked-import-preview strong')?.textContent === 'Prepare café launch' &&
        document.querySelector('.linked-import-preview time')?.dateTime === '2028-02-29' &&
        document.querySelector('.linked-import-preview')?.innerText.includes('Mina')
      """)
    try await turn("Previous")
    try await expectMapping(owner, "owner")
    try await turn("Next")
    try await expectMapping(title, "title")
    try await tabTo("Create workspace")
    try await key(49, " ")
    try await page.click("Open Prepare café launch")
    try await page.wait("created record keeps the reviewed title, owner, status and date", """
      const labels = document.querySelectorAll('dialog[aria-label="Record details"] fieldset label')
      const fields = Object.fromEntries([...labels].map(el => [el.textContent.trim(), el.control?.value]))
      return fields.Title === 'Prepare café launch' && fields.Date === '2028-02-29' &&
        fields.Owner === 'Mina' && fields.Status === 'Planned'
      """)
    try await checkOffline()
  }
}
