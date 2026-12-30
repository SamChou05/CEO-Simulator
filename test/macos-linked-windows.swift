import AppKit
import WebKit

private let project = "Lantern Desk release"
private let plan = "Launch Lantern Desk"
private let task = "Prepare the announcement"
private let update = "Lantern Desk client update"
private let originalLaunch = "2027-03-18"
private let revisedLaunch = "2027-04-01"
private let originalTask = "2027-03-11"
private let revisedTask = "2027-03-25"
private let draft = "  Unfinished update for the reading-list release.\n\nKeep the café note local.  \n"
private let prompt = "Propose a two-week delay for the launch and announcement."
private let workspace = "dialog[aria-label='\(project)'][open]"
private let picker = "select[aria-label='Open linked workspace']"
private let details = "dialog[aria-label='Record details'][open]"
private let conversation = workspace + " [aria-label='Workspace conversation']"
private let proposal = conversation + " [aria-label='Review proposed changes']"
private let importing = "dialog.linked-import[open]"

private struct WindowCheckFailed: LocalizedError {
  let errorDescription: String?

  init(_ description: String) { errorDescription = description }
}

@MainActor
private struct LinkedWindow {
  let window: NSWindow
  let browser: WKWebView
  let role: String

  init(origin: URL, store: WKWebsiteDataStore, role: String, canAsk: Bool) {
    self.role = role
    let frame = NSRect(x: 0, y: 0, width: 1320, height: 820)
    let config = WKWebViewConfiguration()
    config.websiteDataStore = store
    config.userContentController.addUserScript(WKUserScript(source: """
      window.releaseRequests = 0;
      window.scopeAccepted = false;
      const realFetch = window.fetch.bind(window);
      window.fetch = (input, options) => {
        const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
        if (path !== '/api/desks/linked-assist') return realFetch(input, options);
        window.releaseRequests++;
        const { prompt, items, views, ...extra } = JSON.parse(options?.body ?? '{}');
        const plan = items?.find(item => item.title === '\(plan)');
        const task = items?.find(item => item.title === '\(task)');
        const recordKeys = ['id', 'revision', 'kind', 'title', 'body', 'date', 'owner', 'status', 'links'];
        if (!\(canAsk) || options?.method !== 'POST' || window.releaseRequests !== 1 || prompt !== '\(prompt)' ||
            !Array.isArray(views) || Object.keys(extra).some(key => key !== 'account') || items?.length !== 2 ||
            plan?.date !== '\(originalLaunch)' || task?.date !== '\(originalTask)' ||
            plan.revision !== 1 || task.revision !== 1 || plan.kind !== 'plan' || task.kind !== 'task' ||
            !plan.links.includes(task.id) || task.links.length !== 0 ||
            items.some(item => Object.keys(item).length !== recordKeys.length ||
              Object.keys(item).some(key => !recordKeys.includes(key)))) {
          return Promise.resolve(Response.json({ error: 'Unexpected release-plan scope.' }, { status: 422 }));
        }
        window.scopeAccepted = true;
        return Promise.resolve(Response.json({ result: {
          answer: 'Move launch and announcement by fourteen days.',
          citations: [
            { id: plan.id, revision: plan.revision, quote: 'desktop reading-list app' },
            { id: task.id, revision: task.revision, quote: 'seven days before launch' },
          ],
          changes: [
            { id: plan.id, revision: plan.revision, patch: { date: '\(revisedLaunch)' }, reason: 'Move the launch by two weeks.' },
            { id: task.id, revision: task.revision, patch: { date: '\(revisedTask)' }, reason: 'Keep the seven-day lead time.' },
          ],
        } }));
      };
      """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    browser = WKWebView(frame: frame, configuration: config)
    window = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.title = role
    window.contentView = browser
    // Keep both windows attached to AppKit without ordering them onto the user's screen.
    browser.load(URLRequest(url: URL(string: "/#start", relativeTo: origin)!.absoluteURL))
  }

  func wait(_ label: String, _ script: String, _ arguments: [String: Any] = [:]) async throws {
    var lastError: Error?
    for _ in 0..<120 {
      do {
        let result = try await browser.callAsyncJavaScript(script, arguments: arguments, in: nil, contentWorld: .page)
        lastError = nil
        if result as? Bool == true {
          print("Verified \(role) window: \(label)")
          return
        }
      } catch {
        lastError = error
      }
      try await Task.sleep(for: .milliseconds(100))
    }
    let diagnostics = try? await browser.evaluateJavaScript("""
      JSON.stringify({
        state: document.readyState,
        workspace: !!document.querySelector('dialog.linked-workspace[open]'),
        draftOpen: !!document.querySelector('dialog.linked-record[open]'),
        requests: window.releaseRequests ?? null,
        scopeAccepted: window.scopeAccepted ?? null,
        conversationAlert: !!document.querySelector('.linked-conversation-error')
      })
      """) as? String
    let detail = [lastError?.localizedDescription, diagnostics].compactMap { $0 }.joined(separator: " ")
    throw WindowCheckFailed("Failed \(role) window: \(label)" + (detail.isEmpty ? "" : "\n" + detail))
  }

  func click(_ selector: String, named name: String? = nil) async throws {
    try await wait("opening " + (name ?? selector), """
      const button = Array.from(document.querySelectorAll(selector)).find(button =>
        !name || (button.getAttribute('aria-label') || button.textContent.trim()) === name);
      if (!button || button.disabled) return false;
      button.click();
      return true;
      """, ["selector": selector, "name": name ?? ""])
  }

  func fill(_ selector: String, _ text: String) async throws {
    try await wait("editing " + selector, """
      const field = document.querySelector(selector);
      if (!field || field.disabled || field.readOnly) return false;
      const prototype = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
      """, ["selector": selector, "text": text])
  }

  func openSample() async throws {
    try await click("button", named: "Import a plan")
    try await click(importing + " button", named: "Try a sample plan")
    try await fill(importing + " .linked-import-name input", project)
    try await click(importing + " button", named: "Create workspace")
  }

  func openSharedProject() async throws {
    try await wait("opening the shared workspace from Today", """
      if (document.querySelector(workspace) || window.releaseRequests !== 0) return false;
      const menu = document.querySelector(picker);
      const option = Array.from(menu?.options ?? []).find(option => option.textContent.trim() === project);
      if (!option) return false;
      menu.value = option.value;
      menu.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
      """, ["workspace": workspace, "picker": picker, "project": project])
  }

  func dates(_ launch: String, _ label: String, requests: Int) async throws {
    try await wait(label, """
      const box = document.querySelector(workspace);
      const date = title => box?.querySelector('button[aria-label="Open ' + title + '"] time')?.dateTime;
      return date(plan) === launch && date(task) === originalTask && date(update) === originalLaunch &&
        window.releaseRequests === requests;
      """, ["workspace": workspace, "plan": plan, "task": task, "update": update, "launch": launch,
             "originalTask": originalTask, "originalLaunch": originalLaunch, "requests": requests])
  }

  func rememberDraft(_ label: String) async throws {
    try await wait(label, """
      const editor = document.querySelector(details + ' textarea');
      if (editor?.value !== draft || document.querySelector(details + ' [role="status"]')?.textContent.trim() !== 'Draft on this device')
        return false;
      window.openReleaseDraft = editor;
      return true;
      """, ["details": details, "draft": draft])
  }

  func expectSameDraft(_ label: String) async throws {
    try await wait(label, """
      const editor = document.querySelector(details + ' textarea');
      return editor === window.openReleaseDraft && editor?.value === draft &&
        document.querySelector(details + ' [role="status"]')?.textContent.trim() === 'Draft on this device' &&
        window.releaseRequests === 0;
      """, ["details": details, "draft": draft])
  }
}

@available(macOS 14.0, *)
@MainActor
private func exercise(_ phase: String, origin: URL, identifier: UUID) async throws {
  let writing = phase == "write"
  let store = WKWebsiteDataStore(forIdentifier: identifier)
  let reviewer = LinkedWindow(origin: origin, store: store, role: "reviewer", canAsk: writing)
  let editor = LinkedWindow(origin: origin, store: store, role: "editor", canAsk: false)
  defer {
    editor.window.close()
    reviewer.window.close()
  }
  guard reviewer.window !== editor.window, reviewer.browser.window === reviewer.window,
    editor.browser.window === editor.window,
    reviewer.browser.configuration.websiteDataStore.identifier == identifier,
    editor.browser.configuration.websiteDataStore.identifier == identifier
  else { throw WindowCheckFailed("Expected separate AppKit windows with the same named WebKit profile.") }
  print("Verified two distinct AppKit windows using one named WebKit store")

  if writing {
    try await reviewer.openSample()
    try await reviewer.dates(originalLaunch, "the software release sample was imported", requests: 0)
    try await editor.openSharedProject()
    try await editor.dates(originalLaunch, "the other window sees the saved sample", requests: 0)
    try await editor.click(workspace + " button", named: "Open " + update)
    try await editor.fill(details + " textarea", draft)
    try await editor.rememberDraft("an unsaved client update remains open")
    try await reviewer.wait("the unrelated draft appears from the other window", """
      const record = document.querySelector(selector);
      return record?.textContent.includes('Unfinished') && window.releaseRequests === 0;
      """, ["selector": workspace + " button[aria-label='Open \(update)']"])

    try await reviewer.click(workspace + " .lk-edits button")
    try await reviewer.rememberDraft("the reviewer opened the same draft")
    try await reviewer.click(details + " button", named: "Discard draft")
    try await reviewer.click(details + " button", named: "Discard changes")
    try await reviewer.wait("the reviewer closed their copy without deleting the editor's draft", """
      return !document.querySelector(details) &&
        !!document.querySelector(workspace + ' .lk-edits button') && window.releaseRequests === 0
      """, ["details": details, "workspace": workspace])
    try await editor.expectSameDraft("the original draft remains open after the peer discard")
    try await reviewer.fill(conversation + " form textarea", prompt)
    try await reviewer.click(conversation + " input[aria-label='Include \(plan)']")
    try await reviewer.click(conversation + " input[aria-label='Include \(task)']")
    try await reviewer.click(conversation + " button", named: "Ask Relay")
    try await reviewer.wait("only saved selected records were sent and both proposed changes remain unchecked", """
      const choices = Array.from(document.querySelectorAll(shelf + ' input[type="checkbox"]'));
      return window.scopeAccepted && window.releaseRequests === 1 &&
        choices.length === 2 && choices.every(choice => !choice.checked);
      """, ["shelf": proposal])
    try await reviewer.dates(originalLaunch, "review left all three dates unchanged", requests: 1)
    try await reviewer.click(proposal + " input[aria-label='Apply changes to \(plan)']")
    try await reviewer.click(proposal + " button", named: "Apply selected")
    try await reviewer.dates(revisedLaunch, "the reviewer applied only the launch date", requests: 1)
    try await editor.dates(revisedLaunch, "the already-open editor window refreshed without navigation", requests: 0)
    try await editor.expectSameDraft("the exact unsaved text stayed in the same open editor")
  } else {
    try await reviewer.openSharedProject()
    try await editor.openSharedProject()
    try await reviewer.dates(revisedLaunch, "the approved date survived relaunch", requests: 0)
    try await editor.dates(revisedLaunch, "the relaunched editor sees the saved change", requests: 0)
    try await editor.click(workspace + " .lk-edits button")
    try await editor.rememberDraft("the exact unsaved text reopened after relaunch")
    try await reviewer.click(workspace + " .lk-top button", named: "Undo last change")
    try await reviewer.dates(revisedLaunch, "reviewing undo left the saved date in place", requests: 0)
    try await reviewer.click(workspace + " .lk-undo button", named: "Confirm undo")
    try await reviewer.dates(originalLaunch, "confirmed undo restored the original release date", requests: 0)
    try await editor.dates(originalLaunch, "undo propagated to the other open window", requests: 0)
    try await editor.expectSameDraft("undo preserved the exact draft in the same open editor")

    // Keep the reopened Notes draft while a second editor updates the same
    // field and assigns an owner. Only Notes should need a choice.
    let owner = details + " [data-record-field='owner'] input"
    try await reviewer.click(workspace + " button", named: "Open " + update)
    try await reviewer.fill(owner, "Samir")
    try await reviewer.fill(details + " textarea", "Approved announcement.")
    try await reviewer.click(details + " button", named: "Save changes")
    try await editor.wait("only the overlapping notes need a choice", """
      const root = document.querySelector(details + ' .lk-conflict');
      const radios = root?.querySelectorAll('input[type=radio]');
      return radios?.length === 2 && [...radios].every(r => !r.checked) &&
        root.querySelector('legend')?.textContent === 'Notes' &&
        root.querySelector('button')?.disabled && root.textContent.includes('Samir');
      """, ["details": details])
    try await editor.click(details + " .lk-conflict input[type=radio]")
    try await editor.click(details + " button", named: "Update draft")
    try await editor.expectSameDraft("the editor retained the local note after resolving the conflict")
    try await editor.wait("the saved owner is part of the updated draft", """
      return document.querySelector(owner)?.value === 'Samir';
      """, ["owner": owner])
    try await editor.click(details + " button", named: "Save changes")
    try await editor.wait("the resolution was saved", """
      return !document.querySelector(details) && window.releaseRequests === 0;
      """, ["details": details])
    try await editor.click(workspace + " button", named: "Open " + update)
    try await editor.wait("the record contains both authors' changes", """
      return document.querySelector(details + ' textarea')?.value === draft &&
        document.querySelector(owner)?.value === 'Samir' && window.releaseRequests === 0;
      """, ["details": details, "owner": owner, "draft": draft])
  }
}

@main @MainActor
struct LinkedWindowsSmoke {
  static func main() async {
    do {
      let args = CommandLine.arguments
      guard #available(macOS 14.0, *), args.count == 4, let origin = URL(string: args[1]),
        origin.scheme == "http", origin.host == "127.0.0.1", let port = origin.port,
        port != 14321, let identifier = UUID(uuidString: args[2])
      else { throw WindowCheckFailed("Expected macOS 14+, a disposable Relay origin and a named WebKit store.") }

      NSApplication.shared.setActivationPolicy(.prohibited)
      switch args[3] {
      case "write", "read":
        try await exercise(args[3], origin: origin, identifier: identifier)
      case "cleanup":
        // Initialize the WebKit run loop without reopening the named store.
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let initializer = WKWebView(frame: .zero, configuration: config)
        defer { withExtendedLifetime(initializer) {} }
        try await WKWebsiteDataStore.remove(forIdentifier: identifier)
      default:
        throw WindowCheckFailed("Unknown linked workspace window test phase.")
      }
    } catch {
      FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
      exit(1)
    }
  }
}
