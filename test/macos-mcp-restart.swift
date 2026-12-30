// In a private Mac profile, exercise the public Microsoft Learn preset.
// Only Relay's server contacts the MCP endpoint. AI calls remain blocked.
extension Relay {
  fileprivate func runScenario(_ page: PanePage, phase: String, route: String) async throws {
    let modal = "dialog.mcp-dialog[open]"
    let first = "[data-frame-pane][aria-label='Pane 1']"
    let connected = ".mcp-connected"
    let unsent = "Unsent draft beside the public docs"
    let input = right + " textarea[aria-label='Message']"
    if phase == "write" {
      try await page.click("Run traces", in: ".desk-side")
      try await page.wait("recording initially disabled", """
        const box = document.querySelector('input[aria-label="Record run traces"]')
        if (!box || box.disabled || box.checked) return false
        box.click()
        return true
        """)
      try await page.wait("recording enabled in Today", """
        const box = document.querySelector('input[aria-label="Record run traces"]')
        return box?.checked && !box.disabled
        """)
      try await page.click("Close traces")
      try await page.click("Integrations", in: ".desk-side")
      try await page.click("Connect Microsoft Learn", in: modal)
      try await page.click("Permissions", in: modal)
      try await page.wait("search initially disabled", """
        const box = document.querySelector('.mcp-dialog input[aria-label="microsoft_docs_search"]')
        if (!box || box.disabled || box.checked) return false
        box.click()
        return true
        """)
      try await page.click("Save permissions", in: modal)
      try await page.wait("search permission saved", """
        return document.querySelector('.mcp-dialog article')?.innerText.includes('1 of 2')
        """)
      try await page.click("Close integrations", in: modal)
      try await page.click("Open panes")
      try await page.click("Split right", in: first)
      try await page.edit(input, unsent)
      try await page.click("Open tab", in: first)
      try await page.click("Connected app", in: first)
      try await page.click("Read from app", in: connected)
      try await page.edit(".mcp-reader input", "Excel Window FreezePanes property")
      try await page.click("Run read tool", in: connected)
      try await page.wait("public search result", """
        const result = document.querySelector('pre.mcp-result')
        return !!result?.dataset.paneOwner && /FreezePanes/i.test(result.textContent)
        """)
    } else {
      try await page.wait("separate unsent draft", """
        return document.querySelector(selector)?.value === draft
        """, ["selector":input, "draft":unsent])
      try await page.click("Switch workspace · Today")
      try await page.click("Run traces", in: ".pane-space")
      try await page.wait("MCP trace after restart", """
        const runs = document.querySelectorAll('details.trace-run')
        const box = document.querySelector('input[aria-label="Record run traces"]')
        return box?.checked && runs.length === 1 && /Read · MCP/i.test(runs[0].innerText) &&
          /succeeded/i.test(runs[0].innerText) && !/FreezePanes/i.test(runs[0].innerText)
        """)
      try await page.click("Close traces")
      try await page.click("Switch workspace · Today")
      try await page.click("Integrations", in: connected)
      try await page.wait("no grants or results after restart", """
        const row = document.querySelector('dialog.mcp-dialog[open] article')
        return row?.innerText.includes('Microsoft Learn') && row.innerText.includes('Reconnect') &&
          row.innerText.includes('0 of 0') && !document.querySelector('pre.mcp-result')
        """)
      try await page.click("Disconnect", in: modal)
      try await page.click("Confirm disconnect", in: modal)
      try await page.wait("removal", """
        return document.querySelector('dialog.mcp-dialog[open]')?.innerText.includes('No servers connected')
        """)
      try await page.click("Close integrations", in: modal)
    }
    try await page.saved()
    try await checkOffline()
  }
}
