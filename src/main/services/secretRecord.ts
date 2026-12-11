import { randomUUID } from 'node:crypto'
import { deleteSecret, getSecret, setSecret } from './secrets'
import type { SecretDescriptor, SecretField, SecretRecord } from '../../shared/secretRecord'

/**
 * Read and write the multi-value records used by VPN profiles, CI/CD tokens,
 * backup destinations and the credential proxy.
 *
 * Server and database credentials keep their older blob shape under the record
 * id itself. These records use namespaced ids so they cannot collide with one.
 */
export function readSecretRecord(id: string): SecretRecord | null {
  const raw = getSecret(id)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<SecretRecord>
    if (!parsed || typeof parsed !== 'object') return null
    return {
      id,
      name: typeof parsed.name === 'string' ? parsed.name : id,
      kind:
        parsed.kind === 'login' ||
        parsed.kind === 'key' ||
        parsed.kind === 'sshkey' ||
        parsed.kind === 'vpn' ||
        parsed.kind === 'generic'
          ? parsed.kind
          : 'generic',
      ...(typeof parsed.workspaceId === 'string' ? { workspaceId: parsed.workspaceId } : {}),
      ...(typeof parsed.url === 'string' ? { url: parsed.url } : {}),
      ...(typeof parsed.username === 'string' ? { username: parsed.username } : {}),
      ...(typeof parsed.password === 'string' ? { password: parsed.password } : {}),
      ...(typeof parsed.privateKey === 'string' ? { privateKey: parsed.privateKey } : {}),
      ...(typeof parsed.publicKey === 'string' ? { publicKey: parsed.publicKey } : {}),
      ...(typeof parsed.notes === 'string' ? { notes: parsed.notes } : {}),
      ...(Array.isArray(parsed.tags)
        ? { tags: parsed.tags.filter((tag): tag is string => typeof tag === 'string') }
        : {}),
      fields: Array.isArray(parsed.fields)
        ? parsed.fields.filter(
            (field): field is SecretField =>
              !!field &&
              typeof field === 'object' &&
              typeof (field as SecretField).key === 'string' &&
              typeof (field as SecretField).value === 'string'
          )
        : [],
      ...(typeof parsed.createdAt === 'string' ? { createdAt: parsed.createdAt } : {}),
      ...(typeof parsed.updatedAt === 'string' ? { updatedAt: parsed.updatedAt } : {})
    }
  } catch {
    return null
  }
}

export function writeSecretRecord(id: string, record: SecretRecord): boolean {
  return setSecret(id, JSON.stringify(record))
}

export function removeSecretRecord(id: string): void {
  deleteSecret(id)
}

export function toSecretDescriptor(record: SecretRecord): SecretDescriptor {
  return {
    id: record.id,
    name: record.name,
    kind: record.kind,
    has: {
      password: typeof record.password === 'string' && record.password !== '',
      privateKey: typeof record.privateKey === 'string' && record.privateKey !== '',
      username: typeof record.username === 'string' && record.username !== ''
    },
    fieldKeys: record.fields.map((field) => field.key)
  }
}

export function readSecretField(
  id: string,
  slot: 'password' | 'privateKey' | 'username' | 'field',
  fieldKey?: string
): string | null {
  const record = readSecretRecord(id)
  if (record) {
    if (slot === 'field') {
      const field = record.fields.find((candidate) => candidate.key === fieldKey)
      return field && field.value !== '' ? field.value : null
    }
    const value = record[slot]
    return typeof value === 'string' && value !== '' ? value : null
  }
  const raw = getSecret(id)
  if (!raw) return null
  try {
    const blob = JSON.parse(raw) as Record<string, unknown>
    if (slot === 'field') {
      const fields = Array.isArray(blob.fields) ? blob.fields : []
      const hit = fields.find(
        (field) =>
          !!field &&
          typeof field === 'object' &&
          (field as { key?: unknown }).key === fieldKey
      ) as { value?: unknown } | undefined
      return typeof hit?.value === 'string' && hit.value !== '' ? hit.value : null
    }
    const value = blob[slot]
    return typeof value === 'string' && value !== '' ? value : null
  } catch {
    // The oldest database blobs are a bare password.
    return slot === 'password' ? raw : null
  }
}

export const vpnSecretId = (): string => `vpn:${randomUUID()}`
export const cicdSecretId = (connectionId: string): string => `cicd:${connectionId}:token`
export const backupS3SecretId = (destinationId: string): string => `backup-s3:${destinationId}`
export const credProxySecretId = (ruleId: string): string => `credproxy:${ruleId}`

export function migrateSecretId(id: string): string {
  return id.startsWith('vpn:') || id.startsWith('cicd:') || id.startsWith('backup-s3:') || id.startsWith('credproxy:')
    ? id
    : `vpn:${id}`
}

