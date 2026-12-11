import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * Whether one record's credential can be read, asked per record.
 *
 * Every credential is machine-local in the OS keychain now, so there is no app
 * lock state that can make a record temporarily unreadable. The predicate is
 * kept as a per-record seam for callers that used to gate on a global vault
 * state; it must never reintroduce one.
 */

const secrets = new Map<string, string>()

vi.mock('../src/main/services/secrets', () => ({
  getSecret: (id: string) => secrets.get(id) ?? null
}))

const { credentialResolvable } = await import('../src/main/services/credentialResolver')

beforeEach(() => {
  secrets.clear()
  secrets.set('keychain-backed', JSON.stringify({ password: 'hunter2' }))
})

describe('whether a credential can be resolved', () => {
  it('is decided per record, with no global lock to consult', () => {
    expect(credentialResolvable('keychain-backed')).toBe(true)
    // No stored credential is resolved as "nothing to read", which the caller
    // discovers when it actually tries. It is not a lock refusal.
    expect(credentialResolvable('unknown')).toBe(true)
  })

  it('allows a stored record', () => {
    expect(credentialResolvable('keychain-backed')).toBe(true)
  })

  it('does not gate on whether any other record exists', () => {
    secrets.clear()
    expect(credentialResolvable('keychain-backed')).toBe(true)
  })
})
