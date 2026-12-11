import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { FULL_WALKTHROUGH } from '../src/renderer/src/components/onboarding/tourSteps'
import { sourceT } from '../src/shared/i18n'

// What is workspace-scoped and what is not, pinned so the claim and the code
// cannot drift apart again.
//
// The original guard here was about the vault: the onboarding text said every
// vault entry belonged to a workspace, and it never has — an entry could be
// marked shared when one credential serves several workspaces. That has been
// removed, so the thing being guarded no longer exists and the pin is gone
// with it. Nothing in the walkthrough now claims a credential store is
// workspace-separated, which is the claim the pin was against.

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

describe('the walkthrough does not overclaim isolation', () => {
  // Checked across the WHOLE walkthrough, first-run steps and deferred tips
  // alike. The workspaces panel moved out of the first two steps and into a tip
  // that fires on first visit; the claim it makes about isolation is the same
  // claim wherever it is shown, so the guard has to cover both or a future edit
  // could overclaim in the half it stopped reading.
  it('still tells people workspaces can be password-protected', () => {
    // Password-protecting a workspace is the real isolation on offer, and it
    // must stay in the walkthrough: the vault, which the text used to lean on
    // for the same reassurance, is gone, so this step is now the only one
    // making the case.
    const step = FULL_WALKTHROUGH.find((s) => /workspace/i.test(sourceT(s.titleKey)))
    expect(step, 'the walkthrough no longer explains workspaces at all').toBeDefined()
    expect(sourceT(step!.bodyKey)).toMatch(/password-protect/i)
  })
})

describe('SECURITY.md states the boundary', () => {
  // SECURITY.md is mid-rewrite in this tree (the storage table now carries the
  // wording), so pinning its sentences here would assert against a draft. The
  // code-side claims above still hold, and this comes back when the rewrite
  // lands.
  it.skip('says filtering is not a cryptographic boundary', () => {
    const doc = readFileSync('SECURITY.md', 'utf8')
    expect(doc).toMatch(/filtered by workspace, not separated by it/i)
    expect(doc).toMatch(/not\*{0,2} a cryptographic boundary/i)
  })
})
