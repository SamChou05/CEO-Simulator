import AppKit
import WebKit

private let message = "  Review the agenda\n\nAdd a time for the handoff.  "
private let messageTitle = "Review the agenda Add a time for the handoff."
private let prompt = "Write a handoff note"
private let reply = "Share the updated checklist."
private let edited = "  # Handoff\n\n- Share the checklist\n- Confirm café hours ☕️\n"
private let rewriteNote = "  Keep the café name.\nUse the shorter phrasing.  "
private let revision = "dialog[aria-label='Revise draft'][open]"
private let appName = "Event handoff board"
private let appDescription = "  # Event handoff\n\nTrack café bookings and owners.\n"
private let designerRequest = "  # Operations handoff\n\nTrack blocked reviews and café bookings by owner.\n"
private let routineName = "Client update"
private let routineRequest = "Add a Budget field and move Highlights to the top."
private let savedEntryTitle = "May client brief"
private let unrelatedDraftTitle = "June approvals"
private let repeatDraftTitle = "Next client brief"
private let reuseSource = "Client and project"
private let reuseDestination = "Progress this week"
private let excludedSource = "Decisions needed"
private let reuseText = "  Hillview project\nConfirm the café booking.  "
private let excludedText = "Original approval decision only."
private let savedEntryOutput = "  # May update\n\nThe brief is ready for the café team.\n"
private let unrelatedDraftText = "Unrelated budget discussion."
private let unrelatedDraftOutput = "Open questions for June."
private let composer = "textarea[aria-label='Message Relay']"
private let editor = "textarea[aria-label='Draft text']"
private let card = ".continue-working > button"
private let setup = "section[aria-label='Personal workspace setup']"
private let appNameField = setup + " .setup-title input"
private let appDescriptionField = setup + " textarea[aria-label='Describe your app']"
private let workspaces = "[aria-label='Workspaces'] button"
private let operations = "[data-design-space='operations']:not([hidden])"
private let customization = operations + " [aria-label='Customization scope'] button"
private let designerField = operations + " [aria-label='Build a full workspace'] textarea[aria-label='Describe your workspace']"
private let routine = ".desk-home:not([hidden]) .routine-stage"
private let workbench = routine + " .routine-workbench:not([hidden])"
private let entryFields = workbench + " .routine-fields :is(input, textarea)"
private let entryDialog = workbench + " dialog[open]"
private let history = workbench + " .routine-history"
private let historySearch = history + " input[type='search'][aria-label='Search history']"
private let copyDialog = "dialog[aria-label='Save a copy'][open]"
private let designerDrafts = " [aria-label='Saved designer drafts']"
private let budgetSource = routine + " select[aria-label='Source for Budget']"
private let draftSearch = "dialog[aria-label='Drafts'][open]"
private let draftSearchInput = draftSearch + " input[role='combobox'][aria-label='Search drafts']"

private struct CheckFailed: LocalizedError {
  let errorDescription: String?

  init(_ description: String) { errorDescription = description }
}

// Reply over the native WebKit bridge without opening a save panel or writing a file.
@MainActor
private final class EntryCopyReceiver: NSObject, WKScriptMessageHandlerWithReply {
  let origin: URL
  private(set) var attempts = 0
  private(set) var received = 0

  init(origin: URL) { self.origin = origin }

  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping @MainActor (Any?, String?) -> Void
  ) {
    attempts += 1
    let frame = message.frameInfo
    let expected = [
      (name: savedEntryTitle + ".md", text: savedEntryOutput),
      (name: unrelatedDraftTitle + ".md", text: unrelatedDraftOutput),
    ]
    guard let view = message.webView, frame.isMainFrame,
      controller === view.configuration.userContentController,
      frame.securityOrigin.protocol == origin.scheme, frame.securityOrigin.host == origin.host,
      frame.securityOrigin.port == origin.port, view.url?.port == origin.port,
      expected.indices.contains(received), attempts == received + 1,
      let body = message.body as? [String: String], body.count == 2,
      body["name"] == expected[received].name, let text = body["text"],
      text.utf8.elementsEqual(expected[received].text.utf8)
    else { replyHandler(nil, "Unexpected routine entry export"); return }
    received += 1
    replyHandler(true, nil)
  }
}

@available(macOS 14.0, *)
@MainActor
private struct ResumePage {
  let browser: WKWebView
  let copyReceiver: EntryCopyReceiver

  init(origin: URL, identifier: UUID, writing: Bool) {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = WKWebsiteDataStore(forIdentifier: identifier)
    copyReceiver = EntryCopyReceiver(origin: origin)
    config.userContentController.addScriptMessageHandler(copyReceiver, contentWorld: .page, name: "saveDraft")
    config.userContentController.addUserScript(WKUserScript(source: """
      window.resumeStartedWithoutSelection = sessionStorage.getItem('relay:chat:active') === null;
      window.resumeRequests = 0;
      let createdRoutine;
      let savedEntry = false;
      const realFetch = window.fetch.bind(window);
      window.fetch = (input, options) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        const method = options?.method ?? (input instanceof Request ? input.method : 'GET');
        const draftRoutes = ['/api/desks/routine-assist', '/api/desks/spaces', '/api/desks/routines', '/api/workspace-design'];
        if (method.toUpperCase() !== 'POST' || !draftRoutes.includes(url.pathname)) return realFetch(input, options);
        const body = JSON.parse(options?.body ?? '{}');
        if (url.pathname === '/api/desks/routines') {
          if (body.action === 'inspect') return realFetch(input, options);
          if (\(writing) && !createdRoutine && body.action === 'create' && body.routine?.name === '\(routineName)') {
            createdRoutine = body.space;
            return realFetch(input, options);
          }
          if (\(writing) && createdRoutine && body.space === createdRoutine && !savedEntry &&
              body.action === 'save' && body.entry?.title === '\(savedEntryTitle)') {
            savedEntry = true;
            return realFetch(input, options);
          }
        }
        window.resumeRequests++;
        if (\(writing) && url.pathname === '/api/desks/routine-assist') {
          if (window.resumeRequests === 1 && body.mode === 'revise' && body.prompt === '\(routineRequest)' && body.base?.name === '\(routineName)') {
            const result = {
              routine: { name: 'Friday notes', instructions: 'Write a short project summary.', fields: ['Highlights', 'Customer', 'Budget'] },
              layout: 'stacked', accent: 'teal', sources: [1, 0, -1],
            };
            return Promise.resolve(Response.json({ result }));
          }
          if (window.resumeRequests === 2 && body.mode === 'chat' && body.prompt === '\(prompt)') {
            const result = { text: '\(reply)', kind: 'answer', name: '', fields: [], instructions: '' };
            return Promise.resolve(Response.json({ result }));
          }
        }
        return Promise.resolve(Response.json({ error: 'Unexpected request during draft recovery.' }, { status: 422 }));
      };
      """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    browser = WKWebView(frame: NSRect(x: 0, y: 0, width: 1320, height: 820), configuration: config)
    browser.load(URLRequest(url: URL(string: "/#start", relativeTo: origin)!.absoluteURL))
  }

  func wait(_ label: String, _ script: String, _ arguments: [String: Any] = [:],
    diagnose: String? = nil) async throws {
    var lastError: Error?
    for _ in 0..<120 {
      do {
        let result = try await browser.callAsyncJavaScript(script, arguments: arguments, in: nil,
          contentWorld: .page)
        lastError = nil
        if result as? Bool == true {
          print("Verified " + label)
          return
        }
      } catch {
        lastError = error
      }
      try await Task.sleep(for: .milliseconds(100))
    }
    var details = lastError.map { ": " + $0.localizedDescription } ?? ""
    if let diagnose, let state = try? await browser.callAsyncJavaScript(diagnose, arguments: arguments,
      in: nil, contentWorld: .page) as? String {
      details += "\nWebKit state: " + state
    }
    throw CheckFailed("Failed \(label)" + details)
  }

  func fill(_ selector: String, _ text: String, _ label: String, named name: String? = nil) async throws {
    try await wait(label, """
      const field = Array.from(document.querySelectorAll(selector)).find(field => !name ||
        Array.from(field.labels ?? []).some(label => label.querySelector('span')?.textContent.trim() === name));
      if (!field || field.readOnly || field.disabled) return false;
      const prototype = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
      """, ["selector": selector, "text": text, "name": name ?? ""])
  }

  func click(_ selector: String, _ label: String, named name: String? = nil) async throws {
    try await wait("opening \(label)", """
      const button = Array.from(document.querySelectorAll(selector)).find(
        candidate => !name || candidate.textContent.trim() === name
      );
      if (!button || button.disabled) return false;
      button.click();
      return true;
      """, ["selector": selector, "name": name ?? ""])
  }

  func openOperationsBuilder() async throws {
    try await click(workspaces, "Operations", named: "Operations")
    try await click(operations + " .desk-controls button", "the Operations builder", named: "Build with Codex")
  }

  func openDraftFromToday(query: String, workspace: String, title: String, closedEditor: String) async throws {
    try await click(".relay-history button[aria-label='Drafts']", "Today’s Drafts search")
    try await fill(draftSearchInput, query, "the draft search can be filtered by \(query)")
    try await wait("opening the one \(title) result in \(workspace) from Today", """
      const results = document.querySelectorAll(options);
      const result = results[0];
      const label = result?.getAttribute('aria-label') || result?.textContent || '';
      if (document.querySelector(search)?.value !== query || results.length !== 1 || result.disabled ||
          !label.includes(workspace) || !label.includes(title) || document.querySelector(closedEditor) ||
          window.resumeRequests !== 0) return false;
      result.click();
      return true;
      """, ["options": draftSearch + " [role='option']", "search": draftSearchInput, "query": query,
             "workspace": workspace, "title": title, "closedEditor": closedEditor], diagnose: """
      const results = Array.from(document.querySelectorAll(options));
      const labels = results.map(option => option.getAttribute('aria-label') || option.textContent || '');
      return JSON.stringify({
        querySet: document.querySelector(search)?.value === query,
        results: results.length,
        workspaceMatches: labels.filter(label => label.includes(workspace)).length,
        titleMatches: labels.filter(label => label.includes(title)).length,
        editorOpen: !!document.querySelector(closedEditor),
        requests: window.resumeRequests ?? null
      });
      """)
  }

  func writeRoutineProposal() async throws {
    try await click(".relay-actions button", "routine setup", named: "Writing routine")
    try await wait("opening the Client update routine template", """
      const label = Array.from(document.querySelectorAll(selector)).find(
        title => title.textContent.trim() === name
      );
      const button = label?.closest('button');
      if (!button || button.disabled) return false;
      button.click();
      return true;
      """, ["name": routineName, "selector": setup + " .routine-starters button strong"])
    try await click(setup + " button", "the new routine", named: "Create workspace")
    try await wait("the first report input has keyboard focus", """
      const field = document.querySelector(selector);
      return field === document.activeElement && field.getAttribute('aria-label') === source;
      """, ["selector": entryFields, "source": reuseSource])
    try await click(routine + " .desk-controls button", "the routine designer", named: "Talk to Relay")
    try await fill(routine + " textarea[aria-label='Tell Relay what to change']", routineRequest, "the routine request can be edited")
    try await click(routine + " button", "a scripted routine proposal", named: "Suggest changes")
    try await wait("mapping Budget to the Decisions needed source", """
      const source = document.querySelector(selector);
      if (!source || source.disabled || source.value !== '-1') return false;
      source.value = '2';
      source.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
      """, ["selector": budgetSource])
    try await wait("the manual source mapping was saved locally without applying", """
      return document.querySelector(selector)?.value === '2' &&
        document.querySelector(statusSelector)?.textContent.trim() === 'Saved on this device' &&
        window.resumeRequests === 1;
      """, ["selector": budgetSource, "statusSelector": routine + designerDrafts + " [role='status']"])
  }

  func fillEntry(_ values: [(String, String)]) async throws {
    for (name, text) in values {
      try await fill(entryFields, text, "routine entry field \(name) can be edited", named: name)
    }
  }

  func expectEntry(_ label: String, _ values: [String: String], requests: Int) async throws {
    try await wait(label, """
      const fields = Array.from(document.querySelectorAll(selector));
      return Object.entries(values).every(([name, value]) => fields.some(field => field.value === value &&
        Array.from(field.labels ?? []).some(label => label.querySelector('span')?.textContent.trim() === name))) &&
        document.querySelectorAll(history + ' li').length === 1 &&
        !!document.querySelector(history + ' button[aria-label="Open ' + savedTitle + '"]') &&
        window.resumeRequests === requests;
      """, ["selector": entryFields, "values": values, "history": history,
             "savedTitle": savedEntryTitle, "requests": requests])
  }

  func writeRepeatedEntry() async throws {
    try await fillEntry([("Entry title", savedEntryTitle), (reuseSource, reuseText),
                         (excludedSource, excludedText), ("Output", savedEntryOutput)])
    try await click(workbench + " button", "saving the one original entry", named: "Save entry")
    try await wait("the original entry reached history", "return !!document.querySelector(selector);",
      ["selector": workbench + " .routine-history button[aria-label='Open \(savedEntryTitle)']"])
    try await click(workbench + " button", "a separate unsaved entry", named: "Clear for next")
    try await fillEntry([("Entry title", unrelatedDraftTitle), (excludedSource, unrelatedDraftText),
                         ("Output", unrelatedDraftOutput)])

    try await click(workbench + " button[aria-label='Start next entry from \(savedEntryTitle)']",
      "the selective reuse dialog")
    try await wait("no fields are checked by default and only the chosen field is selected", """
      const dialog = document.querySelector(selector);
      if (dialog?.querySelector('h2')?.textContent.trim() !== 'Start next entry') return false;
      const fields = Array.from(dialog.querySelectorAll('input[type="checkbox"]'));
      const choice = fields.find(field => field.getAttribute('aria-label') === name ||
        Array.from(field.labels ?? []).some(label => label.textContent.trim() === name));
      if (!choice || choice.disabled || fields.length < 2 || fields.some(field => field.checked)) return false;
      choice.click();
      return true;
      """, ["selector": entryDialog, "name": "Reuse " + reuseSource])
    try await wait("the selected field defaults to its original destination and can be remapped", """
      const destination = document.querySelector(selector);
      const replacement = Array.from(destination?.options ?? []).find(option => option.textContent.trim() === target);
      if (destination?.value !== 'initial-0' || destination.selectedOptions[0]?.textContent.trim() !== source ||
          !replacement || replacement.disabled)
        return false;
      destination.value = replacement.value;
      destination.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
      """, ["selector": entryDialog + " select[aria-label='Destination for \(reuseSource)']",
             "source": reuseSource, "target": reuseDestination])
    try await click(entryDialog + " button", "a fresh entry from the one selected field", named: "Start draft")
    try await wait("the new draft is ready for its title", """
      return document.activeElement === document.querySelector(selector);
      """, ["selector": workbench + " input[aria-label='Entry title']"])
    try await expectEntry("only the mapped input was copied and no second entry was saved",
      ["Entry title": "", "Output": "", reuseSource: "", reuseDestination: reuseText, excludedSource: ""], requests: 1)
    try await fillEntry([("Entry title", repeatDraftTitle)])
    try await wait("the unrelated draft is recoverable while the new draft is open", """
      const drafts = Array.from(document.querySelectorAll(selector), button => button.getAttribute('aria-label'));
      return drafts.includes(unrelated) && document.querySelector(titleField)?.value === title &&
        window.resumeRequests === 1;
      """, ["selector": workbench + " .routine-recovery button", "unrelated": "Review draft: " + unrelatedDraftTitle,
             "titleField": workbench + " .routine-entry input", "title": repeatDraftTitle])
  }

  func reopenEntryDraft(_ title: String) async throws {
    try await click(workbench + " button[aria-label='Review draft: \(title)']", "review of \(title)")
    try await click(entryDialog + " button", title, named: "Reopen draft")
  }

  func filterHistory(_ query: String, findsEntry: Bool) async throws {
    try await fill(historySearch, query, "the history filter accepts \(query)")
    try await wait(findsEntry ? "saved history matches \(query)" : "saved history excludes \(query)", """
      const entry = document.querySelector(row);
      return document.querySelector(search)?.value === query && !!entry === findsEntry &&
        document.querySelectorAll(history + ' li').length === (findsEntry ? 1 : 0) &&
        (!entry || entry.getAttribute('aria-current') !== 'true') && window.resumeRequests === 0;
      """, ["row": history + " button[aria-label='Open \(savedEntryTitle)']", "history": history,
             "search": historySearch, "query": query, "findsEntry": findsEntry])
  }

  func saveHistoryCopy() async throws {
    try await filterHistory("CLIENT BRIEF", findsEntry: true)
    try await filterHistory("approval decision", findsEntry: false)
    try await filterHistory("Open questions for June", findsEntry: false)
    try await filterHistory("THE BRIEF IS READY", findsEntry: true)
    try await click(history + " button[aria-label='Save a copy of \(savedEntryTitle)']",
      "the copy dialog directly from the filtered history row")
    try await saveOpenEntryCopy(title: savedEntryTitle, text: savedEntryOutput, expectedCount: 1)
  }

  func saveOpenEntryCopy(title: String, text: String, expectedCount: Int) async throws {
    try await wait("the copy dialog previews exact output and the default Markdown name for \(title)", """
      const dialog = document.querySelector(selector);
      return dialog?.querySelector('pre')?.textContent === text &&
        dialog?.querySelector('input[type="text"]')?.value === title &&
        dialog?.querySelector('select')?.value === '.md';
      """, ["selector": copyDialog, "text": text, "title": title])
    try await click(copyDialog + " button", "saving a copy of \(title)", named: "Save copy")
    try await wait("the reply bridge closed the copy dialog", "return !document.querySelector(selector);",
      ["selector": copyDialog])
    guard copyReceiver.attempts == expectedCount, copyReceiver.received == expectedCount else {
      throw CheckFailed("Expected a native copy with the exact filename and output for \(title).")
    }
    print("Verified the exact output was exported over the native WebKit reply bridge for \(title)")
  }

  func readRepeatedEntry() async throws {
    try await click(workbench + " .routine-history button[aria-label='Open \(savedEntryTitle)']",
      "the original saved entry after restart")
    try await expectEntry("original title, both source inputs and output are unchanged",
      ["Entry title": savedEntryTitle, "Output": savedEntryOutput, reuseSource: reuseText,
       reuseDestination: "", excludedSource: excludedText], requests: 0)
    try await reopenEntryDraft(unrelatedDraftTitle)
    let unrelatedEntry = ["Entry title": unrelatedDraftTitle, "Output": unrelatedDraftOutput, reuseSource: "",
                          reuseDestination: "", excludedSource: unrelatedDraftText]
    try await expectEntry("the unrelated draft kept its own title, input and output", unrelatedEntry, requests: 0)
    try await saveHistoryCopy()
    try await expectEntry("saved-output export left the active draft and history unchanged", unrelatedEntry, requests: 0)
    try await click(workbench + " .routine-entry button", "the copy dialog for the active unsaved output", named: "Save a copy")
    try await saveOpenEntryCopy(title: unrelatedDraftTitle, text: unrelatedDraftOutput, expectedCount: 2)
    try await expectEntry("draft-output export left the active draft and history unchanged", unrelatedEntry, requests: 0)
    try await reopenEntryDraft(repeatDraftTitle)
    try await expectEntry("the new unsaved draft kept only the selected input in its new destination",
      ["Entry title": repeatDraftTitle, "Output": "", reuseSource: "", reuseDestination: reuseText,
       excludedSource: ""], requests: 0)
  }

  func write() async throws {
    try await openOperationsBuilder()
    try await click(customization, "the Full workspace editor", named: "Full workspace")
    try await fill(designerField, designerRequest, "the unsent designer request can be edited")
    try await wait("the exact designer request was saved locally without sending", """
      const statuses = Array.from(document.querySelectorAll(statusSelector));
      return document.querySelector(selector)?.value === text &&
        statuses.some(status => status.textContent.trim() === 'Saved on this device') &&
        window.resumeRequests === 0;
      """, ["selector": designerField, "text": designerRequest, "statusSelector": operations + " .desk-builder [role='status']"])
    try await click(workspaces, "Today after editing the designer request", named: "Today")
    try await writeRoutineProposal()
    try await writeRepeatedEntry()
    try await click(workspaces, "Today after saving the routine proposal", named: "Today")

    try await fill(composer, message, "an unsent message can be edited")
    try await wait("the exact unsent message was saved", """
      return document.querySelector(selector)?.value === text &&
        document.querySelector('.relay-meta')?.textContent.includes('Chats stay in this browser.');
      """, ["selector": composer, "text": message])
    try await click(".relay-history button[aria-label='New chat']", "a separate chat")
    try await fill(composer, prompt, "the separate chat can be edited")
    try await click("button[aria-label='Send message']", "a scripted reply")
    try await click("button[aria-label='Edit draft']", "the reply editor")
    try await fill(editor, edited, "the reply draft can be edited")
    try await wait("the exact reply edit was saved", """
      return document.querySelector(selector)?.value === text &&
        document.querySelector('.working-draft footer')?.textContent.includes('Saved in this chat') &&
        sessionStorage.getItem('relay:chat:active')?.endsWith(':0') && window.resumeRequests === 2;
      """, ["selector": editor, "text": edited])
    try await wait("selecting only the final handoff task", """
      const field = document.querySelector(selector);
      field.setSelectionRange(field.value.indexOf('Confirm'), field.value.length - 1);
      return true;
      """, ["selector": editor])
    try await click(".working-tools button", "a selection review", named: "Revise")
    try await fill(revision + " textarea", rewriteNote, "local revision instructions")
    try await wait("the revision was saved without a request", """
      return document.querySelector(dialog + ' .revision-saved')?.textContent.includes('Saved in this chat') &&
        window.resumeRequests === 2;
      """, ["dialog": revision])
    try await click(revision + " button", "pausing the local revision", named: "Pause")
    try await click(".relay-history button[aria-label='New chat']", "Today before setup")
    try await click(".relay-actions button", "a Custom app setup", named: "Custom app")
    try await fill(appNameField, appName, "the app name can be edited")
    try await fill(appDescriptionField, appDescription, "the app description can be edited")
    try await wait("the exact app setup was saved locally and remains open at exit", """
      return document.querySelector(nameField)?.value === name &&
        document.querySelector(descriptionField)?.value === description &&
        document.querySelector(setup)?.textContent.includes('Saved on this device') && window.resumeRequests === 2;
      """, ["nameField": appNameField, "name": appName, "descriptionField": appDescriptionField,
             "description": appDescription, "setup": setup])
  }

  func read() async throws {
    let replyLabel = "Reply 1 · " + prompt
    let messageLabel = "Message · " + messageTitle
    let appLabel = "App setup · " + appName
    try await wait("Today starts fresh with three draft choices and no private editor open", """
      const cards = Array.from(document.querySelectorAll(card), b => b.getAttribute('aria-label'));
      return cards.length === 3 && cards.includes(replyLabel) && cards.includes(messageLabel) && cards.includes(appLabel) &&
        window.resumeStartedWithoutSelection && document.querySelector(composer)?.value === '' &&
        !document.querySelector('.working-draft, .relay-transcript') && !document.querySelector(setup);
      """, ["card": card, "replyLabel": replyLabel, "messageLabel": messageLabel, "appLabel": appLabel,
             "composer": composer, "setup": setup], diagnose: """
      const cards = Array.from(document.querySelectorAll(card), b => b.getAttribute('aria-label'));
      const input = document.querySelector(composer);
      return JSON.stringify({
        readyState: document.readyState,
        todayVisible: !!document.querySelector("[data-design-space='today']:not([hidden])"),
        startedWithoutSelection: window.resumeStartedWithoutSelection ?? null,
        composerPresent: !!input,
        composerEmpty: input?.value === '',
        editorOpen: !!document.querySelector('.working-draft, .relay-transcript'),
        setupOpen: !!document.querySelector(setup),
        cardCount: cards.length,
        replyCard: cards.includes(replyLabel),
        messageCard: cards.includes(messageLabel),
        appCard: cards.includes(appLabel)
      });
      """)
    try await click(card + "[aria-label='\(appLabel)']", "the app setup from Continue working")
    try await wait("the app setup reopened with its exact name and description and no send", """
      return document.querySelector(nameField)?.value === name &&
        document.querySelector(descriptionField)?.value === description && window.resumeRequests === 0;
      """, ["nameField": appNameField, "name": appName, "descriptionField": appDescriptionField,
             "description": appDescription])
    try await click(setup + " button", "Today after setup", named: "Back to chat")
    try await click(card + "[aria-label='\(replyLabel)']", "the saved reply from Continue working")
    try await wait("the reply reopened with its exact edited text", """
      return document.querySelector(selector)?.value === text;
      """, ["selector": editor, "text": edited])
    try await click(".working-tools button", "resuming the revision", named: "Resume revision")
    try await wait("only the selected task and exact instructions returned after quit without sending", """
      return document.querySelector(dialog + ' textarea')?.value === note &&
        document.querySelector(dialog + ' pre')?.textContent === 'Confirm café hours ☕️' &&
        window.resumeRequests === 0;
      """, ["dialog": revision, "note": rewriteNote])
    try await click(revision + " button", "closing the review", named: "Cancel")
    try await click(".relay-history button[aria-label='New chat']", "Today again")
    try await click(card + "[aria-label='\(messageLabel)']", "the other draft from Continue working")
    try await wait("the unsent message reopened with exact text and no provider request", """
      return document.querySelector(selector)?.value === text &&
        document.activeElement === document.querySelector(selector) &&
        !document.querySelector('.working-draft, .relay-transcript') && window.resumeRequests === 0;
      """, ["selector": composer, "text": message])

    try await openDraftFromToday(query: "Operations", workspace: "Operations", title: "Workspace request",
      closedEditor: designerField)
    try await wait("Today’s result opened the exact designer request in Full workspace without sending", """
      const full = Array.from(document.querySelectorAll(customization)).find(
        button => button.textContent.trim() === 'Full workspace'
      );
      return !document.querySelector(search) && full?.getAttribute('aria-pressed') === 'true' &&
        document.querySelector(selector)?.value === text && window.resumeRequests === 0;
      """, ["customization": customization, "selector": designerField, "text": designerRequest, "search": draftSearch])

    try await click(workspaces, "Today after reopening the designer request", named: "Today")
    try await openDraftFromToday(query: "Friday notes", workspace: routineName, title: "Friday notes",
      closedEditor: budgetSource)
    try await wait("the exact source mapping reopened without rerunning or applying the proposal", """
      const source = document.querySelector(selector);
      const mode = Array.from(document.querySelectorAll(scope)).find(button => button.textContent.trim() === 'Routine');
      return !document.querySelector(search) && mode?.getAttribute('aria-pressed') === 'true' &&
        source?.value === '2' && source.selectedOptions[0]?.textContent.trim() === 'Decisions needed' &&
        document.querySelector(titleSelector)?.textContent.trim() === name && window.resumeRequests === 0;
      """, ["selector": budgetSource, "titleSelector": routine + " .desk-title", "name": routineName,
             "scope": routine + " [aria-label='What to change'] button", "search": draftSearch])
    try await readRepeatedEntry()
  }
}

@main @MainActor
struct ResumeSmoke {
  static func main() async {
    do {
      let args = CommandLine.arguments
      guard #available(macOS 14.0, *), args.count == 4, let origin = URL(string: args[1]),
        origin.scheme == "http", origin.host == "127.0.0.1", let port = origin.port,
        port != 14321, let identifier = UUID(uuidString: args[2])
      else { throw CheckFailed("Expected macOS 14+, a disposable Relay origin and a named WebKit store.") }

      NSApplication.shared.setActivationPolicy(.prohibited)
      switch args[3] {
      case "write":
        try await ResumePage(origin: origin, identifier: identifier, writing: true).write()
      case "read":
        try await ResumePage(origin: origin, identifier: identifier, writing: false).read()
      case "cleanup":
        // Initialize WebKit's main run loop before removing a store from this fresh process.
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let initializer = WKWebView(frame: .zero, configuration: config)
        defer { withExtendedLifetime(initializer) {} }
        try await WKWebsiteDataStore.remove(forIdentifier: identifier)
      default:
        throw CheckFailed("Unknown resume test phase.")
      }
    } catch {
      FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
      exit(1)
    }
  }
}
