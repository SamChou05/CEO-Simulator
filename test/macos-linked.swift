import AppKit
import WebKit

private let name = "Reviewed launch"
private let plan = "Launch notes"
private let task = "Publish checklist"
private let update = "Customer update"
private let planBody = "Launch is scheduled for June 12."
private let taskBody = "Checklist sign-off must precede launch."
private let draftBody = "  Unfinished customer note.\n\nKeep this café reference local.\n"
private let prompt = "What would a two week launch delay affect?"
private let csv = """
ID,Kind,Title,Body,Date,Owner,Status,Dependencies
p,plan,\(plan),\(planBody),2026-06-12,Ada,Ready,u
t,task,\(task),\(taskBody),2026-06-10,Sam,Planned,p
u,update,\(update),Draft update for the team,,Maya,Draft,
"""
private let importing = "dialog.linked-import[open]"
private let workspace = "dialog[aria-label='\(name)'][open]"
private let picker = "select[aria-label='Open linked workspace']"
private let details = "dialog[aria-label='Record details'][open]"
private let conversation = workspace + " [aria-label='Workspace conversation']"
private let review = conversation + " [aria-label='Review proposed changes']"

private struct LinkedCheckFailed: LocalizedError {
  let errorDescription: String?

  init(_ description: String) { errorDescription = description }
}

@available(macOS 14.0, *)
@MainActor
private struct LinkedPage {
  let browser: WKWebView

  init(origin: URL, identifier: UUID, writing: Bool) {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = WKWebsiteDataStore(forIdentifier: identifier)
    config.userContentController.addUserScript(WKUserScript(source: """
      window.linkedRequests = 0;
      window.linkedScopeVerified = false;
      window.linkedScopeProblem = null;
      const realFetch = window.fetch.bind(window);
      window.fetch = (input, options) => {
        const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
        if (path !== '/api/desks/linked-assist') return realFetch(input, options);
        window.linkedRequests++;
        const invalid = (problem) => {
          window.linkedScopeProblem = problem;
          return Promise.resolve(Response.json({ error: 'Unexpected linked workspace request.' }, { status: 422 }));
        };
        if (!\(writing) || window.linkedRequests !== 1 || options?.method !== 'POST') return invalid('request count or method');
        const { prompt, items, views, ...extra } = JSON.parse(options.body);
        const plan = items?.find(item => item.title === '\(plan)');
        const task = items?.find(item => item.title === '\(task)');
        const allowed = ['id', 'revision', 'kind', 'title', 'body', 'date', 'owner', 'status', 'links'];
        const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
        if (prompt !== '\(prompt)' || !Array.isArray(views) || Object.keys(extra).some(key => key !== 'account'))
          return invalid('request shape');
        if (items?.length !== 2 || plan?.kind !== 'plan' || task?.kind !== 'task') return invalid('selected records');
        if (plan.body !== '\(planBody)' || task.body !== '\(taskBody)' || plan.date !== '2026-06-12' || task.date !== '2026-06-10')
          return invalid('saved values');
        if (plan.links.length || task.links.length !== 1 || task.links[0] !== plan.id) return invalid('scoped links');
        if (items.some(item => item.revision !== 1 || !uuid.test(item.id) ||
            Object.keys(item).length !== allowed.length || Object.keys(item).some(key => !allowed.includes(key))))
          return invalid('record shape');
        window.linkedScopeVerified = true;
        const result = {
          answer: 'Move the launch and the preceding checklist by two weeks.',
          citations: [
            { id: plan.id, revision: plan.revision, quote: 'scheduled for June 12' },
            { id: task.id, revision: task.revision, quote: 'must precede launch' },
          ],
          changes: [
            { id: plan.id, revision: plan.revision, patch: { date: '2026-06-26' }, reason: 'Delay launch by fourteen days.' },
            { id: task.id, revision: task.revision, patch: { date: '2026-06-24' }, reason: 'Preserve checklist lead time.' },
          ],
          views: [{ name: 'Milestones', kinds: ['plan', 'task', 'update'], layout: 'timeline', labels: { date: 'Milestone' } }],
        };
        return Promise.resolve(Response.json({ result }));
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
    var message = "Failed \(label)" + (lastError.map { ": " + $0.localizedDescription } ?? "")
    if let diagnose, let state = try? await browser.callAsyncJavaScript(diagnose, arguments: arguments,
      in: nil, contentWorld: .page) as? String {
      message += "\nWebKit state: " + state
    }
    throw LinkedCheckFailed(message)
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

  func dates(_ expectedPlan: String, _ label: String, requests: Int) async throws {
    try await wait(label, """
      const dialog = document.querySelector(workspace);
      const date = title => dialog?.querySelector('button[aria-label="Open ' + title + '"] time')?.dateTime;
      return date(plan) === expectedPlan && date(task) === '2026-06-10' &&
        !Array.from(dialog.querySelectorAll('nav button')).some(button => button.textContent.trim() === 'Milestones') &&
        window.linkedRequests === requests;
      """, ["workspace": workspace, "plan": plan, "task": task, "expectedPlan": expectedPlan, "requests": requests])
  }

  func draftStillOpen(_ label: String) async throws {
    try await wait(label, """
      return document.querySelector(details + ' textarea')?.value === text &&
        document.querySelector(details + ' [role="status"]')?.textContent.trim() === 'Draft on this device';
      """, ["details": details, "text": draftBody])
  }

  // Calling click() or dispatching change on a clipped control still works.
  // Check the actual WebKit hit targets before driving the import.
  func reachable(_ label: String, _ selector: String, count: Int = 1) async throws {
    try await wait(label, """
      const controls = document.querySelectorAll(selector);
      if (controls.length !== count || innerWidth !== 840 || innerHeight !== 560) return false;
      return Array.from(controls).every(control => {
        if (control.disabled) return false;
        control.scrollIntoView({block: 'nearest', inline: 'nearest'});
        const box = control.getBoundingClientRect();
        return box.width > 0 && box.height > 6 &&
          [box.top + 3, box.top + box.height / 2, box.bottom - 3].every(y =>
            control.contains(document.elementFromPoint(box.left + box.width / 2, y)));
      });
      """, ["selector": importing + " " + selector, "count": count], diagnose: """
      return JSON.stringify({
        viewport: [innerWidth, innerHeight],
        formHeight: document.querySelector('.linked-import > form')?.clientHeight,
        controls: Array.from(document.querySelectorAll(selector), el => el.getBoundingClientRect())
      });
      """)
  }

  func write() async throws {
    let previousSize = browser.frame.size
    browser.setFrameSize(NSSize(width: 840, height: 560))
    try await click("button", named: "Import a plan")
    try await reachable("the file chooser is reachable", ".linked-import-picker button.btn")
    try await wait("providing a local CSV in the import picker", """
      const picker = document.querySelector(selector);
      if (!picker || picker.disabled) return false;
      const files = new DataTransfer();
      files.items.add(new File([csv], 'Plan.csv', {type: 'text/csv'}));
      picker.files = files.files;
      picker.dispatchEvent(new Event('change', {bubbles: true}));
      return true;
      """, ["selector": importing + " input[type='file'][aria-label='Choose plan files']", "csv": csv])
    try await reachable("workspace name is reachable", ".linked-import-name input")
    try await fill(importing + " .linked-import-name input", name)
    try await reachable("all CSV mappings are reachable", ".linked-import-mapping select", count: 8)
    try await reachable("Create workspace is reachable", "button[type='submit']")
    try await click(importing + " button", named: "Create workspace")
    browser.setFrameSize(previousSize)
    try await dates("2026-06-12", "the imported plan and task have their original dates", requests: 0)
    try await click(workspace + " button", named: "Open " + update)
    try await fill(details + " textarea", draftBody)
    try await draftStillOpen("the separate update draft is saved on this device")
    try await click(details + " button", named: "Close record")

    try await fill(conversation + " form textarea", prompt)
    try await wait("the workspace begins with no records in scope", """
      const boxes = Array.from(document.querySelectorAll(selector));
      return boxes.length === 3 && boxes.every(box => !box.checked && !box.disabled) && window.linkedRequests === 0;
      """, ["selector": conversation + " input[type='checkbox']"])
    try await click(conversation + " input[aria-label='Include \(plan)']")
    try await click(conversation + " input[aria-label='Include \(task)']")
    try await click(conversation + " button", named: "Ask Relay")
    try await wait("reviewing grounded changes without preselection or workspace edits", """
      const panel = document.querySelector(review);
      const changeChoices = Array.from(panel?.querySelectorAll('input[type="checkbox"]') ?? []);
      const labels = Array.from(panel?.querySelectorAll('.linked-view-list li span') ?? []);
      return window.linkedScopeVerified && window.linkedRequests === 1 && changeChoices.length === 3 &&
        changeChoices.every(choice => !choice.checked) &&
        labels.some(label => label.textContent.includes('Date label') && label.textContent.includes('Milestone')) &&
        document.querySelector(conversation + ' [aria-label="Citations"] q')?.textContent === '\(planBody)';
      """, ["review": review, "conversation": conversation], diagnose: """
      const panel = document.querySelector(review);
      return JSON.stringify({
        requests: window.linkedRequests ?? null,
        scopeVerified: window.linkedScopeVerified ?? null,
        scopeProblem: window.linkedScopeProblem ?? null,
        reviewVisible: !!panel,
        choiceCount: panel?.querySelectorAll('input[type="checkbox"]').length ?? 0,
        citationCount: document.querySelectorAll(conversation + ' [aria-label="Citations"] q').length,
        labelChangeVisible: !!panel?.textContent.includes('Milestone'),
        alertVisible: !!document.querySelector(conversation + ' [role="alert"]')
      });
      """)
    try await dates("2026-06-12", "previewing the proposal changed no records or views", requests: 1)
    try await click(conversation + " .linked-citations li:nth-child(2) button")
    try await wait("the exact citation with its surrounding text", """
      const passage = document.querySelector('.lk-cited');
      return passage?.querySelector('mark')?.textContent === 'must precede launch' &&
        passage.querySelector('blockquote').textContent === expected;
      """, ["expected": taskBody])
    try await click(details + " .lk-cited button", named: "Go to field")
    try await wait("selecting the saved phrase without changing the record", """
      const input = document.querySelector('.linked-record textarea');
      return input === document.activeElement && input.value === expected &&
        input.value.slice(input.selectionStart, input.selectionEnd) === 'must precede launch' &&
        document.querySelector('.linked-record .lk-foot .primary')?.disabled && window.linkedRequests === 1;
      """, ["expected": taskBody])
    try await click(details + " button", named: "Close record")
    try await click(review + " input[type='checkbox'][aria-label='Apply changes to \(plan)']")
    try await click(review + " button", named: "Apply selected")
    try await dates("2026-06-26", "only the explicitly selected launch change was applied", requests: 1)
    try await wait("the separate draft and undo are visible before quitting", """
      const panel = document.querySelector(workspace);
      return !!panel?.querySelector('.lk-edits button') &&
        Array.from(panel.querySelectorAll('button')).some(button =>
          button.textContent.trim() === 'Undo last change' && !button.disabled);
      """, ["workspace": workspace])
  }

  func read() async throws {
    try await wait("opening the workspace explicitly from Today after restart", """
      if (document.querySelector(workspace) || window.linkedRequests !== 0) return false;
      const menu = document.querySelector(picker);
      const option = Array.from(menu?.options ?? []).find(option => option.textContent.trim() === name);
      if (!option) return false;
      menu.value = option.value;
      menu.dispatchEvent(new Event('change', {bubbles: true}));
      return true;
      """, ["workspace": workspace, "picker": picker, "name": name])
    try await dates("2026-06-26", "only the approved date survived restart", requests: 0)
    try await click(workspace + " .lk-top button", named: "Undo last change")
    try await dates("2026-06-26", "reviewing undo left the approved date in place", requests: 0)
    try await click(workspace + " .lk-undo button", named: "Confirm undo")
    try await dates("2026-06-12", "undo restored the original launch date without sending a request", requests: 0)
    try await click(workspace + " .lk-edits button")
    try await draftStillOpen("the exact independent update draft survived restart and undo")
  }
}

@main @MainActor
struct LinkedSmoke {
  static func main() async {
    do {
      let args = CommandLine.arguments
      guard #available(macOS 14.0, *), args.count == 4, let origin = URL(string: args[1]),
        origin.scheme == "http", origin.host == "127.0.0.1", let port = origin.port,
        port != 14321, let identifier = UUID(uuidString: args[2])
      else { throw LinkedCheckFailed("Expected macOS 14+, a disposable Relay origin and a named WebKit store.") }

      NSApplication.shared.setActivationPolicy(.prohibited)
      switch args[3] {
      case "write":
        try await LinkedPage(origin: origin, identifier: identifier, writing: true).write()
      case "read":
        try await LinkedPage(origin: origin, identifier: identifier, writing: false).read()
      case "cleanup":
        // Initialize the WebKit run loop without opening the named store again.
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let initializer = WKWebView(frame: .zero, configuration: config)
        defer { withExtendedLifetime(initializer) {} }
        try await WKWebsiteDataStore.remove(forIdentifier: identifier)
      default:
        throw LinkedCheckFailed("Unknown linked workspace test phase.")
      }
    } catch {
      FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
      exit(1)
    }
  }
}
