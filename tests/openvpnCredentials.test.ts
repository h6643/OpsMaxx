import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { VpnProfile } from '../src/shared/vpn'

// The OpenVPN username and password the profile form collects.
//
// Reported: an `.ovpn` that needs a login had nowhere to enter one during
// setup, so every connect raised a username prompt and then a password prompt.
// The form now stores them once; this is the write behind it, over the real
// keychain record store and resolver with only the OS keychain faked (see
// tests/frpSetupToken.test.ts for why the store is not stubbed).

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

const { storeOpenVpnCredentials } = await import('../src/main/services/vpn/openvpnCredentials')
const { resolveVpnSecrets } = await import('../src/main/services/credentialResolver')

beforeEach(() => {
  secrets.clear()
  keychainWritable = true
})

const storedRecords = (): { id: string; name: string; tags?: string[]; fields: { key: string; value: string }[] }[] =>
  [...secrets.entries()].map(([id, raw]) => ({ ...(JSON.parse(raw) as object), id }) as never)

describe('storing OpenVPN credentials from the profile form', () => {
  it('returns refs, not the secrets, and the driver can resolve them', async () => {
    const r = await storeOpenVpnCredentials({
      profileName: 'Office',
      workspaceId: 'ws-1',
      username: ' alice ',
      password: ' p@ss '
    })

    expect(r.ok).toBe(true)
    expect(JSON.stringify(r)).not.toContain('p@ss')
    expect(storedRecords()).toHaveLength(1)
    expect(storedRecords()[0].tags).toEqual(['vpn', 'openvpn'])

    const profile = {
      id: 'p1',
      workspaceId: 'ws-1',
      name: 'Office',
      autoStart: false,
      spec: {
        kind: 'openvpn',
        authMode: 'userpass',
        configRef: { secretId: 'cfg', field: 'configBody' },
        usernameRef: r.usernameRef,
        passwordRef: r.passwordRef
      }
    } as unknown as VpnProfile
    secrets.set(
      'cfg',
      JSON.stringify({ id: 'cfg', name: 'cfg', fields: [{ key: 'configBody', value: 'client\n' }] })
    )
    const resolved = await resolveVpnSecrets(profile)
    // The username is trimmed; the password is not — a space in it is part of it.
    expect(resolved.username).toBe('alice')
    expect(resolved.password).toBe(' p@ss ')
  })

  it('refuses to store nothing at all', async () => {
    const r = await storeOpenVpnCredentials({ profileName: 'Office', workspaceId: 'ws-1', password: '' })
    expect(r.ok).toBe(false)
    expect(storedRecords()).toHaveLength(0)
  })

  it('releases the entry it replaces once the new one is written', async () => {
    const first = await storeOpenVpnCredentials({ profileName: 'Office', workspaceId: 'ws-1', password: 'a' })
    const second = await storeOpenVpnCredentials({
      profileName: 'Office',
      workspaceId: 'ws-1',
      password: 'b',
      replaces: [first.secretId!]
    })
    expect([...secrets.keys()]).toEqual([second.secretId])
  })

  it('says the OS keychain refused the write', async () => {
    keychainWritable = false
    const r = await storeOpenVpnCredentials({ profileName: 'Office', workspaceId: 'ws-1', password: 'a' })
    expect(r).toMatchObject({ ok: false, errorCode: 'internal' })
    expect(r.error).toContain('credential store refused')
  })
})

describe('changing only the password', () => {
  // The form's earlier shape kept the old username ref while releasing the
  // entry it lived in, so the next connect failed with "no longer in the vault".
  it('carries the stored username into the new entry before releasing the old one', async () => {
    const first = await storeOpenVpnCredentials({
      profileName: 'Office',
      workspaceId: 'ws-1',
      username: 'alice',
      password: 'old'
    })
    const second = await storeOpenVpnCredentials({
      profileName: 'Office',
      workspaceId: 'ws-1',
      password: 'new',
      keep: { username: first.usernameRef },
      replaces: [first.secretId!]
    })
    expect(second.ok).toBe(true)
    expect([...secrets.keys()]).toEqual([second.secretId])
    expect(second.usernameRef?.secretId).toBe(second.secretId)
    const record = storedRecords()[0]
    expect(record.fields.find((f) => f.key === 'username')?.value).toBe('alice')
    expect(record.fields.find((f) => f.key === 'password')?.value).toBe('new')
  })
})

describe('an encrypted private key', () => {
  it('stores its passphrase beside a login and carries both when one changes', async () => {
    const first = await storeOpenVpnCredentials({
      profileName: 'Office',
      workspaceId: 'ws-1',
      username: 'alice',
      password: 'pw',
      keyPassphrase: 'kp'
    })
    expect(first.keyPassphraseRef?.secretId).toBe(first.secretId)

    const second = await storeOpenVpnCredentials({
      profileName: 'Office',
      workspaceId: 'ws-1',
      keyPassphrase: 'kp2',
      keep: { username: first.usernameRef, password: first.passwordRef },
      replaces: [first.secretId!]
    })
    expect([...secrets.keys()]).toEqual([second.secretId])
    const profile = {
      id: 'p1',
      workspaceId: 'ws-1',
      name: 'Office',
      autoStart: false,
      spec: {
        kind: 'openvpn',
        authMode: 'userpass',
        configRef: { secretId: 'cfg', field: 'configBody' },
        usernameRef: second.usernameRef,
        passwordRef: second.passwordRef,
        keyPassphraseRef: second.keyPassphraseRef
      }
    } as unknown as VpnProfile
    secrets.set(
      'cfg',
      JSON.stringify({ id: 'cfg', name: 'cfg', fields: [{ key: 'configBody', value: 'client\n' }] })
    )
    const resolved = await resolveVpnSecrets(profile)
    expect(resolved).toMatchObject({ username: 'alice', password: 'pw', keyPassphrase: 'kp2' })
  })
})
