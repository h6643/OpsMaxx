import type {
  ImportedSecrets,
  VpnKind,
  VpnSecretField,
  VpnSecretRef
} from '../../../shared/vpn'
import type { SecretField, SecretRecord } from '../../../shared/secretRecord'
import {
  readSecretRecord,
  removeSecretRecord,
  vpnSecretId,
  writeSecretRecord
} from '../secretRecord'
import { VpnError } from './errors'

export interface StagedVpnSecretRefs {
  privateKey?: VpnSecretRef
  presharedKeys?: Record<string, VpnSecretRef>
  username?: VpnSecretRef
  password?: VpnSecretRef
  keyPassphrase?: VpnSecretRef
  token?: VpnSecretRef
  configBody?: VpnSecretRef
  proxySecretKeys?: Record<string, VpnSecretRef>
}

export interface StagedVpnSecrets {
  secretId: string
  refs: StagedVpnSecretRefs
}

type Placed = { ref: VpnSecretRef; field: SecretField }

class VpnSecretBuilder {
  private readonly fields: Placed[] = []

  constructor(private readonly id: string) {}

  place(field: VpnSecretField, value: string, key?: string): VpnSecretRef {
    const fieldKey = key ?? field
    const ref: VpnSecretRef = { secretId: this.id, field, fieldKey }
    this.fields.push({ ref, field: { key: fieldKey, value, secret: true } })
    return ref
  }

  build(name: string, workspaceId: string, kind: VpnKind): SecretRecord {
    const now = new Date().toISOString()
    return {
      id: this.id,
      name,
      kind: 'vpn',
      workspaceId,
      fields: this.fields.map((placed) => placed.field),
      tags: ['vpn', kind],
      createdAt: now,
      updatedAt: now
    }
  }
}

/** Store imported key material in this machine's OS keychain and return refs
 *  safe to put on the profile. */
export async function stageImportedSecrets(
  name: string,
  workspaceId: string,
  kind: VpnKind,
  secrets: ImportedSecrets
): Promise<StagedVpnSecrets> {
  const secretId = vpnSecretId()
  const builder = new VpnSecretBuilder(secretId)
  const refs: StagedVpnSecretRefs = {}

  if (secrets.privateKey) refs.privateKey = builder.place('privateKey', secrets.privateKey)
  if (secrets.configBody) refs.configBody = builder.place('configBody', secrets.configBody)
  if (secrets.username) refs.username = builder.place('username', secrets.username)
  if (secrets.password) refs.password = builder.place('password', secrets.password)
  if (secrets.token) refs.token = builder.place('token', secrets.token)
  if (secrets.keyPassphrase) refs.keyPassphrase = builder.place('keyPassphrase', secrets.keyPassphrase)
  for (const [publicKey, value] of Object.entries(secrets.presharedKeys ?? {})) {
    if (!value) continue
    refs.presharedKeys = {
      ...refs.presharedKeys,
      [publicKey]: builder.place('presharedKey', value, `presharedKey:${publicKey}`)
    }
  }
  for (const [proxyName, value] of Object.entries(secrets.proxySecretKeys ?? {})) {
    if (!value) continue
    refs.proxySecretKeys = {
      ...refs.proxySecretKeys,
      [proxyName]: builder.place('proxySecretKey', value, `proxySecretKey:${proxyName}`)
    }
  }

  if (!writeSecretRecord(secretId, builder.build(name, workspaceId, kind))) {
    throw new VpnError('internal', 'The operating system credential store refused to save this profile.')
  }
  return { secretId, refs }
}

export async function deleteVpnSecrets(secretId: string): Promise<void> {
  if (secretId) removeSecretRecord(secretId)
}

/** Resolve one reference. Throws a configuration error naming the field when
 *  the record or field is gone. */
export function readVpnSecretRef(ref: VpnSecretRef): string {
  const record = readSecretRecord(ref.secretId)
  if (!record) {
    throw new VpnError(
      'secret-missing',
      `Its stored ${ref.field} is no longer on this machine. Import the profile again.`
    )
  }
  const wanted = ref.fieldKey ?? ref.field
  const field = record.fields.find((candidate) => candidate.key === wanted)
  const legacy =
    ref.field === 'privateKey'
      ? record.privateKey
      : ref.field === 'password' || ref.field === 'token'
        ? record.password
        : ref.field === 'username'
          ? record.username
          : undefined
  const value = field?.value ?? legacy
  if (!value) {
    throw new VpnError(
      'secret-missing',
      `The stored credential "${record.name}" has no ${ref.field} in it any more.`
    )
  }
  return value
}

