extension Relay {
  fileprivate func runScenario(_ page: PanePage, phase: String, route: String) async throws {
    guard !NSApp.isActive, window.alphaValue == 0 else { throw PaneFailure("Expected an offscreen test.") }
    func pane(_ n: Int) -> String { "[data-frame-pane][aria-label='Pane \(n)']" }
    func message(_ n: Int) -> String { pane(n) + " textarea[aria-label=Message]" }
    let target = "  Pergola · New seasonal menus 🍋\nConfirm café opening time.  "
    let catering = "  Catering · Set up drinks before 8am.\n"
    let steward = "Door steward · radio check"

    // Option-Tab includes buttons on Macs with keyboard navigation disabled.
    func press(_ code: UInt16, _ chars: String, _ flags: NSEvent.ModifierFlags = []) throws {
      for type: NSEvent.EventType in [.keyDown, .keyUp] {
        guard let event = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: flags,
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
          context: nil, characters: chars, charactersIgnoringModifiers: chars, isARepeat: false,
          keyCode: code) else { throw PaneFailure("Could not create a keyboard event.") }
        window.sendEvent(event)
      }
    }
    func activate(_ label: String, in scope: String) async throws {
      try await page.wait("focus " + label, """
        const button = [...document.querySelectorAll(scope + ' button')].find(el =>
          (el.getAttribute('aria-label') || el.textContent.trim()) === label && el.getClientRects().length)
        if (!button || button.disabled) return false
        button.focus()
        return document.activeElement === button
        """, ["label": label, "scope": scope])
      try press(49, " ")
    }
    func verifyDraft(_ id: String, in n: Int, text: String) async throws {
      try await page.wait("active tab and exact text in pane \(n)", """
        const p = document.querySelector(selector)
        return p?.querySelector('[aria-selected=true]')?.id === 'pane-tab-' + id &&
          p.querySelector('textarea[aria-label=Message]')?.value === text &&
          document.querySelectorAll('#pane-tab-' + id).length === 1
        """, ["id": id, "selector": pane(n), "text": text])
    }

    try await page.wait("compact window", "return innerWidth === 840 && innerHeight === 560 && !!document.querySelector('.relay-meta')")
    if phase == "read" {
      try await verifyDraft(route, in: 2, text: target + "x")
      try await page.wait("relaunch keeps the selected chat ready to continue", """
        const field = document.querySelector(selector)
        return field && field === document.activeElement &&
          field.selectionStart === field.value.length && field.selectionEnd === field.value.length
        """, ["selector": message(2)])
      try press(7, "x")
      try await verifyDraft(route, in: 2, text: target + "xx")
      try await page.saved()
      try await activate("Layouts", in: ".pane-frame-top")
      try await activate("Restore Opening desk", in: ".pane-arrangements")
      try await verifyDraft(route, in: 4, text: target + "xx")
      try await page.wait("neighboring drafts after restoring the arrangement", """
        return document.querySelector(second)?.value === steward && document.querySelector(third)?.value === catering
        """, ["second": message(2), "third": message(3), "steward": steward, "catering": catering])
      try await checkOffline()
      return
    }

    try await page.click("Open panes")
    try await activate("Split right", in: pane(1))
    try await page.edit(message(2), catering)
    try await activate("Split below", in: pane(2))
    try await page.wait("keyboard focus in the new pane", """
      return document.activeElement === document.querySelector(selector)
      """, ["selector": message(3)])
    try press(7, "x")
    try await page.wait("first character in the new chat only", """
      return document.activeElement.value === 'x' && document.querySelector(other)?.value === text
      """, ["other": message(2), "text": catering])
    try await page.edit(message(3), target)
    try await activate("Split below", in: pane(1))
    try await page.wait("split immediately after changing focus", """
      return document.activeElement === document.querySelector(selector)
      """, ["selector": message(2)])
    try await page.edit(message(2), steward)
    try await page.saved()
    guard let id = try await page.view.callAsyncJavaScript("""
      const field = document.querySelector(selector)
      return field.closest('[data-tool-slot]').dataset.toolSlot
      """, arguments: ["selector": message(4)], in: nil, contentWorld: .page) as? String
    else { throw PaneFailure("Could not identify the chat.") }
    print("Moved tab", id)
    try await verifyDraft(id, in: 4, text: target)
    try await activate("Layouts", in: ".pane-frame-top")
    try await page.edit(".pane-arrangements input", "Opening desk")
    try await activate("Save layout", in: ".pane-arrangements")
    try await page.wait("named layout saved", "return !!document.querySelector('.pane-arrangements li')")
    try press(53, "\u{1b}")
    try await page.wait("closed layouts", "return !document.querySelector('.pane-arrangements[open]')")
    try await activate("Tab actions", in: pane(4))
    try await activate("Move to pane 2 · Chat", in: pane(4))
    try await verifyDraft(id, in: 2, text: target)
    try press(48, "\t", [.option])
    try await page.wait("Tab reaches the moved draft", """
      const field = document.querySelector(selector)
      if (!field || field !== document.activeElement) return false
      field.setSelectionRange(field.value.length, field.value.length)
      return true
      """, ["selector": message(2)])
    try press(7, "x")
    try await verifyDraft(id, in: 2, text: target + "x")
    try await activate("Maximize pane", in: pane(2))
    try await activate("Restore panes", in: pane(2))
    try await page.wait("neighboring pane visible", "return !!document.querySelector(selector)?.getClientRects().length", ["selector": pane(1)])
    try await verifyDraft(id, in: 2, text: target + "x")
    try await checkOffline()
  }
}
