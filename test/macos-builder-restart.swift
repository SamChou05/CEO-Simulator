// Appended to the isolated Mac restart fixture. Compile a local preview without generation.
private let codeField = ".front-editor fieldset label:first-of-type textarea"
private let localSource = "function Workspace() { return <h1>Volunteer desk</h1> }"
private let unfinished = localSource + "\n// Add Saturday coverage.  "

extension Relay {
  fileprivate func runScenario(_ page: PanePage, phase: String, route: String) async throws {
    try await page.wait("Today at 840 × 560", """
      return innerWidth === 840 && innerHeight === 560 && !!document.querySelector('.relay-meta')
      """)
    if phase == "write" {
      try await page.click("Custom app")
      try await page.edit(".setup-title input", "Weekend shifts")
      try await page.edit("textarea[aria-label='Describe your app']", "Show volunteer coverage.")
      try await page.click("Continue to designer")
      try await page.click("Edit code", in: ".front-editor")
      try await page.edit(codeField, localSource)
      try await clickCloseBuilder(page)
      try await page.click("Talk to Relay", in: ".desk-top")
      try await page.click("Preview TSX", in: ".front-editor")
      try await previewReady(page)
      try await page.click("Edit code", in: ".front-editor")
      try await page.edit(codeField, unfinished)
      try await page.saved()
      try await page.click("Today", in: ".space-links")
    } else {
      try await page.click("Design · Custom workspace · Weekend shifts", in: ".continue-working")
      try await page.click("Resume design draft", in: ".front-editor")
      try await previewReady(page)
      try await page.wait("the unfinished code beside the last checked preview", """
        return document.querySelector(selector)?.value === text
        """, ["selector": codeField, "text": unfinished])
      try await clickCloseBuilder(page)
      try await previewReady(page)
    }
    try await checkOffline()
  }

  private func previewReady(_ page: PanePage) async throws {
    try await page.wait("local preview", """
      return document.querySelector('.front-canvas')?.shadowRoot?.querySelector('h1')?.textContent === 'Volunteer desk'
      """)
  }

  private func clickCloseBuilder(_ page: PanePage) async throws {
    // A DOM click would bypass a neighboring panel covering the button.
    try await page.wait("an overflowing builder scrolled to its header", """
      const editor = document.querySelector(selector)
      const stage = editor?.closest('.desk-stage')
      if (!stage || !editor.getClientRects().length || stage.scrollHeight <= stage.clientHeight) return false
      stage.scrollTop = 0
      return stage.scrollTop === 0
      """, ["selector": codeField])
    let center = try await page.view.callAsyncJavaScript("""
      const stage = document.querySelector(selector).closest('.desk-stage')
      const button = [...stage.querySelectorAll('.desk-top button')].find(b => b.textContent.trim() === 'Close builder')
      if (!button || button.disabled) return null
      const r = button.getBoundingClientRect()
      const x = r.left + r.width / 2
      window.builderClick = null
      document.addEventListener('click', event => {
        window.builderClick = event.isTrusted && button.contains(event.target)
          ? 'Close builder' : 'Unexpected target ' + event.target.className
      }, {capture: true, once: true})
      return [x, r.top + r.height / 2]
      """, arguments: ["selector": codeField], in: nil, contentWorld: .page)
    guard let point = center as? [Double], point.count == 2 else {
      throw PaneFailure("Missing Close builder button.")
    }
    let view = page.view
    let y = view.isFlipped ? point[1] : view.bounds.height - point[1]
    let location = view.convert(NSPoint(x: point[0], y: y), to: nil)
    for type: NSEvent.EventType in [.leftMouseDown, .leftMouseUp] {
      guard let event = NSEvent.mouseEvent(
        with: type, location: location, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
        windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1)
      else { throw PaneFailure("Could not create a local mouse event.") }
      if type == .leftMouseDown { view.mouseDown(with: event) } else { view.mouseUp(with: event) }
    }
    try await page.wait("AppKit click delivered to WebKit", "return !!window.builderClick")
    let target = try await view.evaluateJavaScript("window.builderClick") as? String
    guard target == "Close builder" else {
      throw PaneFailure("Close builder center \(point) missed. \(target ?? "Missing event")")
    }
    try await page.wait("the trusted center click closed the builder", """
      return document.querySelector(selector)?.closest('.desk-builder')?.hidden === true
      """, ["selector": codeField])
  }
}
