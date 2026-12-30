import AppKit
import WebKit

private let message = "  Review the agenda\n\nAdd a time for the handoff.  "
private let messageTitle = "Review the agenda Add a time for the handoff."
private let prompt = "Write a handoff note"
private let reply = "Share the updated checklist."
private let edited = "  # Handoff\n\n- Share the checklist\n- Confirm café hours ☕️\n"
private let composer = "textarea[aria-label='Message Relay']"
private let editor = "textarea[aria-label='Draft text']"
private let card = ".continue-working > button"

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
      const realFetch = window.fetch.bind(window);
      window.fetch = (input, options) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        if (url.pathname !== '/api/desks/routine-assist') return realFetch(input, options);
        window.resumeRequests++;
        const body = JSON.parse(options?.body ?? '{}');
        if (\(writing) && window.resumeRequests === 1 && body.mode === 'chat' && body.prompt === '\(prompt)') {
          const result = { text: '\(reply)', kind: 'answer', name: '', fields: [], instructions: '' };
          return Promise.resolve(Response.json({ result }));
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
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
      """, ["selector": selector, "text": text])
  }

  func click(_ selector: String, _ label: String) async throws {
    try await wait("opening \(label)", """
      const button = document.querySelector(selector);
      if (!button || button.disabled) return false;
      button.click();
      return true;
      """, ["selector": selector])
  }

  func write() async throws {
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
    try await wait("the exact reply edit was saved and remains open at exit", """
      return document.querySelector(selector)?.value === text &&
        document.querySelector('.working-draft footer')?.textContent.includes('Saved in this chat') &&
        sessionStorage.getItem('relay:chat:active')?.endsWith(':0') && window.resumeRequests === 1;
      """, ["selector": editor, "text": edited])
  }

  func read() async throws {
    let replyLabel = "Reply 1 · " + prompt
    let messageLabel = "Message · " + messageTitle
    try await wait("Today starts fresh with both draft choices and no private editor open", """
      const cards = Array.from(document.querySelectorAll(card), b => b.getAttribute('aria-label'));
      return cards.length === 2 && cards.includes(replyLabel) && cards.includes(messageLabel) &&
        window.resumeStartedWithoutSelection && document.querySelector(composer)?.value === '' &&
        !document.querySelector('.working-draft, .relay-transcript');
      """, ["card": card, "replyLabel": replyLabel, "messageLabel": messageLabel, "composer": composer])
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
