import AppKit
import WebKit

// Production bundle, offscreen renderer and disposable website data. The test
// process never activates a window or reads the user's browser state.
@main @MainActor
struct WorkflowSmoke {
  static func main() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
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
