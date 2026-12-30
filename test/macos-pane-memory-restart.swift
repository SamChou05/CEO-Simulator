// Run the production UI, SQLite store and local API. Observe the recall
// response as well as the visible disclosure. Never submit the pane request.
extension Relay {
  fileprivate func runScenario(_ page: PanePage, phase: String, route: String) async throws {
    let original = "For Juniper's private launch, put staffing blockers ahead of progress."
    let shared = "List blockers before progress."
    let message = "Compare blockers and progress for the launch."
    let memory = "dialog.memory-dialog[open]"
    let lookup = "dialog.memory-recall[open]"
    let review = "dialog.pane-review[open]"
    let workspaces = "[aria-label='Workspaces']"

    func openMemory(_ name: String) async throws {
      try await page.click(name, in: workspaces)
      try await page.wait("switching to \(name)", """
        return document.querySelector('.space-links [aria-current=page]')?.textContent.trim() === name
        """, ["name": name])
      try await page.click("Memory", in: workspaces)
      try await page.wait("loaded memory for \(name)", """
        const dialog = document.querySelector(selector)
        return dialog?.querySelector('.memory-header p')?.textContent.startsWith(name + ' · ') &&
          !!dialog.querySelector('.memory-settings')
        """, ["name": name, "selector": memory])
    }

    func enable(_ label: String) async throws {
      try await page.wait("\(label) initially off", """
        const input = document.querySelector(selector + ' input[aria-label="' + label + '"]')
        if (!input || input.disabled || input.checked) return false
        input.scrollIntoView({block:'center'})
        input.click()
        return true
        """, ["label": label, "selector": memory])
      try await page.wait("\(label) saved", """
        const input = document.querySelector(selector + ' input[aria-label="' + label + '"]')
        return input?.checked && !input.disabled
        """, ["label": label, "selector": memory])
    }

    if phase == "write" {
      try await openMemory("Today")
      try await enable("Learn from this workspace")
      try await page.click("Add preference", in: memory)
      try await page.edit(memory + " textarea[aria-label='Preference or correction']", original)
      try await page.click("Save preference", in: memory)
      try await page.click("Share", in: memory)
      try await page.edit(memory + " textarea[aria-label='General wording']", shared)
      try await page.click("Preview sharing", in: memory)
      try await page.wait("only general wording in the sharing preview", """
        const section = document.querySelector('.memory-review')
        return section?.querySelector('.memory-sample')?.textContent === shared &&
          !section.textContent.includes("Juniper")
        """, ["shared": shared])
      try await page.click("Confirm sharing", in: memory)
      try await page.wait("approved personal copy beside the private original", """
        const rows = [...document.querySelectorAll('.memory-item')]
        const has = (scope, text) => rows.some(row =>
          row.querySelector('.memory-scope')?.dataset.shared === scope &&
          row.querySelector('.memory-text')?.textContent === text)
        return rows.length === 2 && has('true', shared) && has('false', original)
        """, ["original": original, "shared": shared])
      try await page.click("Close memory", in: memory)
      try await openMemory("Operations")
      try await enable("Use memory here")
      try await page.click("Close memory", in: memory)
    } else {
      try await openMemory("Operations")
      try await page.wait("separate read consent and no local copies after restart", """
        const box = document.querySelector('.memory-settings')
        return box?.querySelector('input[aria-label="Use memory here"]')?.checked &&
          !box.querySelector('input[aria-label="Learn from this workspace"]').checked &&
          !!document.querySelector('.memory-empty')
        """)
      try await page.click("Close memory", in: memory)
      try await page.click("Open panes")
      try await page.click("Ask across panes")
      try await page.edit(review + " textarea", message)
      _ = try await page.view.evaluateJavaScript("""
        const fetchWithOfflineGuard = window.fetch
        window.fetch = async (input, ...args) => {
          const response = await fetchWithOfflineGuard(input, ...args)
          if (input === '/api/desks/memory' && JSON.parse(args[0].body).action === 'recall')
            window.lookupResult = await response.clone().json()
          return response
        }
        true
        """)
      try await page.click("Use memory", in: review)
      if phase == "read" {
        try await page.wait("one unchecked shared preference without client details or private source links", """
          const panel = document.querySelector(selector)
          const rows = window.lookupResult?.result?.items
          const input = panel?.querySelector('input[aria-label="Include preference 1"]')
          if (!input || input.checked || input.disabled || rows?.length !== 1 ||
              rows[0].scope !== 'personal' || rows[0].space !== 'operations' || rows[0].sources.length ||
              rows[0].text !== shared || panel.querySelector('.memory-recall-text')?.textContent !== shared ||
              /Juniper|staffing|today/i.test(panel.textContent + JSON.stringify(window.lookupResult))) return false
          input.click()
          return true
          """, ["shared": shared, "selector": lookup])
        try await page.click("Done", in: lookup)
        try await page.wait("only approved wording in the pane preview", """
          const details = [...document.querySelectorAll('.pane-review details')].find(el =>
            el.querySelector('summary')?.textContent === 'Preview data for Codex')
          if (!details) return false
          if (!details.open) details.querySelector('summary').click()
          const raw = details.querySelector('pre').textContent
          const preview = JSON.parse(raw)
          return preview.prompt === message && preview.panes.length === 0 &&
            JSON.stringify(preview.memory) === JSON.stringify([shared]) && !/Juniper|staffing|today/i.test(raw)
          """, ["shared": shared, "message": message])
      } else {
        try await page.wait("revoked copy is unavailable after restart", """
          const panel = document.querySelector(selector)
          return window.lookupResult?.result?.items?.length === 0 &&
            panel?.textContent.includes('No matching memories available') && !panel.querySelector('input')
          """, ["selector": lookup])
        try await page.click("Done", in: lookup)
      }
      try await page.edit(review + " textarea", "")
      try await page.click("Close pane review")
      try await page.click("Return to workspace")
      if phase == "read" {
        try await openMemory("Today")
        try await page.click("Revoke", in: memory)
        try await page.click("Confirm revoke", in: memory)
        try await page.wait("private preference remains after revocation", """
          const rows = document.querySelectorAll('.memory-item')
          return rows.length === 1 && rows[0].querySelector('.memory-text').textContent === original
          """, ["original": original])
        try await page.click("Close memory", in: memory)
      }
    }
    try await page.saved()
    try await checkOffline()
  }
}
