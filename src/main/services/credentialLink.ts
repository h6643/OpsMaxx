import { getSecret } from './secrets'

export type Rec = Record<string, unknown>

const CREDENTIAL_FIELDS = ['password', 'keyPath', 'passphrase', 'uri', 'agentSocket']

function holdsCredential(raw: string): boolean {
  try {
    const blob = JSON.parse(raw) as Rec
    return CREDENTIAL_FIELDS.some((field) => typeof blob[field] === 'string' && blob[field] !== '')
  } catch {
    return raw.trim() !== ''
  }
}

/**
 * A server's or database's credential on this machine.
 *
 * Credentials no longer have a synced fallback: the OS keychain is the only
 * store. Keeping this function preserves the single read point every resolver
 * and redactor already uses.
 */
export function storedCredential(id: string): string | null {
  return getSecret(id)
}

export function hasOwnCredential(id: string): boolean {
  const own = getSecret(id)
  return own !== null && holdsCredential(own)
}

export function credentialToStore(_id: string, value: string): { store: string | null; confirms: boolean } {
  return { store: value, confirms: true }
}

