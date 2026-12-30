// Appended to a private build of Relay.swift. The production openPane handler,
// navigation, native close checks, DOM, IndexedDB and window sync all run here.
@MainActor private let paneTestStore = WKWebsiteDataStore.nonPersistent()
private let composer = "textarea[aria-label='Message Relay']"
private let documentField = "textarea[aria-label='Document text']"
private let right = "[data-frame-pane][aria-label='Pane 2']"
private let draft = "  Ask the launch team about café hours.\nLeave this unsent.  "
private let initial = "Launch schedule\n\nConfirm Montréal staff coverage."
private let revision = initial + "\n  Friday · 14:00 ☕️  \n"

private struct PaneFailure: LocalizedError {
  let errorDescription: String?
  init(_ message: String) { errorDescription = message }
}

@MainActor private struct PanePage {
  let view: WKWebView

  func wait(_ label: String, _ script: String, _ args: [String: Any] = [:]) async throws {
    for _ in 0..<160 {
      if !view.isLoading, RelayOrigin.accepts(view.url),
        try await view.callAsyncJavaScript(script, arguments: args, in: nil, contentWorld: .page) as? Bool == true
      {
        print("Verified \(label)")
        return
      }
      try await Task.sleep(nanoseconds: 75_000_000)
    }
    let visible = try? await view.evaluateJavaScript("document.body?.innerText.slice(0, 650)") as? String
    throw PaneFailure("Timed out \(label). Visible page: \(visible ?? "unavailable")")
  }

  func click(_ name: String, in scope: String = "body") async throws {
    try await wait("opening \(name)", """
      const button = Array.from(document.querySelectorAll(scope + ' button')).find(el =>
        (el.getAttribute('aria-label') || el.textContent.trim()) === label &&
        !el.disabled && !el.closest('[inert]') && el.getClientRects().length)
      if (!button) return false
      button.scrollIntoView({block: 'nearest', inline: 'nearest'})
      const box = button.getBoundingClientRect()
      if (!button.contains(document.elementFromPoint(box.x + box.width/2, box.y + box.height/2))) return false
      button.click()
      return true
      """, ["scope": scope, "label": name])
  }

  func edit(_ selector: String, _ value: String) async throws {
    try await wait("editing \(selector)", """
      const field = document.querySelector(selector)
      if (!field?.getClientRects().length || field.disabled || field.readOnly || field.closest('[inert]')) return false
      field.focus()
      if (document.activeElement !== field) return false
      const prototype = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, text)
      field.dispatchEvent(new Event('input', {bubbles:true}))
      return true
      """, ["selector": selector, "text": value])
  }

  func expectDocument(_ text: String) async throws {
    try await wait("the document's exact text", """
      const field = document.querySelector(selector)
      return !!field?.getClientRects().length && field.value === text
      """, ["selector": documentField, "text": text])
  }

  func expectBookmark(_ address: String) async throws {
    try await wait("the saved bookmark \(address)", """
      const card = document.querySelector('[aria-label="Browser bookmark"]')
      const field = card?.querySelector('input')
      const save = card?.querySelector('button[type=submit]')
      return !!field?.getClientRects().length && field.value === address &&
        save?.disabled && save.textContent.trim() === 'Bookmarked' &&
        !document.querySelector('.pane-alert')
      """, ["address": address])
  }

  func activeTab() async throws -> String {
    let tab = try await view.callAsyncJavaScript("""
      return document.querySelector(scope + ' [role=tab][aria-selected=true]')?.id.slice('pane-tab-'.length)
      """, arguments: ["scope": right], in: nil, contentWorld: .page) as? String
    guard let tab, UUID(uuidString: tab) != nil else { throw PaneFailure("Missing active tab ID.") }
    return tab
  }

  func expectDraft() async throws {
    try await wait("the same unfinished chat editor and text", """
      const field = document.querySelector(selector)
      return !!field?.getClientRects().length && field === window.originalComposer &&
        field.value === text && !field.closest('[inert]')
      """, ["selector": composer, "text": draft])
  }

  func saved() async throws {
    try await wait("the page has finished writing", """
      return window.dispatchEvent(new Event('relay:can-quit', {cancelable:true}))
      """)
  }
}

extension Relay {
  private func popTab(from today: PanePage, named title: String, route: String) async throws -> PanePage {
    try await today.click("Pop out " + title, in: right)
    for _ in 0..<100 where paneWindows[route] == nil {
      try await Task.sleep(nanoseconds: 50_000_000)
    }
    guard paneWindows.count == 1, let pane = paneWindows[route], pane.isVisible,
      let view = pane.contentView as? WKWebView, view !== today.view
    else { throw PaneFailure("The \(title) button did not open the expected native pane.") }
    return PanePage(view: view)
  }

  private func popDocument(from today: PanePage, route: String, text: String) async throws -> PanePage {
    let page = try await popTab(from: today, named: "Document", route: route)
    try await page.wait("a document-only popout at the selected Today tab", """
      return location.hash === route && !document.querySelector('[data-frame-pane]') &&
        !document.querySelector(composer) && document.querySelectorAll(selector).length === 1
      """, ["route": route, "composer": composer, "selector": documentField])
    try await page.expectDocument(text)
    return page
  }

  private func closeDocument(_ route: String, usingButton: Bool) async throws {
    try await closePopout(route, usingButton: usingButton)
  }

  private func closePopout(_ route: String, usingButton: Bool) async throws {
    guard let pane = paneWindows[route] else { throw PaneFailure("Missing native pane.") }
    if usingButton {
      try await PanePage(view: pane.contentView as! WKWebView).click("Close window")
    } else {
      pane.performClose(nil)
    }
    for _ in 0..<100 where paneWindows[route] != nil {
      try await Task.sleep(nanoseconds: 50_000_000)
    }
    guard paneWindows.isEmpty, pane.contentView == nil else {
      throw PaneFailure("The pane could not finish its writes and close.")
    }
  }

  private func checkBookmark(_ today: PanePage) async throws {
    let field = "[aria-label='Browser bookmark'] input"
    let original = "https://example.invalid/old-plan"
    let approved = "https://example.invalid/approved-plan"
    try await today.click("Open tab", in: right)
    try await today.click("Browser", in: right + " .pane-action-list")
    try await today.edit(field, original)
    try await today.click("Save bookmark", in: right)
    try await today.saved()
    try await today.expectBookmark(original)

    // A reverted edit must not mask a newer URL while Remove bookmark
    // silently targets the other window's saved version.
    try await today.edit(field, original + "-temporary")
    try await today.edit(field, original)
    try await today.expectBookmark(original)
    let route = try await "#pane/today/" + today.activeTab()
    let detached = try await popTab(from: today, named: "Browser", route: route)
    try await detached.expectBookmark(original)
    try await detached.edit(field, approved)
    try await detached.click("Save bookmark")
    try await closePopout(route, usingButton: false)
    try await today.expectBookmark(approved)
    try await today.saved()
    let reopened = try await popTab(from: today, named: "Browser", route: route)
    guard reopened.view !== detached.view else { throw PaneFailure("Expected a fresh Browser popout.") }
    try await reopened.expectBookmark(approved)
    print("Verified the new bookmark in Today and a fresh popout after closing the editor")

    // Inspect the controls without writing the system clipboard or following a link.
    try await reopened.wait("Copy link without Open in browser in the Mac popout", """
      const card = document.querySelector('.pane-detached [aria-label="Browser bookmark"]')
      return location.hash === route && !!card && !card.querySelector('a[href]') &&
        Array.from(card.querySelectorAll('button')).some(button =>
          button.textContent.trim() === 'Copy link' && !button.disabled && button.getClientRects().length)
      """, ["route": route])

    // An actual draft, unlike a reverted edit, stays visible until the user
    // chooses which address to keep. Enter must not bypass that choice.
    let draftURL = "https://example.invalid/working-copy"
    let updated = "https://example.invalid/final-plan"
    try await today.edit(field, draftURL)
    try await reopened.edit(field, updated)
    try await reopened.click("Save bookmark")
    try await reopened.saved()
    try await today.wait("a bookmark conflict with no remove or save action", """
      const field = document.querySelector(selector)
      const form = field.form
      if (field.value !== draft || !form.querySelector('[role=alert]')?.innerText.includes(url)) return false
      if (Array.from(form.querySelectorAll('button')).some(button =>
        !button.disabled && ['Remove bookmark', 'Save bookmark'].includes(button.textContent.trim()))) return false
      form.requestSubmit()
      return true
      """, ["selector": field, "draft": draftURL, "url": updated])
    try await today.saved()
    try await today.click("Use saved address", in: right)
    try await today.expectBookmark(updated)
    try await reopened.expectBookmark(updated)
    try await closePopout(route, usingButton: true)
  }

  private func checkRename(_ today: PanePage, tab: String) async throws {
    let pending = "Tuesday café · 14:30"
    let approved = "Approved Wednesday"
    let dialog = "dialog.pane-name-dialog[open]"
    func rename(_ page: PanePage, _ name: String) async throws {
      try await page.click("Tab actions", in: right)
      try await page.click("Rename tab", in: right)
      try await page.edit(dialog + " input", name)
    }
    func verifyTitle(_ page: PanePage, _ name: String) async throws {
      try await page.wait("the original tab named " + name, """
        const tab = document.getElementById('pane-tab-' + id)
        return tab?.title === name && tab.getAttribute('aria-selected') === 'true' &&
          !document.querySelector('dialog[open]')
        """, ["name": name, "id": tab])
    }
    func conflict(hidden: Bool) async throws {
      try await today.wait("the pending name and safe action", """
        const field = document.querySelector(dialog + ' input')
        const alert = field?.form.querySelector('[role=alert]')?.textContent
        return field?.value === name && (hidden ?
          alert?.includes('no longer visible') && !!field.form.querySelector('button.primary:disabled') :
          alert?.includes(latest) && field.form.querySelector('button.primary')?.textContent.trim() === 'Replace name')
        """, ["dialog": dialog, "name": pending, "latest": approved, "hidden": hidden])
    }
    showSecondWindow()
    guard browsers.count == 2, browsers[1] !== today.view, secondWindow?.isVisible == true
    else { throw PaneFailure("Expected a second native workspace window.") }
    let other = PanePage(view: browsers[1])
    try await other.expectDocument(revision)
    try await rename(today, pending)
    try await rename(other, approved)
    try await other.click("Rename", in: dialog)
    try await verifyTitle(other, approved)
    try await conflict(hidden: false)
    // Submitting the form cannot substitute for choosing Replace name.
    _ = try await today.view.evaluateJavaScript("document.querySelector('dialog.pane-name-dialog form').requestSubmit()")
    try await today.saved()
    try await conflict(hidden: false)
    try await other.click("Close " + approved, in: right)
    try await conflict(hidden: true)
    try await other.click("Restore " + approved, in: ".pane-sidebar")
    try await verifyTitle(other, approved)
    try await conflict(hidden: false)
    try await today.click("Replace name", in: dialog)
    try await verifyTitle(today, pending)
    try await verifyTitle(other, pending)
    try await today.expectDocument(revision)
    try await today.saved()
    try await other.saved()
    _ = try await other.view.evaluateJavaScript("window.beforeReload = true")
    other.view.reload()
    try await other.wait("second window reload", "return !window.beforeReload && document.readyState === 'complete'")
    try await verifyTitle(other, pending)
    try await other.expectDocument(revision)
    try await today.wait("the unfinished chat after competing renames", """
      return document.querySelector(selector)?.value === text
      """, ["selector": composer, "text": draft])
  }

  fileprivate func exercisePanes() async throws {
    guard RelayOrigin.port != 14321, let bundle = Bundle(path: CommandLine.arguments[1])
    else { throw PaneFailure("A disposable local server and test app are required.") }
    let child = try RelayServer(installation: RelayInstallation(bundle: bundle), cli: nil)
    server = child
    defer {
      for browser in browsers { detach(browser) }
      child.stop()
    }
    try child.start(onReady: {}, onExit: {})
    for _ in 0..<200 where !child.ready { try await Task.sleep(nanoseconds: 50_000_000) }
    guard child.ready else { throw PaneFailure("Could not start the isolated Relay server.") }
    installMenu()
    window = makeWindow(title: "Today")
    loadWorkspace(in: window, route: "#personal")
    show(window)
    let today = PanePage(view: browsers[0])
    try await today.wait("an empty Today composer", """
      const field = document.querySelector(selector)
      if (field?.value !== '' || !document.querySelector('.relay-meta')?.textContent.includes('Chats stay')) return false
      window.originalComposer = field
      return true
      """, ["selector": composer])
    try await today.edit(composer, draft)
    try await today.click("Open panes")
    try await today.click("Split right")
    try await today.click("Open tab", in: right)
    try await today.click("Document", in: right + " .pane-action-list")
    try await today.edit(documentField, initial)
    try await today.expectDraft()
    try await today.click("Maximize pane", in: right)
    try await today.expectDocument(initial)
    try await today.click("Restore panes", in: right)
    try await today.expectDraft()
    try await today.saved()
    let tab = try await today.activeTab()
    let route = "#pane/today/" + tab
    let first = try await popDocument(from: today, route: route, text: initial)
    guard let original = first.view.window, let bounds = original.screen?.visibleFrame else {
      throw PaneFailure("The native document window is not on a screen.")
    }
    let frameName = original.frameAutosaveName
    let minimum = original.frameRect(forContentRect: NSRect(origin: .zero, size: original.contentMinSize))
    let size = NSSize(width: max(minimum.width, original.frame.width - 140),
      height: max(minimum.height, original.frame.height - 90))
    original.setFrame(NSRect(x: bounds.minX + min(24, bounds.width - size.width),
      y: bounds.minY + min(32, bounds.height - size.height), width: size.width, height: size.height),
      display: true)
    let placed = original.frame
    try await first.edit(documentField, revision)
    // Close immediately so the native close guard is responsible for pending work.
    try await closeDocument(route, usingButton: true)
    try await today.expectDocument(revision)
    try await today.expectDraft()
    let reopened = try await popDocument(from: today, route: route, text: revision)
    guard reopened.view !== first.view else { throw PaneFailure("Expected a fresh popout page.") }
    guard !frameName.isEmpty, reopened.view.window?.frameAutosaveName == frameName,
      let restored = reopened.view.window?.frame,
      abs(restored.minX - placed.minX) < 2, abs(restored.minY - placed.minY) < 2,
      abs(restored.width - placed.width) < 2, abs(restored.height - placed.height) < 2
    else {
      throw PaneFailure("Lost pane placement: \(placed) became \(String(describing: reopened.view.window?.frame)).")
    }
    print("Verified the reopened tab restored its own native size and position")
    try await closeDocument(route, usingButton: false)
    try await today.click("Return to workspace")
    try await today.expectDraft()
    try await today.saved()
    today.view.reload()
    try await today.wait("the unfinished chat after reload", """
      return !window.originalComposer && document.querySelector(selector)?.value === text
      """, ["selector": composer, "text": draft])
    try await today.click("Open panes")
    try await today.expectDocument(revision)
    try await today.wait("the document and unfinished chat after reloading Today", """
      return document.querySelector(selector)?.value === text &&
        document.querySelector(scope + ' [role=tab][aria-selected=true]')?.id === 'pane-tab-' + tab
      """, ["selector": composer, "text": draft, "scope": right, "tab": tab])
    try await checkBookmark(today)
    try await today.click("Close Browser", in: right)
    try await today.expectDocument(revision)
    try await today.saved()
    try await checkRename(today, tab: tab)
  }
}

@main @MainActor
struct PaneSmoke {
  static func main() {
    NSApplication.shared.setActivationPolicy(.prohibited)
    Task { @MainActor in
      do {
        try await Relay().exercisePanes()
        exit(0)
      } catch {
        FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
        exit(1)
      }
    }
    NSApp.run()
  }
}
