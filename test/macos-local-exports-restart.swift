private let fileText = "Café launch – draft only\nCheck the final schedule before announcing the opening.  "
private let localMessage = "Can you check this part?"
private let editField = ".working-draft textarea"

// Exercise the WebKit bridge without opening a real save panel.
@MainActor
private final class ScriptedSave: NSObject, WKScriptMessageHandlerWithReply {
  var copies = [[String: String]]()
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
    guard let body = message.body as? [String: String] else { replyHandler(nil, "invalid copy"); return }
    copies.append(body)
    let n = copies.count
    Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(140))
      if n == 1 { replyHandler(false, nil) }
      else if n == 2 { replyHandler(nil, "Test rejection") }
      else { replyHandler(true, nil) }
    }
  }
}

extension Relay {
  fileprivate func runScenario(_ page: PanePage, phase: String, route: String) async throws {
    guard !NSApp.isActive, window.alphaValue == 0, window.ignoresMouseEvents else {
      throw PaneFailure("Expected an isolated window.")
    }
    func key(_ code: UInt16, _ chars: String, _ flags: NSEvent.ModifierFlags = []) throws {
      for type: NSEvent.EventType in [.keyDown, .keyUp] {
        guard let event = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: flags,
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
          context: nil, characters: chars, charactersIgnoringModifiers: chars, isARepeat: false,
          keyCode: code) else { throw PaneFailure("Could not create key event.") }
        window.sendEvent(event)
      }
    }
    func verifyText(_ label: String) async throws {
      try await page.wait(label, """
        return document.querySelector(editor)?.value === draft && document.querySelector(input)?.value === text
        """, ["editor": editField, "draft": fileText, "input": composer, "text": localMessage + "xx"])
    }
    try await page.wait("compact Today", """
      return innerWidth === 840 && innerHeight === 560 && !!document.querySelector('.relay-meta')
      """)
    if phase == "read" {
      try await page.wait("visible keyboard target for the file", """
        const file = document.querySelector('.continue-working button[aria-label^="File · Weekend"]')
        if (!file) return false
        file.focus()
        const r = file.getBoundingClientRect()
        return file === document.activeElement && file.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
        """)
      try key(49, " ")
      try await verifyText("both edits after normal quit and fresh WebKit launch")
      try await checkOffline()
      return
    }

    let bridge = page.view.configuration.userContentController
    bridge.removeScriptMessageHandler(forName: "saveDraft", contentWorld: .page)
    let receiver = ScriptedSave()
    bridge.addScriptMessageHandler(receiver, contentWorld: .page, name: "saveDraft")
    try await page.click("Open file")
    try await page.click("Blank draft")
    try await page.edit(".file-review input[type=text]", "Weekend")
    try await page.click("Create draft")
    try await page.edit(editField, fileText)
    _ = try await page.view.evaluateJavaScript("document.querySelector('.working-draft textarea').setSelectionRange(5,21)")
    try await page.edit(composer, localMessage)
    let ready = "return document.activeElement.matches('.file-output input:enabled')"
    try key(1, "s", [.command])
    try await page.wait("filename focus", ready)
    try key(53, "\u{1b}")
    try key(7, "x")
    try await page.wait("typing in the original message", """
      return document.activeElement === document.querySelector(input) && document.activeElement.value === text
      """, ["input": composer, "text": localMessage + "x"])
    try key(1, "s", [.command])
    try await page.wait("filename focus again", ready)
    for attempt in 1...3 {
      try key(36, "\r")
      for _ in 0..<100 where receiver.copies.count < attempt {
        try await Task.sleep(for: .milliseconds(25))
      }
      guard receiver.copies.count == attempt else { throw PaneFailure("Missing save request.") }
      if attempt < 3 { try await page.wait("keyboard retry", ready) }
    }
    try await page.wait("message focus after save", "return document.activeElement === document.querySelector(input)", ["input": composer])
    try key(7, "x")
    try await verifyText("draft untouched and both keystrokes delivered to chat after export")
    guard receiver.copies.allSatisfy({ $0 == ["name": "Weekend-copy.txt", "text": fileText] })
      else { throw PaneFailure("Incorrect exported text.") }
    try await checkOffline()
  }
}
