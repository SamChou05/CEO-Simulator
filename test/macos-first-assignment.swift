// Appended to the temporary Relay.swift, never compiled into the shipping app.
@MainActor private func configureFirstAssignment(_ configuration: WKWebViewConfiguration) {
  guard #available(macOS 14.0, *), let identifier = UUID(uuidString: CommandLine.arguments[2])
  else { fatalError("Expected a disposable WebKit store.") }
  configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: identifier)
  configuration.userContentController.addUserScript(WKUserScript(source: """
    window.firstActions = [];
    window.freshSession = !Object.keys(sessionStorage).some(key => key.startsWith('relay:first-task:'));
    const send = window.fetch.bind(window);
    window.fetch = (input, options) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (url.pathname === '/api/action') {
        const action = JSON.parse(options?.body ?? '{}').type;
        window.firstActions.push(action);
        if (!['open', 'changes', 'diff'].includes(action))
          return Promise.reject(Error('Unexpected action during draft recovery'));
      }
      return send(input, options);
    };
    """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
}

private struct AssignmentFailure: LocalizedError {
  let errorDescription: String?
  init(_ text: String) { errorDescription = text }
}

extension Relay {
  fileprivate func exerciseAssignment(_ bundle: Bundle, repo: String, writing: Bool) async throws {
    window = makeWindow(title: "First assignment test")
    window.setContentSize(NSSize(width: 1024, height: 640))
    let child = try RelayServer(installation: RelayInstallation(bundle: bundle), cli: nil)
    server = child
    defer {
      for browser in browsers { detach(browser) }
      child.stop()
    }
    try child.start(onReady: {}, onExit: {})
    for _ in 0..<200 where !child.ready { try await Task.sleep(nanoseconds: 50_000_000) }
    guard child.ready && child.running else { throw AssignmentFailure("Offline Relay did not start.") }
    showWorkspace()
    let view = browsers[0]
    let values: [String: Any] = [
      "repo": repo, "writing": writing,
      "goal": "  Fix the checkout total.\nVerify 5 × 4 and returns.  ",
      "expected": "  Include a café discount test.\n\nPreserve the API.  ",
      "comment": "  What happens with no stock?\nKeep the café example.  ",
    ]
    func wait(_ label: String, _ script: String) async throws {
      for _ in 0..<120 {
        if RelayOrigin.accepts(view.url), !view.isLoading {
          let result = try await view.callAsyncJavaScript(script, arguments: values, in: nil, contentWorld: .page)
          if result as? Bool == true { return }
        }
        try await Task.sleep(nanoseconds: 100_000_000)
      }
      throw AssignmentFailure("Timed out waiting for " + label)
    }

    if writing {
      try await wait("Coding", """
        const coding = Array.from(document.querySelectorAll('[aria-label="Workspaces"] button'))
          .find(button => button.textContent.trim() === 'Coding' && button.getClientRects().length);
        if (!coding) return false;
        coding.click();
        return true;
        """)
      try await wait("Open repository", """
        const open = Array.from(document.querySelectorAll('.side-bottom button'))
          .find(button => button.textContent.trim() === 'Open repository');
        if (!open || open.disabled) return false;
        open.click();
        return true;
        """)
      try await wait("the repository path", """
        const path = document.querySelector('form.repo-picker input[required]');
        if (!path || path.readOnly) return false;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(path, repo);
        path.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
        """)
      try await wait("opening the disposable checkout", """
        const button = document.querySelector('form.repo-picker button.primary');
        if (!button || button.disabled) return false;
        button.click();
        return true;
        """)
      try await wait("choosing Build and review", """
        const mode = document.querySelector('select[aria-label="Assignment mode"]');
        if (!mode || mode.disabled || mode.value !== 'solo') return false;
        mode.value = 'pair';
        mode.dispatchEvent(new Event('change', { bubbles: true }));
        document.querySelector('button[aria-label="Add expected result"]')?.click();
        return true;
        """)
      try await wait("entering the unsent assignment and expected result", """
        const fields = ['First assignment', 'Expected result'].map(
          name => document.querySelector('textarea[aria-label="' + name + '"]'));
        if (fields.some(field => !field || field.readOnly || field.value)) return false;
        fields.forEach((field, index) => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')
            .set.call(field, index ? expected : goal);
          field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        return true;
        """)
    }
    try await wait("the exact editable pair, goal, criteria and recipients", """
      const form = document.querySelector('form.first-assignment');
      const text = name => form?.querySelector('textarea[aria-label="' + name + '"]');
      return !!form?.getClientRects().length && window.freshSession &&
        text('First assignment')?.value === goal && !text('First assignment').readOnly &&
        text('Expected result')?.value === expected && !text('Expected result').readOnly &&
        form.querySelector('select[aria-label="Assignment mode"]')?.value === 'pair' &&
        form.querySelector('.first-context')?.textContent.includes('Rio + Scout') &&
        form.querySelector('button[aria-label="Queue pair"]')?.disabled === false &&
        (writing || form.querySelector('.first-copy')?.textContent.includes('Rio + Scout · Default · main'));
      """)
    let actions = try await view.evaluateJavaScript("window.firstActions") as? [String]
    guard actions == (writing ? ["open"] : []) else {
      throw AssignmentFailure("Unexpected actions while recovering a Coding draft.")
    }
    if !writing {
      func reviewFile(_ name: String) async throws {
        try await wait("file " + name, """
          const file = [...document.querySelectorAll('.git-file')].find(el => el.textContent.includes('\(name)'))
          if (!file) return false
          file.click()
          return true
          """)
        try await wait("diff " + name, """
          return !!document.querySelector('[aria-label="Diff for \(name)"] .git-line-comment')
          """)
      }
      func startReview() async throws {
        try await wait("Git", """
          if (window.beforeReload || !document.querySelector('form.first-assignment')) return false
          const open = document.querySelector('button[title="Review Git changes"]')
          if (!open || open.disabled) return false
          open.click()
          return true
          """)
        try await reviewFile("alpha.js")
      }
      let restored = "return document.querySelector('.git-note-editor textarea')?.value === comment"
      let readsOnly = "return firstActions.includes('diff') && firstActions.every(a => ['changes','diff'].includes(a))"
      try await startReview()
      if CommandLine.arguments[4] == "recover" {
        try await wait("private Git copy after quit", """
          const restore = [...document.querySelectorAll('.git-recovery button')]
            .find(button => button.textContent === 'Restore review')
          if (!restore || document.querySelector('.git-note-editor') ||
              Object.keys(sessionStorage).some(key => key.includes('relay:git:v2'))) return false
          restore.click()
          return true
          """)
        try await wait("comment after full quit", restored)
        try await wait("reads only after full quit", readsOnly)
        print("Recovered the unsubmitted Git comment after a full quit.")
      } else {
        try await wait("open comment", "document.querySelector('.git-line-comment').click(); return true")
        try await wait("edit comment", """
          const field = document.querySelector('.git-note-editor textarea')
          if (!field) return false
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, comment)
          field.dispatchEvent(new Event('input', { bubbles: true }))
          return true
          """)
        try await wait("draft", restored)
        try await reviewFile("beta.js")
        try await wait("same text in another file", "return !document.querySelector('.git-note-editor textarea')")
        try await reviewFile("alpha.js")
        try await wait("draft after file switch", restored)
        try await wait("reads only", readsOnly)
        _ = try await view.evaluateJavaScript("window.beforeReload = true")
        view.reload()
        try await startReview()
        try await wait("draft after reload", restored)
        try await wait("reads only after reload", readsOnly)
        print("Recovered a Git comment after a file switch and WebKit reload.")
      }
    }
    let clear = await withCheckedContinuation { continuation in
      quitCheck.check(browsers) { continuation.resume(returning: $0) }
    }
    guard clear else { throw AssignmentFailure("Native quit check could not confirm the draft save.") }
    quitting = true
    finishQuit(saved: clear)
    for _ in 0..<240 where child.running { try await Task.sleep(nanoseconds: 50_000_000) }
    guard !child.running else { throw AssignmentFailure("The fixture server did not exit.") }
    print(writing ? "Saved an unsent pair and exited." : "Recovered the exact unsent pair with no action.")
  }
}

@main @MainActor
struct FirstAssignmentCheck {
  static func main() {
    NSApplication.shared.setActivationPolicy(.prohibited)
    Task { @MainActor in
      do {
        let args = CommandLine.arguments
        guard #available(macOS 14.0, *), args.count == 5,
          RelayOrigin.port != 14321, let bundle = Bundle(path: args[1]),
          let identifier = UUID(uuidString: args[2])
        else { throw AssignmentFailure("Expected a private app, store and port on macOS 14+.") }
        switch args[4] {
        case "write", "read", "recover":
          try await Relay().exerciseAssignment(bundle, repo: args[3], writing: args[4] == "write")
        case "cleanup":
          let config = WKWebViewConfiguration()
          config.websiteDataStore = .nonPersistent()
          let initializer = WKWebView(frame: .zero, configuration: config)
          defer { withExtendedLifetime(initializer) {} }
          try await WKWebsiteDataStore.remove(forIdentifier: identifier)
        default:
          throw AssignmentFailure("Unknown test phase.")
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
