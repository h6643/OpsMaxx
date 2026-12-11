import { getSecret, setSecret } from './secrets'
import { storedCredential } from './credentialLink'
import { getCachedServer } from './mcpDataCache'
import type { CredentialShape } from '../../shared/credentialShape'
import type { SshHop } from '../../shared/ssh'
import type { VpnProfile, VpnSecretRef, VpnSpec } from '../../shared/vpn'
import type { ResolvedVpnSecrets } from './vpn/driver'
import { databaseFieldsNow, fieldsOf, heldFields, serverCredentialHeld, SyncHeldError } from './syncTrust'
import { envSecretRefsForServer } from './envSecretRegistry'
import { readSecretField } from './secretRecord'
import { readVpnSecretRef } from './vpn/secretStore'

export interface SecretBlob {
  password?: string
  keyPath?: string
  privateKey?: string
  passphrase?: string
  certificatePath?: string
  agentSocket?: string
  kbAnswer?: string
}

export type CredentialSource = 'keychain' | 'inline' | 'none'

/**
 * Merge this machine's stored SSH credential into a connection config.
 *
 * Credentials are keychain-only now: there is no master-password store and no
 * link to resolve. A record whose address arrived by sync is still held until
 * somebody here confirms it.
 */
export function resolveSecrets<T extends SshHop & { serverId?: string }>(cfg: T): T {
  if (cfg.serverId && cfg.auth !== 'certificate' && getCachedServer(cfg.serverId)?.auth === 'certificate') {
    cfg.auth = 'certificate'
  }
  if (cfg.serverId && !cfg.password && !cfg.privateKey && !cfg.keyPath) {
    const raw = storedCredential(cfg.serverId)
    if (raw && !serverCredentialHeld(cfg.serverId, cfg.host)) {
      let blob: SecretBlob | null = null
      try {
        blob = JSON.parse(raw) as SecretBlob
      } catch {
        /* corrupt blobs behave like no stored credential */
      }
      if (blob) {
        cfg.password = cfg.password ?? blob.password
        cfg.keyPath = cfg.keyPath ?? blob.keyPath
        cfg.privateKey = cfg.privateKey ?? blob.privateKey
        cfg.passphrase = cfg.passphrase ?? blob.passphrase
        cfg.certificatePath = cfg.certificatePath ?? blob.certificatePath
        cfg.agentSocket = cfg.agentSocket ?? blob.agentSocket
      }
    }
  }
  return cfg
}

/** Every credential is machine-local in the OS keychain, so there is no lock
 *  state that can make a stored record temporarily unreadable. */
export function credentialResolvable(_id: string): boolean {
  return true
}

export function credentialSourceFor(serverId: string): { source: CredentialSource } {
  const raw = storedCredential(serverId)
  if (!raw) return { source: 'none' }
  try {
    const blob = JSON.parse(raw) as SecretBlob & { uri?: string }
    if (blob.password || blob.keyPath || blob.privateKey || blob.passphrase || blob.uri) {
      return { source: 'keychain' }
    }
    return { source: 'none' }
  } catch {
    return { source: 'keychain' }
  }
}

export function resolveChainSecrets<T extends SshHop & { serverId?: string; hops?: SshHop[] }>(cfg: T): T {
  const resolved = resolveSecrets(cfg)
  if (Array.isArray(resolved.hops)) {
    resolved.hops = resolved.hops.map((hop) => resolveSecrets({ ...hop } as SshHop & { serverId?: string }))
  }
  return resolved
}

export function credentialShapeForServer(serverId: string): CredentialShape {
  const raw = storedCredential(serverId)
  if (!raw) return { kind: 'none' }
  let blob: SecretBlob | null = null
  try {
    blob = JSON.parse(raw) as SecretBlob
  } catch {
    return { kind: 'none' }
  }
  if (!blob) return { kind: 'none' }
  const savedAnswer = !!blob.kbAnswer
  if (blob.agentSocket) return { kind: 'agent', savedAnswer }
  if (blob.keyPath || blob.privateKey) {
    return { kind: 'key', keyPath: blob.keyPath, certificatePath: blob.certificatePath, savedAnswer }
  }
  if (blob.password) return { kind: 'password', savedAnswer }
  return { kind: 'none', savedAnswer }
}

export function forgetKbAnswer(serverId: string): boolean {
  const raw = getSecret(serverId)
  if (!raw) return false
  let blob: SecretBlob
  try {
    blob = JSON.parse(raw) as SecretBlob
  } catch {
    return false
  }
  if (!blob?.kbAnswer) return false
  delete blob.kbAnswer
  setSecret(serverId, JSON.stringify(blob))
  return true
}

export function knownSecretValuesForServer(serverId: string): string[] {
  const raw = storedCredential(serverId)
  if (!raw) return []
  try {
    const blob = JSON.parse(raw) as SecretBlob
    return [
      blob.password,
      blob.privateKey,
      blob.passphrase,
      blob.kbAnswer,
      ...envSecretValuesForServer(serverId)
    ].filter((value): value is string => !!value)
  } catch {
    return []
  }
}

function envSecretValuesForServer(serverId: string): string[] {
  const out: string[] = []
  for (const ref of envSecretRefsForServer(serverId)) {
    const value = readSecretField(ref.secretId, ref.slot, ref.fieldKey)
    if (value) out.push(value)
  }
  return out
}

/** One field of a keychain record, for the credential proxy and `.env` writes. */
export function resolveStoredSecretField(ref: {
  secretId: string
  slot: 'password' | 'privateKey' | 'username' | 'field'
  fieldKey?: string
}): string | null {
  return readSecretField(ref.secretId, ref.slot, ref.fieldKey)
}

export function resolveDbSecrets<T extends { id: string; password?: string; uri?: string; ssh?: unknown }>(
  cfg: T
): T {
  if (!cfg.password && !cfg.uri) {
    const raw = storedCredential(cfg.id)
    if (raw && heldFields('database', cfg.id, databaseFieldsNow(cfg as never)).length > 0) {
      throw new SyncHeldError((cfg as { name?: string }).name || cfg.id)
    }
    if (raw) {
      try {
        const blob = JSON.parse(raw) as { password?: string; uri?: string }
        cfg.password = cfg.password || blob.password
        cfg.uri = cfg.uri || blob.uri
      } catch (error) {
        if (error instanceof SyntaxError) cfg.password = raw
        else throw error
      }
    }
  }
  if (cfg.ssh) {
    cfg.ssh = resolveChainSecrets({ ...(cfg.ssh as SshHop & { serverId?: string }) }) as T['ssh']
  }
  return cfg
}

function flattenVpnSecrets(secrets: ResolvedVpnSecrets): string[] {
  const seen = new Set<string>()
  const add = (value: string | undefined): void => {
    if (value) seen.add(value)
  }
  add(secrets.privateKey)
  add(secrets.username)
  add(secrets.password)
  add(secrets.keyPassphrase)
  add(secrets.token)
  add(secrets.configBody)
  for (const value of Object.values(secrets.presharedKeys ?? {})) add(value)
  for (const value of Object.values(secrets.proxySecretKeys ?? {})) add(value)
  return [...seen].sort((a, b) => b.length - a.length)
}

function resolveVpnSpec(spec: VpnSpec, read: (ref: VpnSecretRef) => string): ResolvedVpnSecrets {
  const out: ResolvedVpnSecrets = { all: [] }
  if (spec.kind === 'wireguard') {
    out.privateKey = read(spec.privateKeyRef)
    for (const peer of spec.peers) {
      if (!peer.presharedKeyRef) continue
      out.presharedKeys = { ...out.presharedKeys, [peer.publicKey]: read(peer.presharedKeyRef) }
    }
  } else if (spec.kind === 'openvpn') {
    out.configBody = read(spec.configRef)
    if (spec.usernameRef) out.username = read(spec.usernameRef)
    if (spec.passwordRef) out.password = read(spec.passwordRef)
    if (spec.keyPassphraseRef) out.keyPassphrase = read(spec.keyPassphraseRef)
  } else if (spec.kind === 'ngrok') {
    if (spec.authtokenRef) out.token = read(spec.authtokenRef)
  } else if (spec.kind === 'tailscale') {
    // Tailscale keeps its own credential material in its daemon.
  } else {
    if (spec.auth.tokenRef) out.token = read(spec.auth.tokenRef)
    if (spec.auth.oidc?.clientSecretRef) out.password = read(spec.auth.oidc.clientSecretRef)
    for (const proxy of spec.proxies) {
      if (proxy.secretKeyRef) {
        out.proxySecretKeys = { ...out.proxySecretKeys, [proxy.name]: read(proxy.secretKeyRef) }
      }
      if (proxy.plugin?.passwordRef) {
        out.proxySecretKeys = {
          ...out.proxySecretKeys,
          [`plugin:${proxy.name}`]: read(proxy.plugin.passwordRef)
        }
      }
    }
    for (const visitor of spec.visitors) {
      if (!visitor.secretKeyRef) continue
      out.proxySecretKeys = { ...out.proxySecretKeys, [visitor.name]: read(visitor.secretKeyRef) }
    }
  }
  out.all = flattenVpnSecrets(out)
  return out
}

export function readVpnSecretRefValue(ref: VpnSecretRef): string {
  return readVpnSecretRef(ref)
}

export async function resolveVpnSecrets(profile: VpnProfile): Promise<ResolvedVpnSecrets> {
  const fields = fieldsOf('vpn', profile as never)
  if (fields && heldFields('vpn', profile.id, fields).length > 0) {
    throw new SyncHeldError(profile.name)
  }
  return resolveVpnSpec(profile.spec, readVpnSecretRef)
}

