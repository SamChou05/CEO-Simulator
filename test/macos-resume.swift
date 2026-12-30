import AppKit
import WebKit

private let message = "  Review the agenda\n\nAdd a time for the handoff.  "
private let messageTitle = "Review the agenda Add a time for the handoff."
private let prompt = "Write a handoff note"
private let reply = "Share the updated checklist."
private let edited = "  # Handoff\n\n- Share the checklist\n- Confirm café hours ☕️\n"
private let appName = "Event handoff board"
private let appDescription = "  # Event handoff\n\nTrack café bookings and owners.\n"
private let designerRequest = "  # Operations handoff\n\nTrack blocked reviews and café bookings by owner.\n"
private let routineName = "Client update"
private let routineRequest = "Add a Budget field and move Highlights to the top."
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
private let designerDrafts = " [aria-label='Saved designer drafts']"
private let budgetSource = routine + " select[aria-label='Source for Budget']"

private struct CheckFailed: LocalizedError {
  let errorDescription: String?

  init(_ description: String) { errorDescription = description }
}

@available(macOS 14.0, *)
@MainActor
private struct ResumePage {
  let browser: WKWebView

  init(origin: URL, identifier: UUID, writing: Bool) {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = WKWebsiteDataStore(forIdentifier: identifier)
    config.userContentController.addUserScript(WKUserScript(source: """
      window.resumeStartedWithoutSelection = sessionStorage.getItem('relay:chat:active') === null;
      window.resumeRequests = 0;
      let createdRoutine = false;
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
            createdRoutine = true;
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

  func wait(_ label: String, _ script: String, _ arguments: [String: Any] = [:]) async throws {
    var lastError: Error?
    for _ in 0..<120 {
      do {
        if try await browser.callAsyncJavaScript(script, arguments: arguments, in: nil,
          contentWorld: .page) as? Bool == true {
          print("Verified " + label)
          return
        }
      } catch {
        lastError = error
      }
      try await Task.sleep(for: .milliseconds(100))
    }
    throw CheckFailed("Failed \(label)" + (lastError.map { ": " + $0.localizedDescription } ?? ""))
  }

  func fill(_ selector: String, _ text: String, _ label: String) async throws {
    try await wait(label, """
      const field = document.querySelector(selector);
      if (!field || field.readOnly) return false;
      const prototype = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
      """, ["selector": selector, "text": text])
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
             "composer": composer, "setup": setup])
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
    try await click(".relay-history button[aria-label='New chat']", "Today again")
    try await click(card + "[aria-label='\(messageLabel)']", "the other draft from Continue working")
    try await wait("the unsent message reopened with exact text and no provider request", """
      return document.querySelector(selector)?.value === text &&
        document.activeElement === document.querySelector(selector) &&
        !document.querySelector('.working-draft, .relay-transcript') && window.resumeRequests === 0;
      """, ["selector": composer, "text": message])

    try await openOperationsBuilder()
    try await click(operations + designerDrafts + " button", "the saved designer request", named: "Reopen request")
    try await wait("the designer request reopened in Full workspace with exact text and no send", """
      const full = Array.from(document.querySelectorAll(customization)).find(
        button => button.textContent.trim() === 'Full workspace'
      );
      return full?.getAttribute('aria-pressed') === 'true' &&
        document.querySelector(selector)?.value === text && window.resumeRequests === 0;
      """, ["customization": customization, "selector": designerField, "text": designerRequest])

    try await click(workspaces, "the saved routine", named: routineName)
    try await click(routine + " .desk-controls button", "the saved routine designer", named: "Talk to Relay")
    try await wait("the saved proposal remains closed until requested", """
      const buttons = Array.from(document.querySelectorAll(reopenSelector));
      return buttons.some(button => button.textContent.trim() === 'Open proposal' && !button.disabled) &&
        !document.querySelector(selector) && window.resumeRequests === 0;
      """, ["reopenSelector": routine + designerDrafts + " button", "selector": budgetSource])
    try await click(routine + designerDrafts + " button", "the saved routine proposal", named: "Open proposal")
    try await wait("the exact source mapping reopened without rerunning or applying the proposal", """
      const source = document.querySelector(selector);
      return source?.value === '2' && source.selectedOptions[0]?.textContent.trim() === 'Decisions needed' &&
        document.querySelector(titleSelector)?.textContent.trim() === name && window.resumeRequests === 0;
      """, ["selector": budgetSource, "titleSelector": routine + " .desk-title", "name": routineName])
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
