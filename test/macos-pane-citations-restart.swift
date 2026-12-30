// The real AppKit and WebKit window stays invisible. Only the proposal is scripted.
extension Relay {
  fileprivate func runScenario(_ page: PanePage, phase: String, route: String) async throws {
    guard !NSApp.isActive, window.alphaValue == 0, window.ignoresMouseEvents else {
      throw PaneFailure("Expected an inactive, invisible fixture.")
    }
    try await page.wait("Today at 840 × 560", """
      return innerWidth === 840 && innerHeight === 560 && !!document.querySelector('.relay-meta')
      """)
    func pane(_ n: Int) -> String { "[data-frame-pane][aria-label='Pane \(n)']" }
    let quote = "Pickup Thursday"
    let docs = ["West café", "East café"].map { site in
      (1...6).map { "\(site) · Week \($0) · \(quote). Confirm the delivery with the floor manager." }
        .joined(separator: "\n")
    }
    try await page.click("Open panes")
    try await page.click("Split right")
    for n in 1...2 {
      try await page.click("Open tab", in: pane(n))
      try await page.click("Document", in: pane(n) + " .pane-action-list")
      try await page.edit(pane(n) + " " + documentField, docs[n - 1])
      try await page.saved()
    }
    _ = try await page.view.callAsyncJavaScript("""
      const original = window.fetch
      window.requests = []
      window.fetch = (input, ...options) => {
        if (input !== '/api/desks/pane-assist') return original(input, ...options)
        const body = JSON.parse(options[0].body)
        requests.push(body)
        const citations = body.panes.map(({ tab, revision }) => ({ tab, revision, quote }))
        return Promise.resolve(Response.json({ result: {
          answer: Array.from({ length: 42 }, (_, i) =>
            'Week ' + (i + 1) + ' · Review Thursday pickups at both cafés with the floor manager.'
          ).join('\\n'), citations, edits: [], commands: []
        } }))
      }
      window.paging = 0
      document.addEventListener('click', e => {
        if (e.isTrusted && e.target.closest('.pr-pages button')) window.paging++
      }, true)
      """, arguments: ["quote": quote], in: nil, contentWorld: .page)
    try await page.click("Ask across panes")
    try await page.edit(".pane-review textarea", "Which pickup day did the two cafés agree on?")
    try await page.wait("selecting both documents", """
      const all = document.querySelector('.pane-review input[aria-label="All panes"]')
      if (!all) return false
      if (!all.checked) all.click()
      return all.checked
      """)
    try await page.click("Ask Relay")
    try await page.wait("two different tabs with the same title and quote", """
      const docs = requests[0]?.panes
      return docs?.length === 2 && docs[0].tab !== docs[1].tab &&
        docs.every((doc, i) => doc.position === i + 1 && doc.title === 'Document' && doc.text === texts[i]) &&
        document.querySelectorAll('.pr-citations mark').length === 8
      """, ["texts": docs])

    try await page.wait("the long answer focused at its start", """
      const el = document.activeElement
      return el.matches('.pr-body') && el.scrollTop === 0 && el.scrollHeight > el.clientHeight * 2
      """)
    let down = "\u{F72D}"
    for type: NSEvent.EventType in [.keyDown, .keyUp] {
      guard let event = NSEvent.keyEvent(
        with: type, location: .zero, modifierFlags: [.function, .numericPad],
        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
        context: nil, characters: down, charactersIgnoringModifiers: down, isARepeat: false,
        keyCode: 121)
      else { throw PaneFailure("Could not create Page Down.") }
      window.sendEvent(event)
    }
    try await page.wait("Page Down reads the answer before reaching citations", """
      const el = document.activeElement
      return el.matches('.pr-body') && el.scrollTop > 0 &&
        document.querySelector('.pr-citations').getBoundingClientRect().top > el.getBoundingClientRect().bottom
      """)

    func key(_ space: Bool = false) async throws {
      let chars = space ? " " : "\t"
      for type: NSEvent.EventType in [.keyDown, .keyUp] {
        guard let event = NSEvent.keyEvent(
          with: type, location: .zero, modifierFlags: space ? [] : [.option],
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
          context: nil, characters: chars, charactersIgnoringModifiers: chars, isARepeat: false,
          keyCode: space ? 49 : 48)
        else { throw PaneFailure("Could not create a keyboard event.") }
        window.sendEvent(event)
      }
      try await Task.sleep(for: .milliseconds(160))
    }
    func seek(_ label: String, pane number: Int) async throws {
      for _ in 0..<18 {
        if try await page.view.callAsyncJavaScript("""
          const el = document.activeElement
          const group = document.querySelectorAll('.pr-pages')[number - 1]
          if (!group?.contains(el) || el.textContent.trim() !== label) return false
          const r = el.getBoundingClientRect()
          return el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2))
          """, arguments: ["label": label, "number": number], in: nil, contentWorld: .page) as? Bool == true {
          return
        }
        try await key()
      }
      throw PaneFailure("Could not reach \(label) in pane \(number).")
    }
    func turn(_ label: String, pane number: Int, first: Int, count: Int) async throws {
      try await seek(label, pane: number)
      try await key(true)
      try await page.wait("\(label) focuses visible match \(first) in Pane \(number)", """
        const el = document.activeElement
        const r = el.getBoundingClientRect()
        return paging === count && el.matches('.pr-citations button') &&
          el.textContent.startsWith('Pane ' + number + ' · Document') &&
          el.querySelector('small')?.textContent === 'Match ' + first + ' of 6' &&
          [r.top + 2, r.bottom - 2].every(y => el.contains(document.elementFromPoint(r.x + 20, y)))
        """, ["number": number, "first": first, "count": count])
    }
    func follow(_ number: Int, match: Int) async throws {
      try await key(true)
      try await page.wait("exact occurrence \(match) in Pane \(number) without an edit or second request", """
        const el = document.activeElement
        if (el !== document.querySelector(selector)) return false
        const index = el.value.split(quote).slice(0, match).join(quote).length
        return el.selectionStart === index && el.selectionEnd === index + quote.length &&
          requests.length === 1 && texts.every((text, i) =>
            document.querySelectorAll('textarea[aria-label="Document text"]')[i]?.value === text)
        """, ["selector": pane(number) + " " + documentField, "quote": quote, "match": match, "texts": docs])
    }
    try await turn("Next matches", pane: 1, first: 5, count: 1)
    try await page.wait("both pairs of paging buttons identify the source pane", """
      const groups = [...document.querySelectorAll('.pr-pages')]
      return groups.length === 2 && groups.every((group, i) =>
        [...group.querySelectorAll('button')].every(b =>
          b.getAttribute('aria-description') === 'Pane ' + (i + 1) + ' · Document'))
      """)
    try await follow(1, match: 5)
    try await page.click("Resume review")
    try await page.wait("resuming on the exact visible citation", """
      const el = document.activeElement
      const r = el.getBoundingClientRect()
      return el.matches('.pr-citations button') && el.textContent.startsWith('Pane 1 · Document') &&
        el.querySelector('small')?.textContent === 'Match 5 of 6' &&
        el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2))
      """)
    try await turn("Next matches", pane: 2, first: 5, count: 2)
    try await turn("Previous matches", pane: 2, first: 1, count: 3)
    try await follow(2, match: 1)
    try await checkOffline()
  }
}
