import { useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Check, File, Files, RotateCcw, X } from 'lucide-react'
import { chord } from '../preferences'
import type { Preview } from './excerpts'
import type { Edit } from './edit'
import './file-tabs.css'

export type Reading = {
  source: Preview
  edit?: Edit
  rendered: boolean
  term: string
  index: number
  anchor: number
  cursor: number
  top: number
  left: number
}

type Tab = { path: string; reading: RefObject<Reading | null> }
type Group = { scope: string; tabs: Tab[]; recent: string[]; closed: Tab[] }
const limit = 8
const closedLimit = 3

// Keep the strip in opening order and evict the least recently viewed file.
// Nothing here survives closing Files. Old previews only serve as comparison
// material after an explicit switch has fetched the file again.
function visit(group: Group | undefined, scope: string, tab: Tab): Group {
  if (group?.scope !== scope) return { scope, tabs: [tab], recent: [tab.path], closed: [] }
  const recent = [tab.path, ...group.recent.filter((p) => p !== tab.path)].slice(0, limit)
  const tabs = group.tabs.filter((item) => recent.includes(item.path))
  const index = tabs.findIndex((item) => item.path === tab.path)
  if (index < 0) tabs.push(tab)
  else tabs[index] = tab
  // Only a successful preview consumes a closed tab. A missed read or
  // navigation away while loading leaves the old position available.
  return { scope, tabs, recent, closed: group.closed.filter((t) => t.path !== tab.path) }
}

function label(path: string, tabs: Tab[]) {
  const parts = path.split('/')
  for (let n = 1; n < parts.length; n++) {
    const suffix = parts.slice(-n).join('/')
    if (!tabs.some((t) => t.path !== path && (t.path === suffix || t.path.endsWith('/' + suffix))))
      return suffix
  }
  return path
}

export function useFileTabs(scope: string | undefined | null, preview: Preview | undefined) {
  const [group, set] = useState<Group>()
  const tab = useMemo(
    () => (preview && scope ? ({ path: preview.path, reading: { current: null } } as Tab) : undefined),
    [preview, scope],
  )
  useLayoutEffect(() => {
    // A pending listing can retain the group during refresh. A known
    // checkout mismatch or ambiguous owner permanently retires it.
    if (scope === null) set(undefined)
    else if (tab && scope) set((previous) => visit(previous, scope, tab))
    else if (scope) set((previous) => (previous?.scope === scope ? previous : undefined))
  }, [scope, tab])
  function remove(path: string) {
    set((previous) => {
      if (!previous || previous.scope !== scope) return previous
      const tab = previous.tabs.find((item) => item.path === path)
      if (!tab) return previous
      return {
        ...previous,
        tabs: previous.tabs.filter((t) => t !== tab),
        recent: previous.recent.filter((item) => item !== path),
        closed: [tab, ...previous.closed].slice(0, closedLimit),
      }
    })
  }
  const visible = group?.scope === scope ? group : undefined
  // Opening a path from the navigator or search should resume its edit
  // without replacing the requested location with the tab's old selection.
  const edit = visible?.tabs.find((item) => item.path === preview?.path)?.reading.current?.edit
  return { tabs: visible?.tabs ?? [], closed: visible?.closed ?? [], remove, reading: tab?.reading, edit }
}

type Props = {
  tabs: Tab[]
  current?: string
  open: (path: string, prior?: Reading) => void
  close: (path: string) => void
  fallback: () => void
}

function lineLabel(reading: Reading | null) {
  if (!reading?.anchor || !reading.cursor) return ''
  const { anchor, cursor } = reading
  return anchor === cursor
    ? 'Line ' + anchor
    : 'Lines ' + Math.min(anchor, cursor) + '–' + Math.max(anchor, cursor)
}

type MenuProps = Omit<Props, 'fallback'> & { closed: Tab[]; foreground?: boolean }

export function FileTabMenu({ tabs, closed, current, open, close, foreground }: MenuProps) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [menu, show] = useState<{ tabs: Tab[]; focus: number }>()
  function dismiss() {
    show(undefined)
    trigger.current?.focus({ preventScroll: true })
  }
  function buttons() {
    return Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])
  }
  useLayoutEffect(() => {
    if (!menu) return
    // A pending read may finish with a different list. A key press
    // must not follow a removed row into its replacement.
    if (foreground === false || menu.tabs !== tabs) {
      if (foreground === false) show(undefined)
      else dismiss()
      return
    }
    buttons().at(menu.focus)?.focus()
    function outside(event: Event) {
      if (!root.current?.contains(event.target as Node)) show(undefined)
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
    }
  }, [menu, foreground, tabs])
  function row({ path, reading }: Tab, reopen: boolean) {
    const active = !reopen && path === current
    const Icon = reopen ? RotateCcw : active ? Check : File
    const range = lineLabel(reading.current)
    const slash = path.lastIndexOf('/')
    const name = (reopen ? 'Reopen ' : 'Switch to ') + path + (range ? ' · ' + range : '')
    return (
      <button
        type="button"
        key={path}
        role="menuitem"
        tabIndex={-1}
        aria-label={name}
        aria-current={active || undefined}
        title={name}
        onClick={() => {
          dismiss()
          open(path, reading.current ?? undefined)
        }}
      >
        <Icon size={15} aria-hidden />
        <span>
          <bdi>{path.slice(slash + 1)}</bdi>
          {slash > 0 && (
            <small>
              <bdi>{path.slice(0, slash)}</bdi>
            </small>
          )}
        </span>
        {range && <small>{range}</small>}
      </button>
    )
  }
  const active = tabs.find((tab) => tab.path === current)
  const Icon = tabs.length ? Files : RotateCcw
  return (
    <div
      className="file-tab-picker"
      ref={root}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.repeat) event.preventDefault()
      }}
    >
      <button
        className="icon-btn"
        type="button"
        ref={trigger}
        aria-label="File tabs"
        title={closed.length ? 'File tabs · Reopen closed files' : 'File tabs'}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        aria-controls={menu ? id : undefined}
        onClick={() => show(menu ? undefined : { tabs, focus: 0 })}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            show({ tabs, focus: event.key === 'ArrowUp' ? -1 : 0 })
          }
        }}
      >
        <Icon size={16} aria-hidden />
        <span>{tabs.length ? 'Tabs ' + tabs.length : 'Reopen'}</span>
      </button>
      {menu && (
        <div
          className="file-tab-menu"
          role="menu"
          id={id}
          aria-label="File tabs"
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            // Return to the trigger before Quick search covers this menu.
            // Files shortcuts still need their original event target inside
            // the dock until the key reaches the window.
            if (chord(event.nativeEvent)) {
              trigger.current?.focus({ preventScroll: true })
              requestAnimationFrame(() => show((current) => (current === menu ? undefined : current)))
              return
            }
            if (event.key === 'Escape' || event.key === 'Tab') {
              if (event.key === 'Escape') event.preventDefault()
              dismiss()
            } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
              event.preventDefault()
              const rows = buttons()
              const index = rows.findIndex((row) => row === document.activeElement)
              const next = index + (event.key === 'ArrowUp' ? -1 : 1)
              rows.at(event.key === 'Home' ? 0 : event.key === 'End' ? -1 : next % rows.length)?.focus()
            }
          }}
        >
          {closed.length > 0 && (
            <>
              <div>Recently closed</div>
              {closed.map((tab) => row(tab, true))}
            </>
          )}
          {tabs.length > 0 && (
            <>
              <div>Open files</div>
              {tabs.map((tab) => row(tab, false))}
            </>
          )}
          {active && (
            <button
              className="file-tab-close"
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                dismiss()
                close(active.path)
              }}
            >
              <X size={15} aria-hidden /> Close current tab
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function reveal(strip: HTMLElement, item: Element | null) {
  if (!item) return
  const bounds = strip.getBoundingClientRect()
  const tab = item.getBoundingClientRect()
  if (tab.left < bounds.left) strip.scrollLeft -= Math.ceil(bounds.left - tab.left)
  else if (tab.right > bounds.right) strip.scrollLeft += Math.ceil(tab.right - bounds.right)
}

export function FileTabs({ tabs, current, open, close, fallback }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const next = useRef<string>(undefined)
  useLayoutEffect(() => {
    const strip = root.current
    const buttons = Array.from(strip?.querySelectorAll<HTMLButtonElement>('[data-file-tab]') ?? [])
    if (next.current !== undefined) {
      const focus = buttons.find((b) => b.dataset.fileTab === next.current)
      next.current = undefined
      if (focus) focus.focus({ preventScroll: true })
      else fallback()
    }
    if (!strip) return
    // Docking or narrowing the pane can hide the active tab. Only scroll
    // this strip, preserving the user's focus and the surrounding panes.
    const fit = () =>
      reveal(
        strip,
        strip.querySelector(':scope > :focus-within') ?? strip.querySelector('[data-current="true"]'),
      )
    fit()
    const resize = new ResizeObserver(fit)
    resize.observe(strip)
    return () => resize.disconnect()
  }, [current, tabs])
  if (!tabs.length || (tabs.length === 1 && tabs[0].path === current)) return null
  function dismiss(index: number) {
    next.current = (tabs[index + 1] ?? tabs[index - 1])?.path ?? ''
    close(tabs[index].path)
  }
  return (
    <div
      ref={root}
      className="file-tabs"
      role="group"
      aria-label="Open files"
      onFocus={(event) => reveal(event.currentTarget, event.target.closest('[data-current]'))}
    >
      {tabs.map(({ path, reading }, index) => (
        <div key={path} data-current={current === path}>
          <button
            type="button"
            data-file-tab={path}
            aria-pressed={current === path}
            title={path}
            aria-label={'Switch to ' + path}
            onClick={() => {
              // Activating the only remaining tab removes the focused strip.
              if (tabs.length === 1) next.current = path
              open(path, reading.current ?? undefined)
            }}
            onKeyDown={(event) => {
              if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
              if (event.key === 'Delete') {
                event.preventDefault()
                if (!event.repeat) dismiss(index)
                return
              }
              const position =
                event.key === 'ArrowLeft'
                  ? index - 1
                  : event.key === 'ArrowRight'
                    ? index + 1
                    : event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? tabs.length - 1
                        : undefined
              if (position === undefined) return
              event.preventDefault()
              root.current
                ?.querySelectorAll<HTMLButtonElement>('[data-file-tab]')
                [(position + tabs.length) % tabs.length].focus()
            }}
          >
            <bdi>{label(path, tabs)}</bdi>
          </button>
          <button
            type="button"
            title="Close tab"
            aria-label={'Close tab ' + path}
            onClick={() => dismiss(index)}
          >
            <X size={13} aria-hidden />
          </button>
        </div>
      ))}
    </div>
  )
}
