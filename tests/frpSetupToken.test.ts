import { beforeEach, describe, expect, it, vi } from 'vitest'

// The one secret the guided tunnel setup collects.
//
// The setup's whole promise is "once, and then never again". Before this
// channel existed the frp form ended that flow with a sentence — "Token — add
// one to this profile's vault entry before starting" — which is a correct
// instruction and the wrong place to meet it.
//
// The store below is the real keychain record writer over a fake OS keychain
// rather than a stub of the writer, for the reason tests/vpnKeyStaging.test.ts
// gives: a test that mocked the writing function and asserted it was not
// called would pass just as happily if the code had found another way to
// write.

const secrets = new Map<string, string>()
let keychainWritable = true

vi.mock('../src/main/services/secrets', () => ({
  getSecret: (id: string) => secrets.get(id) ?? null,
  setSecret: (id: string, value: string) => {
    if (!keychainWritable) return false
    secrets.set(id, value)
    return true
  },
  deleteSecret: (id: string) => void secrets.delete(id)
}))

const { storeFrpToken } = await import('../src/main/services/vpn/frpSetup')

const TOKEN = 'sp-frp-token-a3f9'

beforeEach(() => {
  secrets.clear()
  keychainWritable = true
})

const storedRecords = (): { id: string; name: string; tags?: string[]; fields: { key: string; value: string }[] }[] =>
  [...secrets.entries()].map(([id, raw]) => ({ ...(JSON.parse(raw) as object), id }) as never)

describe('storing an frp server token', () => {
  it('writes it to the keychain and returns a ref, not the token', async () => {
    const result = await storeFrpToken({
      profileName: 'Tunnel server',
      workspaceId: 'ws-1',
      token: TOKEN
    })

    expect(result.ok).toBe(true)
    expect(result.tokenRef?.field).toBe('token')
    expect(result.tokenRef?.secretId).toBe(result.secretId)
    // Nothing secret comes back out. The renderer holds the token for as long
    // as the form is open and then forgets it; the profile carries the ref.
    expect(JSON.stringify(result)).not.toContain(TOKEN)

    expect(storedRecords()).toHaveLength(1)
    expect(storedRecords()[0].name).toBe('Tunnel server')
    expect(storedRecords()[0].tags).toEqual(['vpn', 'frp'])
    expect(storedRecords()[0].fields.find((f) => f.key === 'token')?.value).toBe(TOKEN)
  })

  it('releases the entry it replaces, and only after the new one is written', async () => {
    const first = await storeFrpToken({
      profileName: 'Tunnel server',
      workspaceId: 'ws-1',
      token: TOKEN
    })
    const second = await storeFrpToken({
      profileName: 'Tunnel server',
      workspaceId: 'ws-1',
      token: 'sp-frp-token-rotated',
      replaces: first.secretId
    })

    expect(second.ok).toBe(true)
    expect([...secrets.keys()]).toEqual([second.secretId])
    expect(storedRecords()[0].fields.find((f) => f.key === 'token')?.value).toBe('sp-frp-token-rotated')
  })

  it('does not release the old token when the rotation is refused', async () => {
    const first = await storeFrpToken({
      profileName: 'Tunnel server',
      workspaceId: 'ws-1',
      token: TOKEN
    })
    // A rotation that never gets as far as writing anything. The release is
    // the destructive half of this operation and it must be reached only by a
    // path that has already succeeded — a release hoisted above the checks
    // would leave the profile pointing at nothing, holding a token that is
    // written down nowhere else.
    const refused = await storeFrpToken({
      profileName: 'Tunnel server',
      workspaceId: 'ws-1',
      token: '',
      replaces: first.secretId
    })

    expect(refused.ok).toBe(false)
    expect([...secrets.keys()]).toEqual([first.secretId])
    expect(storedRecords()[0].fields.find((f) => f.key === 'token')?.value).toBe(TOKEN)
  })

  it('says the OS keychain refused the write rather than reporting a bare error', async () => {
    keychainWritable = false
    const result = await storeFrpToken({
      profileName: 'Tunnel server',
      workspaceId: 'ws-1',
      token: TOKEN
    })
    expect(result.ok).toBe(false)
    expect(result.errorCode).toBe('internal')
    expect(result.error).toContain('credential store refused')
  })

  it('refuses an empty token and writes nothing', async () => {
    const result = await storeFrpToken({
      profileName: 'Tunnel server',
      workspaceId: 'ws-1',
      token: '   '
    })
    expect(result.ok).toBe(false)
    expect(result.error).toBe('No token was supplied.')
    expect(secrets.size).toBe(0)
  })
})
