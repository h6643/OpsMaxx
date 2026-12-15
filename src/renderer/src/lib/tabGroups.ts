import type { Tab } from '../types'

/**
 * Sessions as the strip shows them: one entry per server, with that server's
 * terminals listed beneath.
 *
 * The store keeps one record per SESSION -- a second shell on the same host is
 * a second tab, and every action, shortcut and piece of persistence is written
 * against that. This module derives the coarser view the title bar paints,
 * rather than changing the record: grouping is a property of how sessions are
 * PRESENTED, and a store-level "server tab" would have to re-answer every
 * question the session model already answers (what closes, what persists, what
 * Ctrl+Tab walks).
 *
 * Pure, so the rules here are testable without a renderer or a store.
 */

export interface TabGroup {
  /** Stable across renames: what the sessions have in common, not their text. */
  key: string
  /**
   * A name for the group, taken from its first session with the numbering
   * removed. A fallback only: callers that can resolve the server or shell
   * itself should prefer that, because a renamed session must not rename the
   * host it connects to.
   */
  baseLabel: string
  /** The group's sessions, in the workspace's order. Never empty. */
  tabs: Tab[]
}

/** The " (2)" a repeated session title carries. */
const REPEAT_SUFFIX = / \(\d+\)$/

/** A session's title with its repeat numbering removed. */
export function sessionBaseTitle(title: string): string {
  return title.replace(REPEAT_SUFFIX, '')
}

/**
 * What two sessions must share to be the same entry in the strip.
 *
 * A container shell is still a terminal on its server -- it connects over the
 * same host and belongs beside the host shells, not in a group of its own.
 * RDP shares the server too: a machine reached both ways is one entry with a
 * terminal and a desktop under it.
 */
export function groupKeyOf(tab: Tab): string {
  if (tab.kind === 'local') return `local:${tab.shellId}`
  return `server:${tab.serverId}`
}

/**
 * Group sessions in first-seen order.
 *
 * First-seen rather than sorted, because the strip's order is something the
 * user dragged into place and this view must not have its own opinion about
 * it. Sessions of one group are normally contiguous; when they are not (a
 * second shell opened after another server was), they still group, and the
 * strip lists them as one entry.
 */
export function groupTabs(tabs: readonly Tab[]): TabGroup[] {
  const byKey = new Map<string, TabGroup>()
  for (const tab of tabs) {
    const key = groupKeyOf(tab)
    const group = byKey.get(key)
    if (group) group.tabs.push(tab)
    else byKey.set(key, { key, baseLabel: sessionBaseTitle(tab.title), tabs: [tab] })
  }
  return [...byKey.values()]
}

/**
 * Move a whole group to a position among the groups.
 *
 * `toIndex` is a gap index among the OTHER groups, which is what a drop on a
 * strip means: 0 is before the first remaining one, and one past the last is
 * the end. The sessions inside keep their relative order, because the group
 * moved, not its contents.
 *
 * Rebuilding the array also makes every group contiguous. That is a real
 * change to the stored order and it is deliberate: the visible strip has one
 * slot per group, so an interleaved session had no position there to preserve.
 */
export function moveGroup(tabs: readonly Tab[], key: string, toIndex: number): Tab[] {
  const order: string[] = []
  const byKey = new Map<string, Tab[]>()
  for (const tab of tabs) {
    const k = groupKeyOf(tab)
    if (!byKey.has(k)) {
      order.push(k)
      byKey.set(k, [])
    }
    byKey.get(k)!.push(tab)
  }
  const from = order.indexOf(key)
  if (from === -1) return [...tabs]
  order.splice(from, 1)
  order.splice(Math.max(0, Math.min(toIndex, order.length)), 0, key)
  return order.flatMap((k) => byKey.get(k)!)
}
