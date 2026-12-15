import type { SshHop } from '../../../shared/ssh'
import type { CloudTarget } from '../../../shared/cloud'
import { getCachedServer } from '../mcpDataCache'
import { vpnForServer } from './dependencies'
import { resolveChainSecrets } from '../credentialResolver'

// Which VPN a connection rides, resolved in main from the saved record rather
// than sent by the renderer.
//
// The renderer could pass it, but then every caller would have to remember to —
// the terminal, SFTP, the metrics sampler, the database shell, the MCP tools
// and the CLI all build their own config objects. Resolving it here from the
// same cache that already resolves server names means a connection cannot
// accidentally skip its VPN because one call site was written before the
// feature existed.
//
// A reference to a deleted profile resolves to nothing rather than failing:
// `vpnForServer` already checks the profile still exists, because one deleted
// profile must not make a fleet unreachable.

// Constrained to SshHop rather than SshConnectConfig because only `serverId` is
// read here. A caller that dials a server without opening a terminal — the HTTP
// client sends a request down a direct-tcpip channel — has no session id, no
// cols and no rows to invent, and must still ride the right VPN.
export function withVpnTransport<T extends SshHop & { serverId?: string }>(
  cfg: T
): T & { vpnProfileId?: string; serverName?: string } {
  if (!cfg.serverId) return cfg
  const vpnProfileId = vpnForServer(cfg.serverId)
  if (!vpnProfileId) return cfg
  return { ...cfg, vpnProfileId, serverName: getCachedServer(cfg.serverId)?.name }
}

/**
 * Attach the cloud target a saved server is reached through.
 *
 * A pure annotation, exactly like withVpnTransport above and for the same
 * reason: resolved in main from the saved record rather than sent by the
 * renderer, so a connection cannot skip its provider because one call site was
 * written before the feature existed. A server with no cloud target is returned
 * untouched, which is what makes it safe to apply everywhere.
 *
 * The async half - detecting the CLI, opening a tunnel, minting a credential -
 * deliberately does NOT happen here. This function stays synchronous so that
 * preparedSshTarget can too, and ssh.ts does the dialling where the VPN layer
 * already does its own. Making this async would turn thirty call sites into
 * awaits for no gain.
 */
export function withCloudTransport<T extends SshHop & { serverId?: string; cloudTarget?: CloudTarget }>(
  cfg: T
): T & { cloudTarget?: CloudTarget } {
  /**
   * No server id means nothing is saved to resolve against: the connection
   * editor testing an entry before it exists. Whatever the caller supplied
   * stands, because there is nothing more authoritative — it is the user's own
   * unsaved form input, it reaches one renderer-owned IPC channel, and the
   * broker validates every field before it builds an argument.
   */
  if (!cfg.serverId) return cfg

  /**
   * For anything SAVED the record decides, and a caller-supplied target is
   * discarded rather than merged.
   *
   * Keeping it would be a way to redirect a saved server from outside: pass the
   * id of an ordinary SSH host together with a cloud target, and the connection
   * goes somewhere the record never named. Resolving transports in main from
   * the saved record — never from what the caller claims — is the rule the VPN
   * annotation above is built on, and it has to hold here for the same reason.
   */
  const cloud = getCachedServer(cfg.serverId)?.cloud
  if (!cloud) return cfg.cloudTarget ? { ...cfg, cloudTarget: undefined } : cfg
  return { ...cfg, cloudTarget: cloud }
}

/**
 * Credentials AND the VPN, in one call.
 *
 * These two have to happen together on every SSH target. The omission was
 * invisible on a directly routable host and total on one reachable ONLY
 * through a VPN: the feature dialled the address itself, and a tailnet address
 * is not routed here. `withVpnTransport` is a pure annotation keyed on the
 * saved record, so a server with no VPN comes back untouched.
 *
 * tests/sshTargetsRideTheirVpn.ts fails the build if a bare
 * `resolveChainSecrets` reappears on an SSH path.
 */
export function preparedSshTarget<T extends SshHop & { serverId?: string; hops?: SshHop[] }>(
  cfg: T
): T & { vpnProfileId?: string; serverName?: string; cloudTarget?: CloudTarget } {
  // A revision only when the caller did not state one.
  //
  // An MCP tool or the CLI builds its config from main's own cache and has no
  // revision to send. Without this it would key on `srv:<id>` while the
  // renderer keyed on `srv:<id>|rev:3`, and one server would hold two
  // separately authenticated sessions for as long as the app ran.
  //
  // The renderer's own claim WINS here, unlike vpnProfileId above, and for the
  // opposite reason: this cache is written by a 400ms-debounced `data:save`,
  // so inside that window the renderer is the fresher of the two.
  const withRev =
    cfg.rev === undefined && cfg.serverId
      ? { ...cfg, rev: getCachedServer(cfg.serverId)?.rev }
      : cfg
  // Cloud last, and it is another pure annotation: a server that is not a cloud
  // one comes back untouched, so every existing caller is unaffected and every
  // cloud one is handled without being edited.
  return withCloudTransport(withVpnTransport(resolveChainSecrets(withLegacyAlgorithms(withRev))))
}

/**
 * Mark each hop whose saved server allows legacy algorithms (#58).
 *
 * Per hop, from that hop's own record: a Windows 2003 jump host can need
 * `diffie-hellman-group1-sha1` without the modern server behind it being
 * offered it too. A flag the caller already set is kept -- the server form's
 * Test connection runs before the record is saved -- but a saved record is the
 * only other source, so an MCP tool, which builds its config in main, cannot
 * weaken a connection: none of them carries the field.
 */
function withLegacyAlgorithms<T extends SshHop & { serverId?: string; hops?: SshHop[] }>(cfg: T): T {
  const mark = <H extends SshHop & { serverId?: string }>(h: H): H =>
    h.legacyAlgorithms || !h.serverId || !getCachedServer(h.serverId)?.legacyAlgorithms
      ? h
      : { ...h, legacyAlgorithms: true }
  const top = mark(cfg)
  return Array.isArray(cfg.hops) ? { ...top, hops: cfg.hops.map((h) => mark(h as SshHop & { serverId?: string })) } : top
}
