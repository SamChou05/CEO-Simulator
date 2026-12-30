import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import type { Command } from '../preferences'
import { validView, viewStyle } from './component-view-spec.mjs'
import './component-view.css'

type Control = { id: string; disabled?: boolean }
type FieldNode = Control & { label: string } & (
    | { type: 'input'; value: string }
    | { type: 'checkbox'; value: boolean }
    | { type: 'select'; value: string; options: string[] }
  )
type ChartNode = { type: 'chart'; label: string; values: number[]; variant?: 'line' | 'bar' }
export type ViewNode = { css?: string } & (
  | { type: 'row' | 'column'; children: ViewNode[] }
  | { type: 'text' | 'heading'; text: string }
  | (Control & { type: 'button'; text: string })
  | FieldNode
  | { type: 'progress'; label: string; value: number }
  | ChartNode
  | { type: 'link'; text: string; command: Command }
)
type Actions = {
  onEvent: (event: { id: string; value: string | boolean }, trigger?: HTMLButtonElement) => void
  onNavigate?: (command: Command) => void
  pending?: boolean
}

function Field({ node, onEvent, pending }: Pick<Actions, 'onEvent' | 'pending'> & { node: FieldNode }) {
  // A worker result for an earlier keystroke must never overwrite the next one.
  const [draft, setDraft] = useState(node.value)
  const composing = useRef(false)
  useLayoutEffect(() => {
    if (!pending && !composing.current) setDraft(node.value)
  }, [pending, node.value])
  function edit(value: string | boolean) {
    setDraft(value)
    if (!composing.current) onEvent({ id: node.id, value })
  }
  // abovePrompt lives inside the new assignment form. Even pressing Enter
  // on a checkbox or select can submit that form unless we disassociate it.
  if (node.type === 'checkbox')
    return (
      <label className="cv-toggle">
        <input
          form=""
          type="checkbox"
          checked={draft === true}
          disabled={node.disabled}
          onChange={(e) => edit(e.currentTarget.checked)}
        />
        <span>{node.label}</span>
      </label>
    )
  return (
    <label className="cv-field">
      <span>{node.label}</span>
      {node.type === 'select' ? (
        <select
          form=""
          disabled={node.disabled}
          value={String(draft)}
          onChange={(e) => edit(e.currentTarget.value)}
        >
          {node.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : (
        <input
          form=""
          type="text"
          autoComplete="off"
          maxLength={4096}
          disabled={node.disabled}
          value={String(draft)}
          onChange={(e) => edit(e.currentTarget.value)}
          onCompositionStart={() => {
            composing.current = true
          }}
          onCompositionEnd={(e) => {
            composing.current = false
            edit(e.currentTarget.value)
          }}
        />
      )}
    </label>
  )
}

function Chart({ node }: { node: ChartNode }) {
  const { label, values, variant } = node
  const bars = variant === 'bar'
  // Scale before subtracting so a valid range spanning ±MAX_VALUE stays finite.
  const scale = Math.max(...values.map(Math.abs)) || 1
  const points = values.map((v) => v / scale)
  const low = Math.min(...points, bars ? 0 : Infinity)
  const high = Math.max(...points, bars ? 0 : -Infinity)
  const y = (v: number) => (high === low ? 30 : 56 - (52 * (v - low)) / (high - low))
  const width = 300 / points.length
  const line =
    points.length === 1
      ? '0,30 300,30'
      : points.map((v, i) => [(300 * i) / (points.length - 1), y(v)].join(',')).join(' ')
  return (
    <div className="cv-chart">
      <span>{label}</span>
      <svg role="img" aria-label={label} viewBox="0 0 300 60" preserveAspectRatio="none">
        <desc>{values.join(', ')}</desc>
        {bars ? (
          points.map((v, i) => (
            <rect
              key={i}
              x={(i + 0.1) * width}
              y={Math.min(y(v), y(0))}
              width={width * 0.8}
              height={Math.abs(y(v) - y(0))}
              fill="currentColor"
            >
              <title>{values[i]}</title>
            </rect>
          ))
        ) : (
          <polyline
            points={line}
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
          />
        )}
      </svg>
    </div>
  )
}

function Node({ node, actions }: { node: ViewNode; actions: Actions }) {
  // Tag names, attributes, handlers and SVG geometry all belong to Relay.
  // Never spread the returned object onto a DOM element.
  const style = viewStyle(node.css)
  switch (node.type) {
    case 'column':
    case 'row':
      return (
        <div className={'cv-' + node.type} style={style}>
          {node.children.map((child, i) => (
            <Node
              key={'id' in child ? child.type + ':' + child.id : child.type + ':' + i}
              node={child}
              actions={actions}
            />
          ))}
        </div>
      )
    case 'heading':
      return (
        <h3 style={style} dir="auto">
          {node.text}
        </h3>
      )
    case 'text':
      return (
        <span className="cv-text" style={style} dir="auto">
          {node.text}
        </span>
      )
    case 'button':
      return (
        <button
          type="button"
          style={style}
          disabled={node.disabled}
          onClick={(e) =>
            actions.onEvent({ id: node.id, value: true }, e.isTrusted ? e.currentTarget : undefined)
          }
        >
          {node.text}
        </button>
      )
    case 'link':
      return (
        <button
          className="cv-link"
          type="button"
          style={style}
          title={node.command}
          onClick={() => actions.onNavigate?.(node.command)}
        >
          {node.text}
          <ArrowUpRight size={14} aria-hidden="true" />
        </button>
      )
    case 'input':
    case 'checkbox':
    case 'select':
      return (
        <div className="cv-control" style={style}>
          <Field
            node={node}
            key={node.type + ':' + node.id}
            onEvent={actions.onEvent}
            pending={actions.pending}
          />
        </div>
      )
    case 'progress':
      return (
        <div className="cv-progress" style={style}>
          <span>{node.label}</span>
          <span>{Math.round(node.value)}%</span>
          <progress aria-label={node.label} value={node.value} max={100} />
        </div>
      )
    case 'chart':
      return (
        <div className="cv-plot" style={style}>
          <Chart node={node} />
        </div>
      )
  }
}

export function ComponentView({ view, ...actions }: Actions & { view: unknown }) {
  if (!validView(view, !!actions.onNavigate)) return <p role="alert">Unable to display this component.</p>
  return (
    <div className="component-view">
      <Node node={view} actions={actions} />
    </div>
  )
}
