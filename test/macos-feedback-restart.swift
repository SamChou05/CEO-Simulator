// Appended only to the private restart fixture. Simulate the same ordinary
// review before and after acceptance. Never supply the feedback in the snapshot.
private let reviewSnapshot = """
  (() => {
    const cwd = '/fixture/Atlas', result = 'Added the chart.';
    const project = {
      id: 'Atlas', name: 'Atlas', cwd, branch: 'main', notes: [], events: [], messages: [],
      workers: [{id: 'QA', name: 'QA', role: 'Engineer', skin: 0, chat: []}],
      issues: [{id: 'review', kind: 'review', title: 'Inspect result', worker: 'QA',
        task: 'chart', at: 1000, reason: 'Ship', result}],
      tasks: [{id: 'chart', title: 'Prepare chart', worker: 'QA', status: 'blocked',
        assignmentVersion: 'v1', deps: [], context: '', expected: '', at: 100, result, review: true,
        attempts: [{id: 'first', worker: 'QA', turn: 'turn', cwd, startedAt: 200,
          endedAt: 990, status: 'completed'}]}]
    };
    if (\(CommandLine.arguments[3] == "resolved" ? "true" : "false")) {
      project.issues[0].closed = 'Accept result';
      project.issues[0].acceptance = {at: 1100, attempt: 'first', decisions: []};
      project.tasks[0].status = 'done';
    }
    const state = JSON.stringify({projects: [project], online: true, signedIn: true});
    window.EventSource = class {
      set onmessage(handler) { handler({data: state}); }
      close() {}
    };
    const send = window.fetch.bind(window);
    window.fetch = (input, options) => {
      const url = new URL(input.url || input, location.href);
      if (url.origin === location.origin && url.pathname === '/api/state')
        return Promise.resolve(new Response(state, {headers: {'Content-Type': 'application/json'}}));
      if (url.pathname === '/api/action') {
        window.webkit.messageHandlers.feedbackProbe.postMessage('Unexpected review action');
        return Promise.reject(Error('Unexpected action during feedback recovery'));
      }
      return send(input, options);
    };
    sessionStorage.setItem('relay:desk', 'coding');
    window.openFeedback = () => new Promise((resolve, reject) => {
      const request = indexedDB.open('relay-review-feedback');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    window.restoreButtons = () => Array.from(document.querySelectorAll('.rd-issue button')).filter(
      el => (el.getAttribute('aria-label') || el.textContent.trim()) === 'Restore feedback');
  })();
  """

private let feedbackField = ".rd-issue textarea"
private let firstFeedback = "  Correct the café totals.\nKeep the chart."
private let lastFeedback = firstFeedback + "\n\n  Include Montréal · 5 × 4 ☕️  \n"

@MainActor private final class FeedbackProbe: NSObject, WKScriptMessageHandler {
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    switch message.body as? String {
    case "blocked": print("Final feedback edit blocked immediate quit")
    case "ready": print("Native quit cleared after the feedback write")
    default: probeFailure("Unexpected review action during feedback recovery.")
    }
  }
}

// The harness calls configureProbe inside Relay.loadWorkspace. Extend its
// global configuration here so the very first snapshot is always the review.
@MainActor private let configureRestart = configureProbe

extension Relay {
  private func configureProbe(_ configuration: WKWebViewConfiguration) {
    configureRestart(configuration)
    configuration.userContentController.add(FeedbackProbe(), name: "feedbackProbe")
    configuration.userContentController.addUserScript(WKUserScript(
      source: reviewSnapshot, injectionTime: .atDocumentStart, forMainFrameOnly: true))
  }

  fileprivate func runScenario(_ page: PanePage, phase: String, route: String) async throws {
    let view = page.view
    try await page.wait("Inbox for the simulated ordinary review", """
      if (!window.restoreButtons) return false;
      const inbox = Array.from(document.querySelectorAll('nav button, button[aria-label^="Open inbox"]')).find(el =>
        el.getClientRects().length && (el.textContent.trim().startsWith('Inbox') ||
          el.getAttribute('aria-label')?.startsWith('Open inbox')));
      if (!inbox) {
        // The compact window has no Inbox shortcut once the review closes.
        document.querySelector('button[title="Show sidebar"]')?.click();
        return false;
      }
      inbox.click();
      return true;
      """)
    // Only in the disposable test binary. A reload within one WebContent
    // process is insufficient evidence of on-device persistence.
    let key = "_webProcessIdentifier"
    guard view.responds(to: NSSelectorFromString(key)),
      let pid = view.value(forKey: key) as? NSNumber, pid.intValue > 0
    else { throw PaneFailure("Could not identify the fixture WebContent process.") }
    print("Relay PID \(ProcessInfo.processInfo.processIdentifier), WebContent PID \(pid)")
    if route == "resolved" {
      try await page.click("Resolved")
      try await page.wait("the Atlas review receipt", """
        const rows = document.querySelectorAll('.decision-row');
        if (rows.length !== 1 || !rows[0].textContent.includes('Inspect result')) return false;
        rows[0].click();
        return true;
        """)
      try await page.wait("closed review offers a private copy without prefilled feedback", """
        const panel = document.querySelector('.rd-issue');
        return panel?.innerText.includes('View feedback') && !panel.textContent.includes('Montréal')
          && !panel.querySelector('textarea') && !window.restoreButtons().length;
        """)
      try await page.click("View feedback", in: ".rd-issue")
      try await page.wait("exact read-only feedback without an available decision", """
        const panel = document.querySelector('.rd-issue');
        const buttons = Array.from(panel.querySelectorAll('button'), button => button.innerText.trim());
        return panel.querySelector('[aria-label="Local feedback"] .rd-copy')?.textContent === text && !panel.querySelector('textarea')
          && buttons.includes('Copy feedback')
          && !buttons.some(name => ['Accept result', 'Send back', 'Restore feedback'].includes(name));
        """, ["text": lastFeedback])
      try await page.click("Dismiss feedback", in: ".rd-issue")
      try await page.wait("dismissed feedback removed from storage", """
        const panel = document.querySelector('.rd-issue');
        if (!panel || panel.querySelector('[aria-label="Local feedback"]') || panel.textContent.includes('Montréal')) return false;
        const db = await window.openFeedback();
        const request = db.transaction('feedback').objectStore('feedback').count();
        db.close();
        return await new Promise((resolve, reject) => {
          request.onsuccess = () => resolve(request.result === 0);
          request.onerror = () => reject(request.error);
        });
        """)
      try await checkOffline()
      return
    }
    try await page.wait("one pending Atlas result", """
      const rows = document.querySelectorAll('.decision-row');
      if (rows.length !== 1 || !rows[0].textContent.includes('Inspect result')) return false;
      rows[0].click();
      return true;
      """)
    try await page.wait("editable Request changes for the completed chart", """
      const field = document.querySelector(selector);
      return !!field?.getClientRects().length && !field.disabled && !field.readOnly &&
        field.labels[0].textContent.includes('Request changes') && field.value === '' &&
        document.querySelector('.rd-issue').innerText.includes('Added the chart.');
      """, ["selector": feedbackField])
    if phase == "write" {
      try await page.edit(feedbackField, firstFeedback)
      try await page.wait("initial feedback committed on this device", """
        return document.querySelector('.rd-issue').innerText.includes('Feedback saved on this device');
        """)
      try await checkOffline()
      // A real reader holds the store until the first native quit poll, so
      // even fast machines must wait for the final replacement to commit.
      _ = try await view.callAsyncJavaScript("""
        const db = await window.openFeedback();
        const tx = db.transaction('feedback', 'readonly');
        const store = tx.objectStore('feedback');
        let waiting = true;
        const hold = () => { if (waiting) store.count().onsuccess = hold; };
        hold();
        db.close();
        const field = document.querySelector(selector);
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, text);
        field.dispatchEvent(new Event('input', {bubbles:true}));
        if (field.value !== text || window.assistAttempts)
          throw Error('Unexpected action or lost feedback.');
        window.addEventListener('relay:can-quit', event => {
          waiting = false;
          window.webkit.messageHandlers.feedbackProbe.postMessage(event.defaultPrevented ? 'blocked' : 'ready');
        });
        """, arguments: ["selector": feedbackField, "text": lastFeedback], in: nil, contentWorld: .page)
    } else {
      try await page.wait("one empty editor and one Restore feedback button", """
        const fields = document.querySelectorAll(selector);
        const buttons = window.restoreButtons();
        return fields.length === 1 && fields[0].value === '' &&
          buttons.length === 1 && !!buttons[0].getClientRects().length;
        """, ["selector": feedbackField])
      try await page.click("Restore feedback", in: ".rd-issue")
      try await page.wait("the exact last edit without sending or approving", """
        const field = document.querySelector(selector);
        return field?.value === text && !field.disabled && !field.readOnly &&
          window.restoreButtons().length === 0 &&
          ['Send back', 'Accept result'].every(name => Array.from(document.querySelectorAll('.rd-issue button'))
            .some(el => el.textContent.trim() === name && !el.disabled && el.getClientRects().length));
        """, ["selector": feedbackField, "text": lastFeedback])
      try await page.wait("one feedback copy after restore", """
        const db = await window.openFeedback();
        const request = db.transaction('feedback').objectStore('feedback').count();
        db.close();
        return await new Promise((resolve, reject) => {
          request.onsuccess = () => resolve(request.result === 1);
          request.onerror = () => reject(request.error);
        });
        """)
      try await checkOffline()
    }
  }
}
