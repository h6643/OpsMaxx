// The one capability for which `allow` is not a state the policy can be in
// while the group's Confirm risky actions switch is on.
//
// A build does not start silently at an agent's request while Confirm risky
// actions is on. This is the FIRST line of defence: an `allow` never reaches
// gate()'s `ask` branch, so a per-call exclusion there would be dead code
// without it. Turning the switch off is the operator saying in so many words
// that builds may start unasked.
import { describe, it, expect } from 'vitest'
import { evaluateCiTrigger } from '../src/main/services/policyEngine'
import type { AccessGroup, PermissionValue } from '../src/shared/mcp'

// No confirmRisky: a group saved before the switch existed, for which absent is ON.
const group = (ciTrigger: PermissionValue, confirmRisky?: boolean): AccessGroup =>
  ({ id: 'g', name: 'Full Access', capabilities: { ciTrigger }, confirmRisky } as unknown as AccessGroup)

describe('ciTrigger allow becomes ask while Confirm risky actions is on', () => {
  it('upgrades an allow to ask with the switch on or absent, and names the switch', () => {
    for (const d of [evaluateCiTrigger(group('allow', true)), evaluateCiTrigger(group('allow'))]) {
      expect(d.decision).toBe('ask')
      expect(d.reason).toMatch(/requires approval \(Confirm risky actions is on for Full Access\)/)
    }
  })

  it('gives the literal allow with the switch off', () => {
    expect(evaluateCiTrigger(group('allow', false)).decision).toBe('allow')
  })

  it('leaves ask alone and keeps deny a deny, whatever the switch says', () => {
    for (const risky of [true, false, undefined]) {
      expect(evaluateCiTrigger(group('ask', risky)).decision).toBe('ask')
      expect(evaluateCiTrigger(group('deny', risky)).decision).toBe('deny')
    }
    expect(evaluateCiTrigger(null).decision).toBe('deny')
  })
})
