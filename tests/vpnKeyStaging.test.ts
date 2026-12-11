import { beforeEach, describe, expect, it, vi } from 'vitest'

// Generating a WireGuard key must not store one.
//
// The profile form offers "Generate keypair" inside a dialog with a Cancel
// button, and it used to write the key to the vault the moment that button was
// pressed. Press Generate, change your mind, press Cancel, and an entry stayed
// behind that no profile referenced — the user had asked for a key and then
// said no, and got one anyway. Cosmetic rather than a leak, since repeated
// generates replaced rather than accumulated, but wrong.
//
// The fix splits one operation into two: `mintKeypair` makes a pair and touches
// nothing, `storeKeypair` writes. These tests are about that boundary, so the
// assertion that matters most is a negative one — after minting, the keychain is
// exactly as it was.
//
// The keychain here is the real record store over a fake keychain, not a stub
// of the writer itself. A test that mocked the writing function and then
// asserted the mock was not called would pass just as happily if the code had
// found some other way to write.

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

// Real-shaped material: 44-char base64, so nothing downstream rejects it for
// the wrong reason.
const PRIV_A = 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk='
const PUB_A = 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg='
const PRIV_B = 'aFpCyhws9cxwWoV4xELtfJvjJN+zQVRPISllRWgeopU='
const PUB_B = 'pkPvgzKnI5aurLXke0Gm5mrEX12B/I025l5wMfdPolI='

const keygen = vi.fn(async (params?: { publicKeyFor?: string }) => {
  // Mirrors the sidecar: with a private key it derives, without one it mints.
  if (params?.publicKeyFor) {
    return { publicKey: params.publicKeyFor === PRIV_B ? PUB_B : PUB_A }
  }
  return { privateKey: PRIV_A, publicKey: PUB_A }
})

vi.mock('../src/main/services/vpn/drivers/wireguard', () => ({
  wireguardDriver: { keygen: (p?: { publicKeyFor?: string }) => keygen(p) }
}))

const { mintKeypair, storeKeypair } = await import('../src/main/services/vpn/keys')

const storedRecords = (): { id: string; name: string; tags?: string[]; fields: { key: string; value: string }[] }[] =>
  [...secrets.entries()].map(([id, raw]) => ({ ...(JSON.parse(raw) as object), id }) as never)

beforeEach(() => {
  secrets.clear()
  keychainWritable = true
  keygen.mockClear()
})

describe('generating a key', () => {
  it('hands back a usable pair', async () => {
    const res = await mintKeypair()
    expect(res.ok).toBe(true)
    expect(res.privateKey).toBe(PRIV_A)
    expect(res.publicKey).toBe(PUB_A)
  })

  it('writes nothing to the keychain', async () => {
    // The bug, stated as a test. Before the split this call left an entry.
    await mintKeypair()
    expect(secrets.size).toBe(0)
  })

  it('still writes nothing after the user generates several times', async () => {
    // Someone deciding they do not like the look of a key and pressing the
    // button again is ordinary behaviour, not misuse.
    await mintKeypair()
    await mintKeypair()
    await mintKeypair()
    expect(secrets.size).toBe(0)
  })

  it('reports a sidecar that answers without a private key rather than storing a blank', async () => {
    keygen.mockResolvedValueOnce({ publicKey: PUB_A } as { privateKey?: string; publicKey: string })
    const res = await mintKeypair()
    expect(res.ok).toBe(false)
    expect(secrets.size).toBe(0)
  })
})

describe('generate, then cancel', () => {
  it('leaves no keychain record behind', async () => {
    // The whole point, end to end at this boundary: the form mints, the user
    // presses Cancel, and `storeKeypair` is simply never reached. There is no
    // cleanup path to get wrong because there is nothing to clean up.
    const minted = await mintKeypair()
    expect(minted.ok).toBe(true)

    // …Cancel. Nothing else happens.

    expect(storedRecords()).toHaveLength(0)
    expect(secrets.size).toBe(0)
  })
})

describe('generate, then save', () => {
  it('stores exactly one entry and returns the ref the profile keeps', async () => {
    const minted = await mintKeypair()
    const stored = await storeKeypair({
      profileName: 'Office WireGuard',
      workspaceId: 'w1',
      privateKey: minted.privateKey!
    })

    expect(stored.ok).toBe(true)
    expect(stored.privateKeyRef?.secretId).toBe(stored.secretId)
    expect(storedRecords()).toHaveLength(1)
  })

  it('names the entry after the profile', async () => {
    await storeKeypair({ profileName: 'Office WireGuard', workspaceId: 'w1', privateKey: PRIV_A })
    expect(storedRecords()[0].name).toContain('Office WireGuard')
  })

  it('falls back to a name rather than storing an untitled entry', async () => {
    await storeKeypair({ profileName: '   ', workspaceId: 'w1', privateKey: PRIV_A })
    expect(storedRecords()[0].name.trim()).not.toBe('')
  })

  it('derives the public key instead of trusting one it was handed', async () => {
    // A stored pair whose halves do not match is the worst outcome available
    // here: it saves, it looks right on screen, the user authorises it on their
    // server, and the handshake silently never completes. So the public half is
    // computed from the private one at the point of storage.
    await storeKeypair({ profileName: 'p', workspaceId: 'w1', privateKey: PRIV_B })
    expect(keygen).toHaveBeenCalledWith({ publicKeyFor: PRIV_B })
  })
})

describe('replacing a stored key', () => {
  it('releases the old entry once the new one is written', async () => {
    const first = await storeKeypair({ profileName: 'p', workspaceId: 'w1', privateKey: PRIV_A })
    expect(storedRecords()).toHaveLength(1)

    const second = await storeKeypair({
      profileName: 'p',
      workspaceId: 'w1',
      privateKey: PRIV_B,
      replaces: first.secretId
    })

    expect(second.ok).toBe(true)
    expect([...secrets.keys()]).toEqual([second.secretId])
  })

  it('keeps the old entry when the new one could not be written', async () => {
    // Releasing first would lose a working key to a write that then failed,
    // which is the one outcome here worse than an orphan.
    const first = await storeKeypair({ profileName: 'p', workspaceId: 'w1', privateKey: PRIV_A })
    keychainWritable = false

    const second = await storeKeypair({
      profileName: 'p',
      workspaceId: 'w1',
      privateKey: PRIV_B,
      replaces: first.secretId
    })

    expect(second.ok).toBe(false)
    keychainWritable = true
    expect([...secrets.keys()]).toEqual([first.secretId])
  })
})

describe('an unavailable keychain', () => {
  it('is reported as an internal store failure', async () => {
    keychainWritable = false
    const res = await storeKeypair({ profileName: 'p', workspaceId: 'w1', privateKey: PRIV_A })
    expect(res.ok).toBe(false)
    expect(res.errorCode).toBe('internal')
  })

  it('does not stop a key being generated, because generating stores nothing', async () => {
    // Worth pinning: the old combined operation had to fail here, since it
    // wrote. Minting must not depend on the credential store at all.
    keychainWritable = false
    const res = await mintKeypair()
    expect(res.ok).toBe(true)
    expect(res.publicKey).toBe(PUB_A)
  })
})
