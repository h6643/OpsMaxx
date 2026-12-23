import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// What is workspace-scoped, pinned so the claim and the code cannot drift
// apart again.

const types = readFileSync('src/renderer/src/types.ts', 'utf8')

const hasWorkspaceId = (src: string, iface: string): boolean => {
  const start = src.indexOf(`interface ${iface}`)
  if (start === -1) throw new Error(`no interface ${iface}`)
  return src.slice(start, src.indexOf('}', start)).includes('workspaceId')
}

describe('what a workspace actually isolates', () => {
  it.each(['Server'])('%s is workspace-scoped', (iface) => {
    expect(hasWorkspaceId(types, iface)).toBe(true)
  })
})

describe('SECURITY.md states the boundary', () => {
  it('says filtering is not a cryptographic boundary', () => {
    const doc = readFileSync('SECURITY.md', 'utf8')
    expect(doc).toMatch(/filtered by workspace, not separated by it/i)
    expect(doc).toMatch(/not\*{0,2} a cryptographic boundary/i)
  })
})
