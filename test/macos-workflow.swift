import AppKit
import WebKit

// Exercise the real WebKit reply bridge without opening a system save panel.
@MainActor
private final class DraftReceiver: NSObject, WKScriptMessageHandlerWithReply {
  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping @MainActor (Any?, String?) -> Void
  ) {
    guard let view = message.webView, message.frameInfo.isMainFrame,
      controller === view.configuration.userContentController,
      message.frameInfo.request.url?.host == "127.0.0.1",
      message.frameInfo.securityOrigin.port == view.url?.port,
      let body = message.body as? [String: String],
      body == ["name": "Brief-copy.md", "text": "Revised local note"]
    else { replyHandler(nil, "Unexpected export"); return }
    replyHandler(true, nil)
  }
}

// Production bundle, offscreen renderer and disposable website data. The test
// process never activates a window or reads the user's browser state.
@main @MainActor
struct WorkflowSmoke {
  static func main() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.userContentController.addScriptMessageHandler(
      DraftReceiver(), contentWorld: .page, name: "saveDraft")
    let browser = WKWebView(
      frame: NSRect(x: 0, y: 0, width: 1320, height: 820), configuration: config)
    let args = CommandLine.arguments
    guard args.count == 2, let origin = URL(string: args[1]), origin.host == "127.0.0.1",
      origin.scheme == "http"
    else { exit(1) }
    browser.load(URLRequest(url: URL(string: "#start", relativeTo: origin)!.absoluteURL))
    func check(_ js: String, _ label: String) async throws {
      for _ in 0..<120 {
        if let yes = try? await browser.evaluateJavaScript(js) as? Bool, yes {
          print("Verified " + label)
          return
        }
        try await Task.sleep(nanoseconds: 100_000_000)
      }
      print("Failed " + label)
      exit(2)
    }
    func press(_ selector: String, _ label: String) async throws {
      try await check(
        """
        (() => {
            const b = Array.from(document.querySelectorAll('\(selector)')).find(button =>
                (button.getAttribute('aria-label') || button.innerText.trim()) === '\(label)')
            if (!b) return false
            b.click()
            return true
        })()
        """, label)
    }
    try await check(
      "!!document.querySelector('textarea[aria-label=\"Message Relay\"]')", "Today chat on first launch")
    // Script the reply and suggested edit in the offscreen WebKit process. No provider or
    // system clipboard is involved. Exercise the production local store.
    try await check(
      """
      (() => {
        const send = window.fetch.bind(window)
        window.fetch = (url,options) => {
          if (!String(url).endsWith('/api/desks/routine-assist')) return send(url,options)
          const body = JSON.parse(options.body)
          if (body.mode === 'rewrite') {
            if (body.text !== 'revision' || body.prompt !== 'Use a synonym' || 'history' in body)
              throw new Error('Unexpected revision scope')
            return Promise.resolve(Response.json({result:{text:'edit'}}))
          }
          if (body.prompt==='What changed?') {
            if (body.source!=='revision' || body.history.length!==1 || JSON.stringify(body).includes('My private'))
              throw new Error('Unexpected attachment scope')
            return Promise.resolve(Response.json({result:{
              kind:'answer', text:'Selected passage received', fields:[], name:'', instructions:''
            }}))
          }
          return Promise.resolve(Response.json({result:{
            kind:'answer', text:'Original draft', fields:[], name:'', instructions:''
          }}))
        }
        window.fillText = (el,text) => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,text)
          el.dispatchEvent(new Event('input',{bubbles:true}))
          return true
        }
        return fillText(document.querySelector('.relay-compose textarea'),'Write a brief')
      })()
      """, "chat input")
    try await press(".relay-compose button", "Send message")
    try await press(".relay-answer-actions button", "Edit draft")
    try await check(
      """
      (() => {
        const editor=document.querySelector('.working-draft textarea')
        return editor?.value==='Original draft' &&
          editor.getBoundingClientRect().left >= document.querySelector('.relay-chat').getBoundingClientRect().right &&
          fillText(editor,'My private revision')
      })()
      """, "side by side working draft")
    try await check(
      "document.querySelector('.working-draft footer')?.innerText.includes('Saved in this chat')",
      "draft persistence")
    try await check(
      "(document.querySelector('.working-draft textarea').setSelectionRange(11,19),true)",
      "select one word")
    try await press(".working-tools button", "Revise")
    try await check(
      "fillText(document.querySelector('dialog[open] textarea'),'Use a synonym')",
      "revision instructions")
    try await press("dialog[open] button", "Suggest changes")
    try await check(
      "document.querySelector('dialog[open] ins')?.textContent==='edit' && document.querySelector('.working-draft textarea').value==='My private revision'",
      "review a suggestion without changing the draft")
    try await press("dialog[open] button", "Apply revision")
    try await check(
      "document.querySelector('.working-draft textarea')?.value==='My private edit'",
      "apply the selection only")
    try await press(".working-draft button", "Draft history")
    try await press("dialog[open] button", "Restore version")
    try await check(
      "document.querySelector('.working-draft textarea')?.value==='My private revision' && document.querySelector('.working-draft footer')?.innerText.includes('Saved in this chat')",
      "restore the previous version")
    try await check(
      "(document.querySelector('.working-draft textarea').setSelectionRange(11,19),true)",
      "select a passage for chat")
    try await press(".working-tools button", "Attach to chat")
    try await check(
      "document.querySelector('dialog[open] pre')?.textContent==='revision'",
      "review chat attachment")
    try await press("dialog[open] button", "Attach to message")
    try await check(
      "!!document.querySelector('.relay-attachment') && fillText(document.querySelector('.relay-compose textarea'),'What changed?')",
      "type beside the attachment")
    try await press(".relay-compose button", "Send message")
    try await check(
      "!!document.querySelector('.relay-sent-attachment') && document.querySelector('.relay-transcript').innerText.includes('Selected passage received')",
      "deliver only the chosen passage")
    try await press(".relay-sent-attachment", "View sent attachment")
    try await check(
      "document.querySelector('dialog[open] pre')?.textContent==='revision'",
      "inspect the sent copy")
    try await press("dialog[open] button", "Close")
    try await check(
      "window.dispatchEvent(new KeyboardEvent('keydown',{key:'n',metaKey:true}))",
      "new chat shortcut")
    try await check(
      "!!document.querySelector('.relay-actions') && !document.querySelector('.working-draft')",
      "separate blank chat")
    try await check(
      "window.dispatchEvent(new KeyboardEvent('keydown',{key:'f',metaKey:true}))",
      "search shortcut")
    try await check(
      "!!document.querySelector('dialog[open] input[aria-label=\"Search chats\"]')",
      "chat search dialog")
    try await check(
      "document.querySelector('dialog[open] input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))",
      "open first search match")
    try await press(".relay-answer-actions button", "Edit draft")
    try await check(
      "document.querySelector('.working-draft textarea')?.value==='My private revision'",
      "draft follows selected chat")
    try await check(
      "window.dispatchEvent(new KeyboardEvent('keydown',{key:'o',metaKey:true}))",
      "open file shortcut")
    try await check(
      """
      (() => {
        const picker = document.querySelector('dialog[open] input[type=file]')
        if (!picker) return false
        const transfer = new DataTransfer()
        transfer.items.add(new File(['Local note'],'Brief.md',{type:'text/markdown'}))
        picker.files = transfer.files
        picker.dispatchEvent(new Event('change',{bubbles:true}))
        return true
      })()
      """, "supply a synthetic Markdown document")
    try await check(
      "document.querySelector('dialog[open] pre')?.textContent==='Local note'",
      "local import preview")
    try await press("dialog[open] button", "Open copy")
    try await check(
      """
      (() => {
        const editor=document.querySelector('.working-draft textarea')
        return editor?.value==='Local note' && fillText(editor,'Revised local note')
      })()
      """, "edit local file copy")
    try await check(
      "document.querySelector('.working-draft footer')?.innerText.includes('Saved in this chat')",
      "file persistence")
    try await check(
      "fillText(document.querySelector('.relay-compose textarea'),'Check the tax')",
      "leave an unsent message beside the file")
    try await check(
      "document.querySelector('.working-draft footer')?.innerText.includes('Saved in this chat')",
      "message persistence")
    browser.reload()
    try await check(
      "!window.fillText && document.querySelector('.working-draft textarea')?.value==='Revised local note'",
      "reopen edited file")
    try await check(
      "window.dispatchEvent(new KeyboardEvent('keydown',{key:'s',metaKey:true}))",
      "save copy shortcut")
    try await press("dialog[open] button", "Save copy")
    try await check(
      "document.querySelector('.working-draft [role=status]')?.textContent==='Copy saved.'",
      "receive the edited file over the WebKit save bridge")
    try await press(".relay-history button", "New chat")

    // Direct native events only to this hidden window. Enter and the next
    // character must reach the matched message without refocusing by script.
    let previousFrame = browser.frame
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 840, height: 560),
      styleMask: .borderless, backing: .buffered, defer: false)
    window.alphaValue = 0
    window.ignoresMouseEvents = true
    window.contentView = browser
    guard window.makeFirstResponder(browser), !window.isVisible else { exit(2) }
    func key(_ code: UInt16, _ chars: String) {
      for type: NSEvent.EventType in [.keyDown, .keyUp] {
        guard let event = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [],
          timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
          context: nil, characters: chars, charactersIgnoringModifiers: chars, isARepeat: false,
          keyCode: code) else { exit(2) }
        window.sendEvent(event)
      }
    }
    try await press(".relay-mobile-history button", "Search chats")
    try await check(
      "innerWidth === 840 && innerHeight === 560 && document.activeElement.matches('dialog[open] input')",
      "compact search ready for typing")
    key(17, "t")
    key(0, "a")
    key(7, "x")
    try await check(
      "document.querySelector('dialog[open] [aria-selected=true] mark')?.textContent === 'tax'",
      "find unsubmitted text beside Brief.md")
    key(36, "\r")
    key(34, "i")
    try await check(
      """
      document.activeElement === document.querySelector('.relay-compose textarea') &&
        document.activeElement.value === 'Check the taxi' &&
        document.querySelector('.working-draft textarea')?.value === 'Revised local note'
      """, "immediate typing edits only the matched message")
    window.contentView = nil
    browser.frame = previousFrame

    try await press(".relay-history button", "New chat")
    try await press(".relay-actions button", "Software project")
    try await press("button", "Map")
    try await press(".map-edit-bar button", "Workflow builder")
    try await press(".wb-starters > button", "Parallel research")
    try await check(
      """
          document.querySelectorAll('.wb-node').length === 3 &&
          document.querySelectorAll('.wb-target').length === 2 &&
          document.querySelector('.wb-view').clientHeight > 100
      """, "three stages and two edges on the canvas")
    try await press(".wb-team button", "Canvas style")
    try await check("document.querySelector('.wb-style')?.open===true", "native modal dialog")
    // Exercise the bundled WebAssembly VM and its worker in native WebKit.
    // Use an isolated saved design so this never starts a provider turn.
    try await check(
      """
      (() => {
        const source = "function render({state,event}) { const n=(state.n||0)+(event?1:0); return {state:{n},view:{type:'button',id:'inc',text:'Sessions '+n}} }"
        const components = [{id:'mac-smoke',name:'Sessions',location:'workspace',source}]
        const current = {name:'Smoke',summary:'Local WebKit test',rules:[],panels:[],components}
        localStorage.setItem('relay:interface:v1',JSON.stringify({current}))
        return true
      })()
      """, "saved test component")
    browser.reload()
    try await press(".live-component button", "Sessions 0")
    try await check("document.querySelector('.live-component button')?.innerText==='Sessions 1'",
                    "QuickJS interaction")
    browser.reload()
    try await press(".live-component button", "Sessions 1")
    browser.stopLoading()
  }
}
