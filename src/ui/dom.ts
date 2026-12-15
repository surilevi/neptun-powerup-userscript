import { ensureStyles } from './styles'

export type Child = Node | string | null | undefined | false

export interface ElementProps {
  class?: string
  text?: string
  title?: string
  id?: string
  attrs?: Record<string, string>
}

/** Create an element; falsy children are skipped so optional parts read inline. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: ElementProps = {},
  children: Child[] = [],
): HTMLElementTagNameMap[K] {
  ensureStyles()
  const node = document.createElement(tag)
  if (props.class) node.className = props.class
  if (props.id) node.id = props.id
  if (props.title) node.title = props.title
  if (props.text !== undefined) node.textContent = props.text
  for (const [name, value] of Object.entries(props.attrs ?? {})) node.setAttribute(name, value)
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue
    node.append(child)
  }
  return node
}

export function clearChildren(node: Element): void {
  while (node.firstChild) node.removeChild(node.firstChild)
}

export type ButtonVariant = 'filled' | 'tinted' | 'gray' | 'danger' | 'plain' | 'warning'

export interface ButtonOptions {
  variant?: ButtonVariant
  small?: boolean
  block?: boolean
  title?: string
  id?: string
  class?: string
  onClick?: (event: MouseEvent) => void
}

export function button(label: string, options: ButtonOptions = {}): HTMLButtonElement {
  const classes = ['npu-btn', `is-${options.variant ?? 'gray'}`]
  if (options.small) classes.push('is-small')
  if (options.block) classes.push('is-block')
  if (options.class) classes.push(options.class)
  const node = el('button', {
    class: classes.join(' '),
    text: label,
    title: options.title,
    id: options.id,
  })
  node.type = 'button'
  if (options.onClick) node.addEventListener('click', options.onClick)
  return node
}

/** An iOS switch. The input is returned too, for callers that sync it later. */
export function toggleSwitch(
  checked: boolean,
  onChange: (checked: boolean) => void,
  label: string,
): { root: HTMLLabelElement; input: HTMLInputElement } {
  const input = el('input', { attrs: { 'aria-label': label } })
  input.type = 'checkbox'
  input.checked = checked
  input.addEventListener('change', () => onChange(input.checked))
  const root = el('label', { class: 'npu-switch' }, [
    input,
    el('span', { class: 'npu-switch-track' }),
  ])
  return { root, input }
}

/** A list row: title on the left, an optional accessory (value, switch, button) on the right. */
export function row(
  title: Child,
  accessory?: Child,
  options: { title?: string } = {},
): HTMLElement {
  return el('div', { class: 'npu-row', title: options.title }, [
    typeof title === 'string' ? el('span', { class: 'npu-row-title', text: title }) : title,
    accessory,
  ])
}

export function card(
  children: Child[],
  options: { padded?: boolean; class?: string } = {},
): HTMLElement {
  const classes = ['npu-card']
  if (options.padded) classes.push('is-padded')
  if (options.class) classes.push(options.class)
  return el('div', { class: classes.join(' ') }, children)
}

export function sectionLabel(text: string): HTMLElement {
  return el('div', { class: 'npu-section-label', text })
}

export function footnote(text: string): HTMLElement {
  return el('div', { class: 'npu-footnote', text })
}

export type DotState = 'ok' | 'warn' | 'error' | 'idle'

export function setDot(dot: Element, state: DotState): void {
  dot.classList.toggle('is-warn', state === 'warn')
  dot.classList.toggle('is-error', state === 'error')
  dot.classList.toggle('is-idle', state === 'idle')
}

/** Collapsible group, native `<details>` so it needs no state of its own. */
export function disclosure(
  summary: Child | Child[],
  body: Child[],
  open = false,
): HTMLDetailsElement {
  const summaryChildren = Array.isArray(summary) ? summary : [summary]
  const node = el('details', { class: 'npu-disclosure' }, [
    el('summary', {}, summaryChildren),
    el('div', { class: 'npu-disclosure-body' }, body),
  ])
  node.open = open
  return node
}
