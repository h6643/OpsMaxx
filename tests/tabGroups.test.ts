import { describe, it, expect } from 'vitest'
import {
  groupKeyOf,
  groupTabs,
  moveGroup,
  sessionBaseTitle
} from '../src/renderer/src/lib/tabGroups'
import type { Tab } from '../src/renderer/src/types'

const ssh = (id: string, serverId: string, title: string, containerRef?: string): Tab => ({
  id,
  kind: 'ssh',
  workspaceId: 'ws-a',
  serverId,
  title,
  view: 'terminal',
  ...(containerRef ? { containerRef } : {})
})

const local = (id: string, shellId: string, title: string): Tab => ({
  id,
  kind: 'local',
  workspaceId: 'ws-a',
  shellId,
  title,
  view: 'terminal'
})

const rdp = (id: string, serverId: string, title: string): Tab => ({
  id,
  kind: 'rdp',
  workspaceId: 'ws-a',
  serverId,
  title,
  view: 'desktop'
})

const ids = (tabs: readonly Tab[]): string[] => tabs.map((t) => t.id)

describe('what belongs together', () => {
  it('groups shells on one server, including container shells', () => {
    const tabs = [ssh('a', 'srv-1', 'api-01'), ssh('b', 'srv-1', 'api-01 (2)', 'redis')]
    expect(groupKeyOf(tabs[0])).toBe(groupKeyOf(tabs[1]))
    expect(groupTabs(tabs)).toHaveLength(1)
    expect(ids(groupTabs(tabs)[0].tabs)).toEqual(['a', 'b'])
  })

  it('puts a desktop and a shell on the same machine in one entry', () => {
    expect(groupKeyOf(rdp('r', 'srv-1', 'api-01'))).toBe(groupKeyOf(ssh('a', 'srv-1', 'api-01')))
  })

  it('keeps different servers apart', () => {
    const tabs = [ssh('a', 'srv-1', 'api-01'), ssh('b', 'srv-2', 'api-02')]
    expect(groupTabs(tabs).map((g) => g.key)).toEqual(['server:srv-1', 'server:srv-2'])
  })

  // A shell on THIS machine has no server record, and two shells of one kind
  // are the same entry: same program, same host, same place under the title bar.
  it('groups local sessions by shell', () => {
    const tabs = [local('a', 'win-pwsh', 'PowerShell'), local('b', 'win-pwsh', 'PowerShell (2)')]
    expect(groupTabs(tabs)).toHaveLength(1)
    expect(groupKeyOf(local('c', 'darwin-zsh', 'zsh'))).not.toBe(groupKeyOf(tabs[0]))
  })
})

describe('the label a group starts with', () => {
  it('drops the repeat numbering', () => {
    expect(sessionBaseTitle('api-01 (2)')).toBe('api-01')
    expect(sessionBaseTitle('api-01')).toBe('api-01')
  })

  // The store's own rule, applied to the same strings: any parenthesised run
  // of digits is the numbering it adds, so "build (2024)" reads as "build".
  it('drops exactly what the store would number', () => {
    expect(sessionBaseTitle('build (2024)')).toBe('build')
    expect(sessionBaseTitle('(2)')).toBe('(2)')
    expect(sessionBaseTitle('api-01')).toBe('api-01')
  })

  it('takes the first session seen as the base', () => {
    const tabs = [ssh('a', 'srv-1', 'renamed'), ssh('b', 'srv-1', 'api-01 (2)')]
    expect(groupTabs(tabs)[0].baseLabel).toBe('renamed')
  })
})

describe('order', () => {
  it('follows first appearance, not the alphabet', () => {
    const tabs = [ssh('a', 'srv-2', 'zeta'), ssh('b', 'srv-1', 'alpha')]
    expect(groupTabs(tabs).map((g) => g.key)).toEqual(['server:srv-2', 'server:srv-1'])
  })

  it('groups sessions that were opened apart', () => {
    const tabs = [
      ssh('a1', 'srv-1', 'api-01'),
      ssh('b1', 'srv-2', 'api-02'),
      ssh('a2', 'srv-1', 'api-01 (2)')
    ]
    const groups = groupTabs(tabs)
    expect(groups.map((g) => g.key)).toEqual(['server:srv-1', 'server:srv-2'])
    expect(ids(groups[0].tabs)).toEqual(['a1', 'a2'])
  })
})

describe('moving a group', () => {
  const tabs = [
    ssh('a1', 'srv-1', 'api-01'),
    ssh('a2', 'srv-1', 'api-01 (2)'),
    ssh('b1', 'srv-2', 'api-02'),
    ssh('c1', 'srv-3', 'api-03')
  ]

  it('moves every session of the group, keeping their order', () => {
    expect(ids(moveGroup(tabs, 'server:srv-1', 2))).toEqual(['b1', 'c1', 'a1', 'a2'])
  })

  it('moves it to the front', () => {
    expect(ids(moveGroup(tabs, 'server:srv-3', 0))).toEqual(['c1', 'a1', 'a2', 'b1'])
  })

  // Dropping in the gap after its own position is where it already is.
  it('clamps an index past the end to the end', () => {
    expect(ids(moveGroup(tabs, 'server:srv-1', 99))).toEqual(['b1', 'c1', 'a1', 'a2'])
  })

  it('leaves the list alone for a group that is not there', () => {
    expect(ids(moveGroup(tabs, 'server:nope', 0))).toEqual(['a1', 'a2', 'b1', 'c1'])
  })

  /**
   * Dragging a group is an ORDER the strip can show, so an interleaved group
   * comes out contiguous. Nothing on screen represented the old interleaving.
   */
  it('pulls an interleaved group together', () => {
    const split = [
      ssh('a1', 'srv-1', 'api-01'),
      ssh('b1', 'srv-2', 'api-02'),
      ssh('a2', 'srv-1', 'api-01 (2)'),
      ssh('c1', 'srv-3', 'api-03')
    ]
    expect(ids(moveGroup(split, 'server:srv-1', 0))).toEqual(['a1', 'a2', 'b1', 'c1'])
  })
})
