import type { ImportedSecrets, VpnKind, VpnSecretRef } from '../../../shared/vpn'

/**
 * VPN secret staging, kept as a shape-compatible no-op.
 *
 * The encrypted vault is gone. Imported key material is no longer copied into
 * a vault entry, so there are no secret refs to hand back to the renderer and
 * nothing to delete when a profile goes away. Profiles that still carry an old
 * ref simply resolve no secret, which main reports as a missing credential.
 */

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
  vaultEntryId: string
  refs: StagedVpnSecretRefs
}

export async function stageImportedSecrets(
  _name: string,
  _workspaceId: string,
  _kind: VpnKind,
  _secrets: ImportedSecrets
): Promise<StagedVpnSecrets> {
  return { vaultEntryId: '', refs: {} }
}

export async function deleteVpnSecrets(_vaultEntryId: string): Promise<void> {}
