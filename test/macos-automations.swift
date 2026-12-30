import AppKit
import WebKit

@main @MainActor
struct WeeklyCheck {
  static func main() async throws {
    let args = CommandLine.arguments
    guard args.count == 5, let url = URL(string: args[1]), url.host == "127.0.0.1",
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
          arguments: ["values": values], in: nil, contentWorld: .page) as? Bool, ready {
          print("Verified " + name)
          return
        }
        try await Task.sleep(for: .milliseconds(100))
      }
      FileHandle.standardError.write(Data(("Failed " + name + "\n").utf8))
      exit(1)
    }
    try await verify("workspace", "return click('Automations')")
    if args[3] == "schedule" {
      let (second, other) = openWindow()
      defer { second.close() }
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
        const due = new Date(Date.now()+8500);
        fill(time,new Date(+due-due.getTimezoneOffset()*60000).toISOString().slice(0,19));
        return true;
        """)
      try await verify("second window opens Automations", "return click('Automations')", in: other)
      try await verify("same review reopened in second window", """
        const reopen = get('.automation-recovery button');
        if (!reopen || reopen.disabled) return false;
        reopen.click();
        return true;
        """, in: other)
      try await verify("second window approves the schedule", """
        return get('.automation-fresh textarea')?.value === values[0] && click('Approve weekly schedule');
        """, in: other)
      try await verify("first window keeps its inputs and blocks duplicate approvals", """
        const controls = [...document.querySelectorAll('.automation-dialog button')];
        const disabled = text => controls.some(b => b.disabled && b.textContent.trim() === text);
        return get('.automation-fresh textarea')?.value === values[0] &&
          controls.some(b => b.textContent.trim() === 'Start a separate review') &&
          disabled('Run once') && disabled('Approve weekly schedule');
        """)
      try await verify("exactly one new report", """
        return document.querySelectorAll('.automation-runs details').length === 1 &&
          get('.automation-runs pre')?.textContent.includes('82') && click('Disable')
        """)
      try await verify("closing stale review", "return click('Close automations')")
      try await verify("discard only the stale review", "return click('Discard and close')")
      try await verify("returning to run history", "return click('Automations')")
    }
    try await verify("disabled", "return !!get('.automation-status[data-status=disabled]')")
    try await verify("review", """
      const item = get('.automation-runs details')
      if(!item) return false;
      item.open = true;
      return click('Open as draft');
      """)
    try await verify("editable result", """
      const field=get('.routine-output textarea')
      return field?.value.includes('82') && !field.disabled && !field.readOnly
      """)
  }
}
