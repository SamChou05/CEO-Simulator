// Local scripted proposals. The native app and its server exit between phases.
extension Relay {
  fileprivate func runScenario(_ page: PanePage, phase: String, route: String) async throws {
    let pane = "[data-frame-pane][aria-label='Pane 1']"
    let projects = "nav[aria-label='Projects']"
    let message = "textarea[aria-label='Message']"
    let first = "June launch · Montréal"
    let second = "July launch · Québec"
    let privateNote = "Unsent staffing question — 12:30"

    func approve(_ text: String) async throws {
      try await page.click("Open tab", in: pane)
      try await page.click("Document", in: pane + " .pane-action-list")
      try await page.edit(documentField, text)
      try await page.saved()
      try await page.click("Ask across panes")
      try await page.edit(".pane-review textarea", "Mark this launch confirmed and put a chat on the right.")
      try await page.wait("select only this client's document", """
        const all = document.querySelector('.pane-review input[aria-label="All panes"]')
        if (!all) return false
        if (!all.checked) all.click()
        return all.checked
        """)
      try await page.click("Ask Relay")
      try await page.wait("review a split and the correct document", """
        const boxes = document.querySelectorAll('.pr-body input[type=checkbox]')
        if (boxes.length !== 2 || !document.querySelector('.pr-body')?.textContent.includes(text)) return false
        for (const el of boxes) if (!el.checked) el.click()
        return [...boxes].every(el => el.checked)
        """, ["text": text])
      try await page.click("Apply selected")
      try await page.expectDocument(text + " confirmed")
      try await page.saved()
    }

    if phase == "write" {
      try await page.click("Open panes")
      _ = try await page.view.evaluateJavaScript("""
        const original = window.fetch
        window.fetch = (input, ...options) => {
          if (input !== '/api/desks/pane-assist') return original(input, ...options)
          const {panes} = JSON.parse(options[0].body)
          if (panes.length !== 1 || panes[0].kind !== 'document') throw Error('Unexpected source')
          const {tab, revision, text, pane} = panes[0]
          return Promise.resolve(Response.json({result:{
            answer:'Mark the launch confirmed.', citations:[{tab,revision,quote:text}],
            edits:[{tab,revision,before:text,after:text+' confirmed'}],
            commands:[{type:'split',pane,kind:'chat',axis:'row'}]
          }}))
        }
        true
        """)
      try await approve(first)
      try await page.click("New project")
      try await page.edit(".pane-name-dialog input", "Willow")
      try await page.click("Create project")
      try await page.wait("a separate client", """
        return document.querySelector('nav[aria-label="Projects"] [aria-current]')?.textContent.trim() === 'Willow'
        """)
      try await approve(second)
      try await page.edit(right + " " + message, privateNote)
      try await page.saved()
    } else if phase == "read" {
      try await page.expectDocument(second + " confirmed")
      try await page.click("Main", in: projects)
      try await page.expectDocument(first + " confirmed")
      try await page.click("Undo changes")
      try await page.expectDocument(first)
      try await page.wait("original single pane in Main", "return document.querySelectorAll('[data-frame-pane]').length === 1")
      try await page.click("Willow", in: projects)
      try await page.expectDocument(second + " confirmed")
      try await page.click("Split below", in: pane)
      try await page.wait("only the document is still reversible", """
        return [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Undo text only')
        """)
    } else {
      try await page.expectDocument(second + " confirmed")
      try await page.click("Undo text only")
      try await page.expectDocument(second)
      try await page.wait("the new split and exact unsent draft", """
        return document.querySelectorAll('[data-frame-pane]').length === 3 &&
          [...document.querySelectorAll(selector)].some(el => el.value === note)
        """, ["selector": message, "note": privateNote])
      try await page.click("Main", in: projects)
      try await page.expectDocument(first)
    }
    try await checkOffline()
  }
}
