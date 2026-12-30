// Compiled only into the isolated Mac pane fixture. Hold the real UI request
// locally, including its AbortSignal, and never contact a provider.
@MainActor private func configurePaneChat(_ configuration: WKWebViewConfiguration) {
  configuration.websiteDataStore = paneTestStore
  configuration.userContentController.addUserScript(WKUserScript(source: """
    const send = window.fetch.bind(window);
    const probe = window.chatProbe = { calls: [], aborted: false, blocked: 0 };
    window.fetch = (input, options) => {
      const url = new URL(input.url || input, location.href);
      if (url.origin === location.origin && url.pathname === '/api/desks/routine-assist') {
        probe.calls.push(JSON.parse(options.body));
        return new Promise((resolve, reject) => {
          const abort = () => {
            probe.aborted = true;
            reject(new DOMException('Chat canceled', 'AbortError'));
          };
          if (options.signal?.aborted) return abort();
          options.signal?.addEventListener('abort', abort, {once:true});
          probe.reply = text => {
            options.signal?.removeEventListener('abort', abort);
            resolve(Response.json({result: {text}}));
          };
        });
      }
      if (url.origin !== location.origin || url.pathname.endsWith('-assist')) {
        probe.blocked++;
        return Promise.reject(Error('Offline pane chat test'));
      }
      return send(input, options);
    };
    """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
}

private let messageField = "textarea[aria-label='Message']"
private let question = "When does the Montréal café open?"
private let answer = "On Friday at 10:30."
private let followUp = "  Keep the sign bilingual.\nCheck Saturday too.  "
private let otherDraft = "  Private budget note for another project.  "

extension PanePage {
  func expectChat(_ label: String, draft: String, exchange: [String]) async throws {
    try await wait(label, """
      const field = document.querySelector(selector);
      const rows = document.querySelectorAll('.pane-tool-transcript li');
      return !!field?.getClientRects().length && field.value === draft &&
        rows.length === exchange.length && exchange.every((text, i) =>
          rows[i].dataset.role === (i ? 'assistant' : 'user') && rows[i].querySelector('p').textContent === text);
      """, ["selector": messageField, "draft": draft, "exchange": exchange])
  }

  func checkCalls(owner: Bool) async throws {
    let valid = try await view.callAsyncJavaScript("""
      const {calls, aborted, blocked} = window.chatProbe;
      return !aborted && !blocked && (owner
        ? calls.length === 1 && calls[0].mode === 'chat' && calls[0].prompt === prompt && calls[0].history.length === 0
        : calls.length === 0);
      """, arguments: ["owner": owner, "prompt": question], in: nil, contentWorld: .page)
    guard valid as? Bool == true else { throw PaneFailure("Unexpected request, cancellation or project context.") }
  }
}

extension Relay {
  fileprivate func exerciseChat(_ today: PanePage) async throws {
    try await today.click("Open panes")
    try await today.click("Split right")
    try await today.edit(messageField, question)
    try await today.saved()
    let route = try await "#pane/today/" + today.activeTab()
    try await today.click("Send", in: right)
    try await today.wait("held simulated reply for the original chat", """
      return window.chatProbe.calls.length === 1 && !!window.chatProbe.reply;
      """)
    let popout = try await popTab(from: today, named: "Chat", route: route)
    try await popout.wait("the same pending prompt in a separate window", """
      return location.hash === route && document.querySelector('.pane-detached [data-role=user] p')?.textContent === prompt;
      """, ["route": route, "prompt": question])
    // Even implicit submission in the second window must not resend the prompt.
    _ = try await popout.view.evaluateJavaScript("document.querySelector('.pane-tool-compose').requestSubmit()")
    try await today.edit(messageField, followUp)
    try await popout.expectChat("the pending follow-up in the popout", draft: followUp, exchange: [question])

    try await today.click("New project", in: ".pane-sidebar")
    try await today.edit("dialog.pane-name-dialog input", "Budget")
    try await today.click("Create project", in: "dialog.pane-name-dialog")
    try await today.expectChat("a new chat with no transferred content", draft: "", exchange: [])
    try await today.edit(messageField, otherDraft)
    try await today.click("Main", in: ".pane-sidebar")
    try await today.expectChat("the original unsent follow-up after returning", draft: followUp, exchange: [question])
    // Leaving panes unmounts the originating editor without closing its tab.
    try await today.click("Return to workspace")
    try await today.click("Open panes")
    try await today.expectChat("the pending follow-up after reopening panes", draft: followUp, exchange: [question])
    let aborted = try await today.view.evaluateJavaScript("chatProbe.aborted") as? Bool
    let duplicate = try await popout.view.evaluateJavaScript("chatProbe.calls.length") as? Int
    guard aborted == false, duplicate == 0 else {
      throw PaneFailure("Owner aborted: \(aborted != false). Popout sends: \(duplicate ?? -1).")
    }
    try await today.wait("only the owner can cancel", """
      return Array.from(document.querySelectorAll('.pane-tool-compose button')).some(button =>
        button.textContent.trim() === 'Cancel request' && !button.disabled && button.getClientRects().length);
      """)
    try await popout.wait("the detached chat is waiting with Send disabled", """
      const form = document.querySelector('.pane-tool-compose');
      return form.innerText.includes('Waiting for Codex in another window') && !form.innerText.includes('Cancel request') &&
        !!form.querySelector('button[type=submit]:disabled');
      """)

    _ = try await today.view.callAsyncJavaScript("chatProbe.reply(text)", arguments: ["text": answer],
      in: nil, contentWorld: .page)
    try await today.expectChat("the answer and intact follow-up in Main", draft: followUp, exchange: [question, answer])
    try await popout.expectChat("the same answer and follow-up in the popout", draft: followUp, exchange: [question, answer])
    try await popout.wait("the detached chat can send again after the reply", """
      return !!document.querySelector('.pane-tool-compose button[type=submit]:enabled');
      """)
    try await today.saved()
    try await today.click("Budget", in: ".pane-sidebar")
    try await today.expectChat("the other project kept only its own draft", draft: otherDraft, exchange: [])
    try await today.checkCalls(owner: true)
    try await popout.checkCalls(owner: false)
    print("Verified one simulated request across both windows")
  }
}
