/**
 * A keychain-backed credential record.
 *
 * This is NOT an encrypted password-manager store. The value is sealed by the
 * operating system through `safeStorage` and is read only by the main process.
 * The record exists so features that need more than one value (a VPN profile's
 * private key plus its username, for example) can keep those values together
 * without putting any of them on a synced JSON record.
 */
export interface SecretField {
  key: string
  value: string
  secret?: boolean
}

export type SecretKind = 'login' | 'key' | 'sshkey' | 'vpn' | 'generic'

export interface SecretRecord {
  id: string
  name: string
  kind: SecretKind
  workspaceId?: string
  url?: string
  username?: string
  password?: string
  privateKey?: string
  publicKey?: string
  notes?: string
  tags?: string[]
  fields: SecretField[]
  createdAt?: string
  updatedAt?: string
}

/** A record's labels and shape, never its values. */
export interface SecretDescriptor {
  id: string
  name: string
  kind: SecretKind
  has: { password: boolean; privateKey: boolean; username: boolean }
  fieldKeys: string[]
}

