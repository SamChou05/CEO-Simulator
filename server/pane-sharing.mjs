import { privateText } from './files/private.mjs'

// Apply the same exclusions before local request recovery, preview and the
// provider boundary. Keep prose about credentials usable without accepting
// assignments or conversational disclosures of their values.
const unsafe = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cs}\p{Bidi_Control}]|:\/\/|\bwww\./iu
const disclosure =
  /(?:\b|_)(?:pass[ _-]?(?:word|phrase)|(?:access[ _-]?|refresh[ _-]?|session[ _-]?|auth[ _-]?)?token|api[ _-]?key|(?:client[ _-]?)?secret|authorization|cookie)\b["'`]?\s*(?:[:=]|\bis\b)\s*\S/iu
export function blockedPaneText(text) {
  return unsafe.test(text) || disclosure.test(text) || privateText(text)
}

// After a move, the source pane can reveal a background tab. It must
// never become the target of a later focus or maximize. An intervening
// Add is no guarantee because every command can be unchecked separately.
export function keepsPaneTargets(commands, panes) {
  const moved = new Set()
  const replaced = new Set()
  let split = false
  let toggled = false
  for (const command of commands) {
    // Maximize toggles the original view. A later navigation can cancel it
    // or show a different tab, even when other steps are unchecked.
    if (toggled && command.type !== 'resize') return false
    if (command.type === 'maximize') {
      // Only one pane is visible in full view. Splitting it restores all
      // panes, so a subsequent "Restore all panes" would maximize it again.
      if ((split && panes.length === 1) || replaced.has(command.pane)) return false
      toggled = true
    }
    if (command.type === 'split') split = true
    if (command.type === 'add' || command.type === 'move') replaced.add(command.pane)
    if (command.type === 'move') moved.add(command.tab)
    if (command.type === 'focus' || command.type === 'maximize') {
      const target = panes.find((source) => source.pane === command.pane)
      if (!target || moved.has(target.tab)) return false
    }
  }
  return true
}
