// Appended to the disposable app delegate alongside PanePage from macos-panes.swift.
private let recordField = "dialog.linked-record[open] textarea"
private let initialNote = "  Unfinished launch update.\nKeep the café note."
private let finalNote = initialNote + "\n\n  Friday · 14:00 ☕️  \n"

extension Relay {
  fileprivate func runScenario(_ today: PanePage, phase: String, route: String) async throws {
    if phase == "read" {
      try await readAfterRestart(today)
    } else {
      try await writeBeforeQuit(today, abrupt: phase == "abrupt")
    }
  }

  private func reopenProject(_ page: PanePage) async throws {
    try await page.wait("opening the saved sample from Today", """
      const picker = document.querySelector('.linked-picker');
      const match = Array.from(picker?.options || []).find(o => o.textContent.trim() === 'Lantern Desk release');
      if (!match) return false;
      picker.value = match.value;
      picker.dispatchEvent(new Event('change', {bubbles:true}));
      return true;
      """)
    try await page.wait("the saved client update", """
      return !!document.querySelector('button[aria-label="Open Lantern Desk client update"]')
      """)
  }

  private func writeBeforeQuit(_ today: PanePage, abrupt: Bool) async throws {
    try await today.click("Import a plan")
    try await today.click("Try a sample plan", in: "dialog.linked-import")
    try await today.wait("naming the sample", """
      const field = document.querySelector('.linked-import-name input');
      if (!field || !document.querySelector('.linked-import-preview')) return false;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'Lantern Desk release');
      field.dispatchEvent(new Event('input', {bubbles:true}));
      return true;
      """)
    try await today.click("Create workspace", in: "dialog.linked-import")
    try await today.wait("the sample in the first window", """
      return !!document.querySelector('button[aria-label="Open Lantern Desk client update"]')
      """)
    showSecondWindow()
    guard browsers.count == 2 else { throw PaneFailure("Missing second native window.") }
    let editor = PanePage(view: browsers[1])
    try await reopenProject(editor)
    try await editor.click("Open Lantern Desk client update")
    try await editor.wait("editable client update", """
      const field = document.querySelector(selector);
      return field && !field.disabled && !field.readOnly;
      """, ["selector": recordField])
    if abrupt {
      // Also exercise an atomic replacement of an existing draft.
      try await editor.edit(recordField, initialNote)
      try await today.wait("the first draft in the other window", """
        return document.querySelectorAll('.lk-edits button').length === 1;
        """)
    }
    try await checkOffline()
    // Queue localStorage work in this private store to expose WebKit's delayed
    // flush. Do not wait between the final input event and the native quit.
    let guarded = try await editor.view.callAsyncJavaScript("""
      const field = document.querySelector(selector);
      field.focus();
      const value = 'a'.repeat(12000);
      for (let i = 0; i < 250; ++i) localStorage.setItem('test-load-' + i, value + i);
      const committed = abrupt && new Promise((resolve, reject) => {
        const transaction = IDBDatabase.prototype.transaction;
        IDBDatabase.prototype.transaction = function(name, mode, options) {
          const tx = transaction.apply(this, arguments);
          if (this.name === 'relay-linked-edits' && mode === 'readwrite') {
            if (options?.durability !== 'strict') reject(Error('Missing strict record durability.'));
            tx.addEventListener('abort', () => reject(Error('Record commit failed.')), {once:true});
            tx.addEventListener('complete', resolve, {once:true});
          }
          return tx;
        };
      });
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, text);
      field.dispatchEvent(new Event('input', {bubbles:true}));
      const pending = !window.dispatchEvent(new Event('relay:can-quit', {cancelable:true}));
      if (field.value !== text || window.assistAttempts) throw Error('Final input was not isolated.');
      if (committed && pending) await committed;
      return pending;
      """, arguments: ["selector": recordField, "text": finalNote, "abrupt": abrupt], in: nil, contentWorld: .page)
    if guarded as? Bool == true {
      print("Final edit blocked immediate quit")
    } else {
      print("Final edit allowed immediate quit")
      if abrupt { throw PaneFailure("Unprotected pending record edit.") }
    }
    if abrupt {
      print("Exited immediately after strict record commit")
      fflush(stdout)
      _exit(0)
    }
  }

  private func readAfterRestart(_ today: PanePage) async throws {
    try await reopenProject(today)
    try await today.wait("one recoverable record draft", """
      const copies = document.querySelectorAll('.lk-edits button');
      if (copies.length !== 1 || !copies[0].textContent.includes('Lantern Desk client update')) return false;
      copies[0].click();
      return true;
      """)
    try await today.wait("the exact final record draft", """
      const field = document.querySelector(selector);
      return field?.value === text && !field.disabled && !field.readOnly &&
        document.querySelector('dialog.linked-record [role=status]')?.textContent === 'Draft on this device';
      """, ["selector": recordField, "text": finalNote])
    try await checkOffline()
  }
}
