// Appended only to a temporary copy of desktop/Relay.swift.
private let firstQuestion = "  Which launch dates still need sign-off?\nKeep the café note.  "
private let initialSecond = "Check the announcement."
private let secondQuestion = "Check the announcement schedule.\n\n確認が必要です。\n"
private let sample = "Lantern Desk launch"
private let draftSelector = "dialog.linked-workspace[open] .linked-request textarea"
private let resumeSelector = ".linked-draft-recovery button"
private let sourceSelector = "input[aria-label='Include Launch Lantern Desk']"

@MainActor private func configureQuestions(_ configuration: WKWebViewConfiguration) {
  guard #available(macOS 14.0, *), let identifier = UUID(uuidString: CommandLine.arguments[2])
  else { fatalError("Missing isolated WebKit store.") }
  configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: identifier)
  configuration.userContentController.addUserScript(WKUserScript(source: """
    window.freshQuestions = !Object.keys(sessionStorage).some(k => k.startsWith('relay:linked-prompt:'));
    window.questionCopies = async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('relay-linked-questions', 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const rows = await new Promise((resolve, reject) => {
        const request = db.transaction('questions').objectStore('questions').getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      db.close();
      return rows;
    };
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(name, mode, options) {
      const tx = transaction.apply(this, arguments);
      if (this.name === 'relay-linked-questions' && mode === 'readwrite' &&
          options?.durability === 'strict' && window.committed)
        tx.addEventListener('complete', window.committed);
      return tx;
    };
    window.mockCount = 0;
    window.unexpected = 0;
    const send = window.fetch.bind(window);
    window.fetch = (input, options) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const method = options?.method || input.method || 'GET';
      if (url.origin === location.origin && method === 'GET' && !url.pathname.includes('assist'))
        return send(input, options);
      // Give the first window a real, checked review control. The synthetic
      // response is assembled here and no assistant request reaches Relay.
      if (window.primeReview && url.origin === location.origin &&
          url.pathname === '/api/desks/linked-assist' && method === 'POST') {
        window.primeReview = false;
        const {prompt, items} = JSON.parse(options.body);
        if (prompt === 'Review the sample' && items.length === 1 && items[0].title === 'Launch Lantern Desk') {
          window.mockCount++;
          const { id, revision } = items[0];
          return Promise.resolve(Response.json({result:{
            answer:'Review the announcement.',
            citations:[{id, revision, quote:'desktop reading-list app'}],
            changes:[{id, revision, patch:{status:'Reviewed'}, reason:'Check the sample.'}]
          }}));
        }
      }
      window.unexpected++;
      return Promise.reject(Error('Unexpected request during offline question recovery'));
    };
    """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
}

private struct QuestionFailure: LocalizedError {
  let errorDescription: String?
  init(_ text: String) { errorDescription = text }
}

@MainActor private struct QuestionWindow {
  let view: WKWebView
  let role: String

  func wait(_ label: String, _ script: String, _ values: [String: Any] = [:]) async throws {
    for _ in 0..<120 {
      if RelayOrigin.accepts(view.url), !view.isLoading {
        let result = try await view.callAsyncJavaScript(script, arguments: values, in: nil, contentWorld: .page)
        if result as? Bool == true { return }
      }
      try await Task.sleep(for: .milliseconds(100))
    }
    let diagnostics = try? await view.evaluateJavaScript("""
      JSON.stringify({state:document.readyState, locks:!!navigator.locks, mock:window.mockCount,
        unexpected:window.unexpected,
        choices:document.querySelectorAll('.linked-draft-recovery button').length,
        warnings:document.querySelectorAll('.linked-draft-warning').length,
        projects:document.querySelector('.linked-picker')?.options.length,
        open:!!document.querySelector('.linked-workspace[open]')})
      """) as? String
    throw QuestionFailure(role + " timed out at " + label + " " + (diagnostics ?? ""))
  }

  func click(_ selector: String, _ label: String = "") async throws {
    try await wait("click " + selector + " " + label, """
      const button = Array.from(document.querySelectorAll(selector)).find(b =>
        !label || (b.getAttribute('aria-label') || b.textContent.trim()) === label);
      if (!button || button.disabled) return false;
      button.click();
      return true;
      """, ["selector": selector, "label": label])
  }

  func openProject() async throws {
    try await wait("saved sample", """
      const picker = document.querySelector('.linked-picker');
      const match = Array.from(picker?.options || []).find(o => o.textContent.trim() === name);
      if (!match) return false;
      picker.value = match.value;
      picker.dispatchEvent(new Event('change', {bubbles:true}));
      return true;
      """, ["name": sample])
    try await checkText("")
  }

  func fill(_ text: String) async throws {
    try await wait("editable question", """
      const field = document.querySelector(selector);
      if (!field || field.disabled || field.readOnly) return false;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, text);
      field.dispatchEvent(new Event('input', {bubbles:true}));
      return true;
      """, ["selector": draftSelector, "text": text])
  }

  func checkText(_ text: String) async throws {
    try await wait("exact editable question and no inherited review or selected data", """
      const field = document.querySelector(selector);
      return window.freshQuestions && !window.unexpected && !window.mockCount && field?.value === text &&
        !field.disabled && !field.readOnly &&
        !document.querySelector('.linked-request input:checked, .linked-answer, .linked-proposal, .linked-draft-warning') &&
        document.querySelector('.linked-request-summary')?.textContent.includes('0 of 3 records selected') &&
        document.querySelector('.lk-top button:last-child')?.disabled;
      """, ["selector": draftSelector, "text": text])
  }

  func checkCopies(_ second: String = secondQuestion) async throws {
    try await wait("two text-only recovery copies", """
      const rows = await window.questionCopies();
      return rows.length === 2 && rows.every(row =>
        Object.keys(row).sort().join(',') === 'at,text' && Number.isSafeInteger(row.at)) &&
        expected.every(text => rows.some(row => row.text === text));
      """, ["expected": [firstQuestion, second]])
  }
}

extension Relay {
  @available(macOS 14.0, *)
  fileprivate func exerciseQuestions(_ bundle: Bundle, _ identifier: UUID, writing: Bool) async throws {
    installMenu()
    window = makeWindow(title: "Linked questions")
    window.setContentSize(NSSize(width: 1024, height: 640))
    let child = try RelayServer(installation: RelayInstallation(bundle: bundle), cli: nil)
    server = child
    defer {
      for browser in browsers { detach(browser) }
      child.stop()
    }
    try child.start(onReady: {}, onExit: { [self] in
      guard quitting && child.stopping && !child.running else { return }
      print("Native quit stopped the server with zero provider submissions.")
      fflush(stdout)
      serverExited()
    })
    for _ in 0..<200 where !child.ready { try await Task.sleep(for: .milliseconds(50)) }
    guard child.ready && child.running else { throw QuestionFailure("Offline Relay failed to start.") }
    showWorkspace()
    let first = QuestionWindow(view: browsers[0], role: "First window")
    if writing {
      try await first.click("button", "Import a plan")
      try await first.click("dialog.linked-import button", "Try a sample plan")
      try await first.wait("sample name", """
        const input = document.querySelector('dialog.linked-import .linked-import-name input');
        if (!input || !document.querySelector('.linked-import-preview')) return false;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, name);
        input.dispatchEvent(new Event('input', {bubbles:true}));
        return true;
        """, ["name": sample])
      try await first.click("dialog.linked-import button", "Create workspace")
      try await first.checkText("")
      try await first.fill("Review the sample")
      try await first.click(sourceSelector)
      _ = try await first.view.evaluateJavaScript("window.primeReview = true")
      try await first.click(".linked-request button", "Ask Relay")
      try await first.click("input[aria-label='Apply changes to Launch Lantern Desk']")
      try await first.wait("locally simulated pending approval", """
        return window.mockCount === 1 && !!document.querySelector('.linked-proposal input:checked') &&
          !!document.querySelector('.linked-request input:checked');
        """)
      try await first.fill(firstQuestion)
    } else {
      try await first.openProject()
      try await first.checkCopies()
    }

    guard let menu = NSApp.windowsMenu, menu.indexOfItem(withTitle: "Show Second Window") >= 0
    else { throw QuestionFailure("Missing Show Second Window.") }
    let index = menu.indexOfItem(withTitle: "Show Second Window")
    menu.performActionForItem(at: index)
    secondWindow?.orderOut(nil)
    guard browsers.count == 2, browsers[1] !== first.view, browsers[1].window === secondWindow,
      browsers.allSatisfy({ $0.configuration.websiteDataStore.identifier == identifier })
    else { throw QuestionFailure("Expected two native windows in the isolated store.") }
    let second = QuestionWindow(view: browsers[1], role: "Second window")
    try await second.openProject()

    if writing {
      try await second.click("input[aria-label='Include Prepare the announcement']")
      try await second.fill(initialSecond)
      try await second.checkCopies(initialSecond)
      secondWindow?.close()
      menu.performActionForItem(at: index)
      secondWindow?.orderOut(nil)
      guard browsers.count == 2, browsers[1] === second.view else { throw QuestionFailure("Lost the second window.") }
      for (editor, text) in [(first, firstQuestion), (second, initialSecond)] {
        try await editor.wait("independent unsent text and pending source choices", """
          return document.querySelector(selector)?.value === text &&
            document.querySelectorAll('.linked-request input:checked').length === 1 &&
            !!document.querySelector('.linked-proposal input:checked') === pending &&
            !document.querySelector('.linked-draft-recovery, .linked-draft-warning');
          """, ["selector": draftSelector, "text": text, "pending": editor.view === first.view])
      }
      print("Two independent unsent questions retained while a simulated review remained unapproved.")
    } else {
      for editor in [first, second] {
        try await editor.wait("manual recovery without revealing text", """
          return document.querySelectorAll(selector).length === 2 &&
            !texts.some(text => document.body.innerText.includes(text.trim().split('\\n')[0]));
          """, ["selector": resumeSelector, "texts": [firstQuestion, secondQuestion]])
      }
      // Newest question is offered first. Select a source beforehand to verify
      // that even a current-window selection is cleared by explicit recovery.
      try await first.click(sourceSelector)
      try await first.click(resumeSelector)
      try await first.checkText(secondQuestion)
      try await second.click(".lk-top button", "Today")
      try await second.openProject()
      try await second.wait("only the unclaimed question remains", """
        return document.querySelectorAll(selector).length === 1;
        """, ["selector": resumeSelector])
      try await second.click(resumeSelector)
      try await second.checkText(firstQuestion)
      try await first.checkCopies()
      print("Both exact questions recovered with no carried record selections, approvals or applied edits.")
    }
    for editor in [first, second] {
      let expected = writing && editor.view === first.view ? 1 : 0
      try await editor.wait("no provider submissions", """
        return window.unexpected === 0 && window.mockCount === expected;
        """, ["expected": expected])
    }
    if writing {
      // The final edit must veto quit synchronously. For the crash probe exit
      // directly after its strict transaction, without an AppKit shutdown.
      let abrupt = CommandLine.arguments[3] == "abrupt"
      let guarded = try await second.view.callAsyncJavaScript("""
        const field = document.querySelector(selector);
        const finished = new Promise(resolve => window.committed = resolve);
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, text);
        field.dispatchEvent(new Event('input', {bubbles:true}));
        if (window.dispatchEvent(new Event('relay:can-quit', {cancelable:true}))) return false;
        if (abrupt) await finished;
        return !window.unexpected;
        """, arguments: ["selector": draftSelector, "text": secondQuestion, "abrupt": abrupt],
        in: nil, contentWorld: .page)
      guard guarded as? Bool == true else { throw QuestionFailure("Pending question did not guard quit.") }
      if abrupt {
        print("Stopped immediately after strict commit.")
        fflush(stdout)
        _exit(0)
      }
    }
    // Let AppKit finish terminating WebKit through the shipping delegate and
    // serverExited callback. Exiting the process directly can lose pending writes.
    NSApp.delegate = self
    // Enter the modal quit loop from an AppKit event, leaving the main queue
    // free to receive the server's termination callback.
    await withCheckedContinuation { continuation in
      RunLoop.main.perform {
        MainActor.assumeIsolated { NSApp.terminate(nil) }
        continuation.resume()
      }
    }
    throw QuestionFailure("Native termination was canceled.")
  }
}

@main @MainActor
struct QuestionCheck {
  static func main() {
    NSApplication.shared.setActivationPolicy(.prohibited)
    Task { @MainActor in
      do {
        let args = CommandLine.arguments
        guard #available(macOS 14.0, *), args.count == 4,
          RelayOrigin.port != 14321, let bundle = Bundle(path: args[1]),
          let identifier = UUID(uuidString: args[2])
        else { throw QuestionFailure("Expected a private app, store and port on macOS 14+.") }
        switch args[3] {
        case "write", "abrupt", "read":
          try await Relay().exerciseQuestions(bundle, identifier, writing: args[3] != "read")
        case "cleanup":
          let config = WKWebViewConfiguration()
          config.websiteDataStore = .nonPersistent()
          let initializer = WKWebView(frame: .zero, configuration: config)
          defer { withExtendedLifetime(initializer) {} }
          try await WKWebsiteDataStore.remove(forIdentifier: identifier)
        default:
          throw QuestionFailure("Unknown test phase.")
        }
        exit(0)
      } catch {
        FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
        exit(1)
      }
    }
    NSApp.run()
  }
}
