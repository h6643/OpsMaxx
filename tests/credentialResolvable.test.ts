import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * Whether one record's credential can be read, asked per record.
 *
 * The predicate this replaces was per-APP — `vaultStatus().unlocked` — and
 * three background services gated on it. So a server whose password lives in
 * the OS keychain stopped being sampled because some OTHER server happened to
 * reference a vault entry. The vault is where a credential is supposed to
 * live, which made the old gate punish the recommended choice hardest.
 *
 * There is nothing left to answer now, for the reason credentialResolver
 * states in its own doc: with the vault gone the credential store is the
 * keychain and inline fields, and nothing about them is gated on a person
 * being at the keyboard. So the answer is unconditional, and this pins that a
 * record whose stored credential is only a pointer is treated exactly like the
 * rest — rather than blocked, as it used to be.
 */

const secrets = new Map<string, string>()

vi.mock('../src/main/services/secrets', () => ({
  getSecret: (id: string) => secrets.get(id) ?? null
}))

const { credentialResolvable } = await import('../src/main/services/credentialResolver')

beforeEach(() => {
  secrets.clear()
  secrets.set('vault-backed', JSON.stringify({ vaultEntryId: 'v1' }))
  secrets.set('keychain-backed', JSON.stringify({ password: 'hunter2' }))
})

describe('whether a credential can be resolved', () => {
  it('blocks nothing, so a record holding only a pointer is no obstacle', () => {
    expect(credentialResolvable('vault-backed')).toBe(true)
    expect(credentialResolvable('keychain-backed')).toBe(true)
    // No stored credential at all is not a vault problem either: whatever
    // fails later, it will not be this.
    expect(credentialResolvable('unknown')).toBe(true)
  })

  it('allows everything, whether the record holds a password or not', () => {
    expect(credentialResolvable('vault-backed')).toBe(true)
    expect(credentialResolvable('keychain-backed')).toBe(true)
  })

  it('allows a record with nothing stored, as nothing is gated on that either', () => {
    expect(credentialResolvable('unknown')).toBe(true)
  })

  it('answers the same for every record, because nothing is per-record any more', () => {
    // The signature still takes the id for the reason the function does.
    expect(credentialResolvable('vault-backed')).toBe(credentialResolvable('keychain-backed'))
    expect(credentialResolvable('vault-backed')).toBe(credentialResolvable('unknown'))
  })
})
