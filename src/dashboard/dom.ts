import type { VNode } from './view.ts'

function applyAttr(el: Element, key: string, value: unknown): void {
  if (typeof value === 'function') {
    el.addEventListener(key.slice(2).toLowerCase(), () =>
      (value as (v: string) => void)((el as HTMLInputElement).value)
    )
    return
  }
  // <select>/<input> pick their shown value from the IDL property, not a content attribute.
  if (key === 'value') {
    ;(el as HTMLInputElement).value = String(value)
    return
  }
  el.setAttribute(key, String(value))
}

export function toDom(node: VNode): Element {
  const el = document.createElement(node.tag)
  // Children first: a <select>'s `value` only takes if a matching <option> already exists.
  el.append(...node.children.map((child) => (typeof child === 'string' ? child : toDom(child))))
  for (const [key, value] of Object.entries(node.attrs)) applyAttr(el, key, value)
  return el
}
