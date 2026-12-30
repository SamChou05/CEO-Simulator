import AppKit
import WebKit

@main @MainActor
struct WeeklyCheck {
  static func main() async throws {
    let args = CommandLine.arguments
    guard args.count == 6, let url = URL(string: args[1]), url.host == "127.0.0.1",
      let port = url.port, port != 14321, args[2].hasPrefix("custom-"),
      let values = try JSONSerialization.jsonObject(with: Data(args[4].utf8)) as? [String]
    else { throw CocoaError(.fileReadCorruptFile) }
    NSApplication.shared.setActivationPolicy(.prohibited)
    let store = WKWebsiteDataStore.nonPersistent()
    func openWindow() -> (NSWindow, WKWebView) {
      let config = WKWebViewConfiguration()
      config.websiteDataStore = store
      config.userContentController.addUserScript(WKUserScript(source:
        "sessionStorage.setItem('relay:desk', '" + args[2] + "')",
        injectionTime: .atDocumentStart, forMainFrameOnly: true))
      let frame = NSRect(x: 0, y: 0, width: 1280, height: 820)
      let browser = WKWebView(frame: frame, configuration: config)
      let window = NSWindow(contentRect: frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.contentView = browser
      browser.load(URLRequest(url: url))
      return (window, browser)
    }
    let (window, browser) = openWindow()
    defer { window.close() }
    let privateEdit = "  EXCLUDED draft from the original window\nKeep for next week.  "
    let helpers = """
      const get = s => document.querySelector(s);
      const click = text => {
        const button = [...document.querySelectorAll('button')].find(b =>
          !b.disabled && (b.getAttribute('aria-label') || b.textContent.trim()) === text);
        if (!button) return false;
        button.click();
        return true;
      };
      const fill = (field, value) => {
        const proto = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      };
      """
    func verify(_ name: String, _ script: String, in view: WKWebView? = nil) async throws {
      for _ in 0..<340 {
        if let ready = try? await (view ?? browser).callAsyncJavaScript(helpers + "\n" + script,
          arguments: ["values": values, "privateEdit": privateEdit, "output": args[5]],
          in: nil, contentWorld: .page) as? Bool, ready {
          print("Verified " + name)
          return
        }
        try await Task.sleep(for: .milliseconds(100))
      }
      FileHandle.standardError.write(Data(("Failed " + name + "\n").utf8))
      exit(1)
    }
    try await verify("workspace", "return click('Automations')")
    if args[3] == "recover" {
      let (second, other) = openWindow()
      defer { second.close() }
      try await verify("original unsent review", """
        const field = get('.automation-fresh textarea');
        if (!field || !navigator.locks) return false;
        window.addEventListener('storage', e => e.stopImmediatePropagation(), true);
        fill(field, privateEdit);
        return true;
        """)
      try await verify("second window opens review list", "return click('Automations')", in: other)
      try await verify("reopen in second window", """
        const button = get('.automation-recovery button');
        if (!button || button.disabled) return false;
        button.click();
        return true;
        """, in: other)
      try await verify("edit shared copy", """
        const field = get('.automation-fresh textarea');
        if (field?.value !== privateEdit) return false;
        fill(field, 'Different local client');
        return true;
        """, in: other)
      try await verify("close competing copy", "return click('Close automations')", in: other)
      try await verify("discard only competing copy", "return click('Discard and close')", in: other)
      try await verify("original still open", "return get('.automation-fresh textarea')?.value === privateEdit")
      try await verify("one protected backup before navigation", """
        window.leaving = true;
        const keys = Object.keys(localStorage).filter(k => k.startsWith('relay:automation-review:'));
        return keys.length === 1 && JSON.parse(localStorage.getItem(keys[0])).form.inputs[0] === privateEdit;
        """)
      browser.reload()
      try await verify("return to Automations", "return !window.leaving && click('Automations')")
      try await verify("recover after reload without a storage event", """
        const rows = document.querySelectorAll('.automation-recovery button');
        if (rows.length !== 1 || rows[0].disabled) return false;
        rows[0].click();
        return true;
        """)
      try await verify("original still recovered", "return get('.automation-fresh textarea')?.value === privateEdit")
      return
    }
    if args[3] == "schedule" {
      let (second, other) = openWindow()
      defer { second.close() }
      // Both real clicks must submit before either window learns of the
      // other's approval. Hold only the original request, never fake a reply.
      let observe = """
        const send = window.fetch.bind(window);
        window.approvals = [];
        window.fetch = async (input, options) => {
          if (input !== '/api/desks/automations') return send(input, options);
          const {action, id, reviewId, revision, dueAt} = JSON.parse(options.body);
          if (action !== 'schedule' && action !== 'once') return send(input, options);
          const receipt = {action, id, reviewId, revision, dueAt};
          window.approvals.push(receipt);
          if (hold) await new Promise(resolve => { window.releaseApproval = resolve });
          const response = await send(input, options);
          receipt.status = response.status;
          return response;
        };
        """
      try await verify("inspect an earlier report from the suggestion", """
        const link = [...document.querySelectorAll('.automation-suggestion li button')]
          .find(b => b.textContent.trim() === 'Week 1');
        if (!link) return false;
        link.click();
        return true;
        """)
      try await verify("only the requested inputs and saved report are visible", """
        const panel = get('dialog.automation-example[open]');
        return panel?.innerText.includes('EXCLUDED 1') && panel.innerText.includes('Previous result 1')
          && !panel.innerText.includes('EXCLUDED 2') && click('Close example');
        """)
      try await verify("returned to the same example with blank fresh inputs", """
        return document.activeElement?.textContent.trim() === 'Week 1'
          && [...document.querySelectorAll('.automation-fresh textarea')].every(el => !el.value);
        """)
      try await verify("suggestion", "return click('Use suggested steps')")
      try await verify("explicit preference", """
        const preference = get('.automation-preference input');
        if (!preference || preference.checked) return false;
        preference.click();
        return true;
        """)
      try await verify("new figures", """
        const inputs = [...document.querySelectorAll('.automation-fresh textarea')];
        const time = get('input[type=datetime-local]');
        if (!time || inputs.length !== values.length) return false;
        inputs.forEach((el,i) => fill(el, values[i]));
        const due = new Date(Date.now()+12500);
        fill(time,new Date(+due-due.getTimezoneOffset()*60000).toISOString().slice(0,19));
        return true;
        """)
      try await verify("second window opens Automations", "return click('Automations')", in: other)
      let reopen = """
        const reopen = get('.automation-recovery button');
        if (!reopen || reopen.disabled) return false;
        reopen.click();
        return true;
        """
      try await verify("same review reopened in second window", reopen, in: other)
      try await verify("second window has the shared inputs", """
        const inputs = document.querySelectorAll('.automation-fresh textarea');
        return values.every((value, i) => inputs[i]?.value === value);
        """, in: other)
      for view in [browser, other] {
        _ = try await view.callAsyncJavaScript(observe, arguments: ["hold": view === browser],
          in: nil, contentWorld: .page)
      }
      try await verify("first window makes a private edit", """
        fill(get('.automation-fresh textarea'), privateEdit);
        return true;
        """)
      try await verify("original window submits its competing approval", """
        return get('.automation-fresh textarea')?.value === privateEdit && click('Approve weekly schedule');
        """)
      try await verify("original approval is in flight", "return !!window.releaseApproval")
      try await verify("second window approves the schedule", """
        return get('.automation-fresh textarea')?.value === values[0] && click('Approve weekly schedule');
        """, in: other)
      try await verify("second window receives a real acceptance", """
        return window.approvals.length === 1 && window.approvals[0].status === 200 &&
          get('.automation-job')?.dataset.job === window.approvals[0].id;
        """, in: other)
      _ = try await browser.evaluateJavaScript("window.releaseApproval()")
      try await verify("original window receives a conflict", """
        return window.approvals.length === 1 && window.approvals[0].status === 409;
        """)
      let protectedEdit = """
        const controls = [...document.querySelectorAll('.automation-dialog button')];
        const disabled = text => controls.some(b => b.disabled && b.textContent.trim() === text);
        const inputs = document.querySelectorAll('.automation-fresh textarea');
        return values.every((value, i) => inputs[i]?.value === (i === 0 ? privateEdit : value)) &&
          controls.some(b => b.textContent.trim() === 'Start a separate review') &&
          disabled('Run once') && disabled('Approve weekly schedule');
        """
      try await verify("first window keeps its edit and blocks duplicate approvals", protectedEdit)
      try await verify("close the competing review", "return click('Close automations')")
      try await verify("keep the private edit", "return click('Keep for later')")
      try await verify("reopen Automations", "return click('Automations')")
      try await verify("reopen the competing review", reopen)
      try await verify("recovered draft stays protected after reopening", protectedEdit)
      try await verify("exactly one new report", """
        return document.querySelectorAll('.automation-runs details').length === 1 &&
          get('.automation-runs pre')?.textContent === output && click('Disable')
        """)
      for view in [browser, other] {
        guard let receipts = try await view.evaluateJavaScript("JSON.stringify(window.approvals)") as? String
        else { throw CocoaError(.fileReadCorruptFile) }
        print("Approvals " + receipts)
      }
      try await verify("closing stale review", "return click('Close automations')")
      try await verify("discard only the stale review", "return click('Discard and close')")
      try await verify("returning to run history", "return click('Automations')")
    }
    try await verify("disabled", "return !!get('.automation-status[data-status=disabled]')")
    // Read the original report in a fresh WebKit process at each step.
    // The summary, review actions and editable copy must refer to the same run.
    func report(_ status: String, click action: String? = nil) async throws {
      try await verify(status + (action.map { " → " + $0 } ?? ""), """
        const item = get('.automation-runs details');
        if (!item?.querySelector('summary')?.textContent.includes('\(status)') ||
            item.querySelector('pre')?.textContent !== output) return false;
        item.open = true;
        const buttons = [...item.querySelectorAll('button')];
        const enabled = label => buttons.find(b => b.textContent.trim() === label &&
          !b.disabled && b.getClientRects().length);
        if (!enabled('Open as draft')) return false;
        const action = '\(action ?? "")';
        if (!action) return true;
        const button = enabled(action);
        if (!button) return false;
        button.click();
        return true;
        """)
    }
    switch args[3] {
    case "decline":
      try await report("Needs review", click: "Decline report")
      try await report("Declined")
      return
    case "undo":
      try await report("Declined", click: "Undo decision")
      try await report("Needs review")
      return
    case "accept":
      try await report("Needs review", click: "Accept report")
      try await report("Accepted")
      return
    case "schedule":
      try await report("Needs review", click: "Open as draft")
    case "read":
      try await report("Accepted", click: "Open as draft")
    default:
      throw CocoaError(.fileReadCorruptFile)
    }
    try await verify("editable result", """
      const field=get('.routine-output textarea')
      return field?.value === output && !field.disabled && !field.readOnly
      """)
    if args[3] == "schedule" {
      try await verify("edit the generated report", """
        fill(get('.routine-output textarea'), output + ' Reviewed on Mac.')
        return true
        """)
      try await verify("save the reviewed output", "return click('Save entry')")
      try await verify("save confirmed", """
        return get('.routine-entry')?.innerText.includes('Entry saved.')
        """)
    } else {
      try await verify("a second save requires an explicit copy after relaunch", """
        return get('.routine-entry button[type=submit]')?.disabled &&
          get('.routine-entry')?.innerText.includes('This report was already saved.') &&
          get('.routine-entry')?.innerText.includes('Save as another entry') &&
          get('.routine-output textarea')?.value === output
        """)
    }
  }
}
