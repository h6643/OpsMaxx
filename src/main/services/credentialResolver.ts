import { getSecret, setSecret } from './secrets'
import { storedCredential } from './credentialLink'
import { getCachedServer } from './mcpDataCache'
import type { CredentialShape } from '../../shared/credentialShape'
import type { SshHop } from '../../shared/ssh'
import type { ResolvedVpnSecrets } from './vpn/driver'
import { databaseFieldsNow, heldFields, serverCredentialHeld, SyncHeldError } from './syncTrust'

export interface SecretBlob {
  password?: string
  keyPath?: string
  passphrase?: string
  /** The certificate file for Certificate authentication. See SshHop.certificatePath. */
  certificatePath?: string
  /**
   * Where this server's SSH agent listens. Not a secret — a socket path is not
   * a credential — but it lives here because this is the per-server blob and it
   * belongs with the auth method it configures. It is deliberately NOT treated
   * as one by credentialSourceFor: a server that only knows an agent path has
   * no stored credential.
   */
  agentSocket?: string
  // Saved answer to a single keyboard-interactive prompt (a static second
  // password). One-time codes are never stored.
  kbAnswer?: string
}

export type CredentialSource = 'keychain' | 'inline' | 'none'

// Merges stored credentials (never exposed outside main) unless the caller
// already supplied inline secrets. Shared by the IPC handlers in
// main/index.ts and the MCP bridge — the AI-facing path authenticates SSH
// exactly the same way a human-driven terminal/SFTP session does, so there is
// only one place that ever reads a server's stored secret.
export function resolveSecrets<T extends SshHop & { serverId?: string }>(cfg: T): T {
  /**
   * The saved record's method wins over the caller's for Certificate.
   *
   * A dozen renderer paths (the monitor panes, broadcast, jobs, Docker, cron,
   * the log tail...) build their own SSH config and fold every method that is
   * not password or agent into 'key'. For a certificate server that is a
   * connection presenting the bare key, which the server was never told about,
   * and it fails as a rejected credential. Every one of those paths comes
   * through here, and so does every jump hop, so this is the one place that
   * fixes all of them. Only ever promotes to certificate: a caller that says
   * 'certificate' for an unsaved server being tested is left alone.
   */
  if (cfg.serverId && cfg.auth !== 'certificate' && getCachedServer(cfg.serverId)?.auth === 'certificate') {
    cfg.auth = 'certificate'
  }
  if (cfg.serverId && !cfg.password && !cfg.privateKey && !cfg.keyPath) {
    const raw = storedCredential(cfg.serverId)
    /**
     * NOT ATTACHED TO AN ADDRESS THIS DEVICE NEVER CONFIRMED.
     *
     * The secret is found by id alone, and the address beside it is whatever
     * the record says — which another device can change through sync. Bound to
     * the host this device confirmed, a record redirected elsewhere dials with
     * no credential, and `connectClient` asks the person (or, for a background
     * caller, refuses) before anything is sent. See services/syncTrust.ts.
     */
    if (raw && !serverCredentialHeld(cfg.serverId, cfg.host)) {
      let blob: SecretBlob | null = null
      try {
        blob = JSON.parse(raw) as SecretBlob
      } catch {
        /* a corrupt blob is the same as no stored credential */
      }
      if (blob) {
        cfg.password = cfg.password ?? blob.password
        cfg.keyPath = cfg.keyPath ?? blob.keyPath
        cfg.passphrase = cfg.passphrase ?? blob.passphrase
        cfg.certificatePath = cfg.certificatePath ?? blob.certificatePath
        cfg.agentSocket = cfg.agentSocket ?? blob.agentSocket
      }
    }
  }
  return cfg
}

/**
 * Whether this record's credential can be read right now.
 *
 * Always true, and the function is kept for the four callers rather than
 * rewritten into nothing, because the answer it used to give was not
 * unconditional.
 *
 * It used to ask whether a stored credential was reachable through a LOCKED
 * vault: three background services gated on a global `vaultStatus().unlocked`,
 * and it existed to stop a server whose password sits in the OS keychain being
 * skipped because some OTHER server happened to reference an entry. With the
 * vault gone the credential store is the keychain and inline fields, and
 * nothing about them is gated on a person being at the keyboard, so there is
 * nothing left to answer for.
 *
 * `id` stays in the signature for the same reason the function does.
 */
export function credentialResolvable(_id: string): boolean {
  return true
}

// Which store a server's credential actually comes from, for the UI to show
// without ever reading the credential itself.
//
// `uri` is carried in the blob for a database connection kept as a connection
// string rather than a password, and it is what the keychain check below has
// to look at: a blob holding only a URI does hold a credential.
export function credentialSourceFor(serverId: string): { source: CredentialSource } {
  const raw = storedCredential(serverId)
  if (!raw) return { source: 'none' }
  try {
    const blob = JSON.parse(raw) as SecretBlob & { uri?: string }
    if (blob.password || blob.keyPath || blob.passphrase || blob.uri) return { source: 'keychain' }
    return { source: 'none' }
  } catch {
    return { source: 'none' }
  }
}

// Every jump hop authenticates independently, so each one needs its own
// credentials resolved — not just the final target.
export function resolveChainSecrets<T extends SshHop & { serverId?: string; hops?: SshHop[] }>(cfg: T): T {
  const resolved = resolveSecrets(cfg)
  if (Array.isArray(resolved.hops)) {
    resolved.hops = resolved.hops.map((h) => resolveSecrets({ ...h } as SshHop & { serverId?: string }))
  }
  return resolved
}

// Raw secret values known for a server, used only to redact them out of
// command/file output returned to an AI agent — never returned to a caller
// directly.

/**
 * What credential a server has, with none of its value.
 *
 * Exists so a failed connection can say whether the app offered anything at
 * all. "All configured authentication methods failed" is the SERVER's
 * sentence, and it reads the same whether a key was rejected or no credential
 * was ever stored — which is how a missing credential gets reported as "the
 * private key mechanism is not working".
 *
 * Returns a shape, never a value: `keyPath` is already on screen in the
 * connection editor, and nothing else here could identify a secret.
 */
export function credentialShapeForServer(serverId: string): CredentialShape {
  const raw = storedCredential(serverId)
  if (!raw) return { kind: 'none' }
  let blob: SecretBlob | null = null
  try {
    blob = JSON.parse(raw) as SecretBlob
  } catch {
    // A corrupt blob is the same as no stored credential, which is what the
    // resolver does with it too.
    return { kind: 'none' }
  }
  if (!blob) return { kind: 'none' }

  // Carried on EVERY return below, `kind: 'none'` included. A blob holding
  // nothing but a remembered second factor is exactly the invisible case: no
  // credential to report, and an answer being replayed on every connect.
  const savedAnswer = !!blob.kbAnswer

  if (blob.agentSocket) return { kind: 'agent', savedAnswer }
  if (blob.keyPath) return { kind: 'key', keyPath: blob.keyPath, certificatePath: blob.certificatePath, savedAnswer }
  if (blob.password) return { kind: 'password', savedAnswer }
  return { kind: 'none', savedAnswer }
}

/**
 * Drop a remembered second-factor answer, leaving the credential alone.
 *
 * The only way out of a wrong one. A stored answer short-circuits the prompter
 * before any dialog is shown, so if a one-time code was remembered by mistake
 * the connection stops asking and starts failing, and nothing the user can
 * reach explains why. Returns whether there was one.
 */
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
    const values = [blob.password, blob.passphrase, blob.kbAnswer]
    return values.filter((v): v is string => !!v)
  } catch {
    return []
  }
}


// ------------------------------------------------------- API credentials

// A database's stored credential, resolved the same way a server's is: keyed
// by id in the OS keychain, read only in main, never returned to a caller.
// The jump host's own credentials live in that same store under the server id.
export function resolveDbSecrets<T extends { id: string; password?: string; uri?: string; ssh?: unknown }>(
  cfg: T
): T {
  if (!cfg.password && !cfg.uri) {
    const raw = storedCredential(cfg.id)
    // Refused outright rather than left off, unlike a server's: a database
    // dialled with no password fails as "authentication failed", which sends
    // somebody to check a credential that is fine. Bound to the host and the
    // jump this device confirmed — see resolveSecrets and services/syncTrust.ts.
    if (raw && heldFields('database', cfg.id, databaseFieldsNow(cfg as never)).length > 0) {
      throw new SyncHeldError((cfg as { name?: string }).name || cfg.id)
    }
    if (raw) {
      try {
        const b = JSON.parse(raw) as {
          password?: string
          uri?: string
        }
        // `||` and not `??`: the renderer sends '' for "unchanged", and `??`
        // treats an empty string as a real value — which dropped the stored
        // password and then failed to authenticate with nothing.
        cfg.password = cfg.password || b.password
        cfg.uri = cfg.uri || b.uri
      } catch (e) {
        /**
         * A legacy plain-password secret, which is what a blob that is not JSON
         * is — but ONLY if the parse is what failed, because anything else
         * that throws is a genuine fault worth reporting.
         *
         * This used to also have to screen out a vault refusal that escaped
         * the block above, and then assign `raw` as the password anyway. It
         * is simpler now because there is nothing left in the block that
         * throws on purpose.
         */
        if (e instanceof SyntaxError) cfg.password = raw
        else throw e
      }
    }
  }
  if (cfg.ssh) {
    cfg.ssh = resolveChainSecrets({ ...(cfg.ssh as SshHop & { serverId?: string }) }) as T['ssh']
  }
  return cfg
}

// ------------------------------------------------------------------ vault shims
//
// The encrypted vault is gone. Credentials now live in the OS keychain (see
// secrets.ts / credentialLink.ts), and nothing can be "locked" any more. These
// names stay so callers that still route through the old vault-shaped path
// keep compiling; every one of them is deliberately inert. A VPN profile can
// no longer carry stored key material — the VPN layer reports that with the
// explicit `no-secret-store` result rather than reaching a vault.

export const VAULT_LOCKED = 'OPSMAXX_VAULT_LOCKED'

export class VaultLockedError extends Error {
  constructor(subject = 'a credential') {
    super(`${VAULT_LOCKED}: ${subject}`)
    this.name = 'VaultLockedError'
  }
}

/** Nothing can be vault-locked now; always false. */
export function isVaultLockedError(_e: unknown): boolean {
  return false
}

/** No vault entry can be resolved. Returns null so callers report "missing". */
export function resolveVaultField(
  _ref: { vaultEntryId: string; slot: string; fieldKey?: string }
): string | null {
  return null
}

/** Kept so the VPN spec vocabulary still type-checks; no store backs it. */
export const VPN_VAULT_SLOT: Record<string, 'privateKey' | 'password' | 'username' | null> = {}

/** No stored VPN secret exists any more. */
export function readVpnSecretRef(_ref: unknown): string {
  throw new Error('Stored VPN secrets are no longer supported.')
}

/** A VPN profile can no longer resolve stored key material from a vault. */
export async function resolveVpnSecrets(_profile: unknown): Promise<ResolvedVpnSecrets> {
  return { all: [] }
}
