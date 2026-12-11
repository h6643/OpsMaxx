import { randomUUID } from 'node:crypto'
import { BrowserWindow } from 'electron'
import {
  DEFAULT_SSH_AGENT_SETTINGS,
  type AgentApprovalRequest,
  type AgentDecision,
  type AgentIdentity,
  type AgentStatus,
  type SshAgentSettings
} from '../../../shared/sshAgentHost'
import { loadKeys } from './agent'
import { DefaultSigningPolicy, type ApprovalRequester, type SigningPolicy } from './policy'
import { listen, type RunningListener } from './listener'
import { loadData } from '../store'
import { getSecret } from '../secrets'
import { readKeyMaterialAt } from '../sshKeys'

/**
 * The agent as the app runs it.
 *
 * Holds three things the layers below deliberately do not: the stored server
 * keys, the renderer, and the settings. Each of those is a reason the core
 * could not be tested without an Electron app, which is why none of them is
 * down there.
 */

/** How long an approval prompt waits before it refuses on its own.
 *
 *  It MUST refuse rather than hang. A `git push` that never returns is a
 *  failure the user cannot connect to a dialog they did not see -- they are
 *  looking at a terminal, and the prompt is behind something. Two minutes is
 *  long enough to find the window and short enough that a forgotten prompt
 *  does not wedge a script overnight. */
const PROMPT_TIMEOUT_MS = 120_000

interface Pending {
  request: AgentApprovalRequest
  settle(decision: AgentDecision): void
  timer: NodeJS.Timeout
}

class RendererRequester implements ApprovalRequester {
  readonly pending = new Map<string, Pending>()

  ask(attempt: {
    identity: AgentIdentity
    destination?: { hostKeyFingerprint: string; forwarded: boolean }
  }): Promise<AgentDecision> {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    if (!win || win.isDestroyed()) {
      // No window means nobody can be asked, and an unattended signature is
      // exactly what the policy exists to prevent. Refusing is the only honest
      // answer -- the alternative is a headless app signing silently.
      return Promise.resolve({ allow: false })
    }

    const request: AgentApprovalRequest = {
      id: randomUUID(),
      identity: attempt.identity,
      destination: attempt.destination,
      requestedAt: Date.now()
    }

    return new Promise<AgentDecision>((resolve) => {
      let done = false
      const settle = (decision: AgentDecision): void => {
        if (done) return
        done = true
        const held = this.pending.get(request.id)
        if (held) clearTimeout(held.timer)
        this.pending.delete(request.id)
        win.webContents.send('sshAgent:approval-event', { type: 'resolved', request })
        resolve(decision)
      }
      const timer = setTimeout(() => settle({ allow: false }), PROMPT_TIMEOUT_MS)
      // `unref` so a pending prompt cannot hold the process open at quit.
      timer.unref?.()
      this.pending.set(request.id, { request, settle, timer })
      win.webContents.send('sshAgent:approval-event', { type: 'created', request })
    })
  }
}

export class SshAgentService {
  private listener: RunningListener | null = null
  private policy: SigningPolicy
  private readonly requester = new RendererRequester()
  private settings: SshAgentSettings = DEFAULT_SSH_AGENT_SETTINGS
  private lastError: string | undefined

  constructor() {
    this.policy = new DefaultSigningPolicy(this.requester, () => this.settings)
  }

  private keys(): ReturnType<typeof loadKeys> {
    const data = loadData() as { servers?: unknown } | null
    const servers = Array.isArray(data?.servers) ? data.servers : []
    const stored: {
      id: string
      name: string
      privateKey: string
      passphrase?: string
    }[] = []
    const seen = new Set<string>()
    for (const value of servers) {
      if (!value || typeof value !== 'object') continue
      const server = value as { id?: unknown; name?: unknown }
      if (typeof server.id !== 'string' || server.id === '') continue
      const raw = getSecret(server.id)
      if (!raw) continue
      let blob: { privateKey?: unknown; keyPath?: unknown; passphrase?: unknown }
      try {
        blob = JSON.parse(raw) as typeof blob
      } catch {
        continue
      }
      const material =
        typeof blob.privateKey === 'string' && blob.privateKey !== ''
          ? blob.privateKey
          : typeof blob.keyPath === 'string' && blob.keyPath !== ''
            ? readKeyMaterialAt(blob.keyPath)
            : null
      if (!material) continue
      const fingerprint = material.length > 0 ? material : ''
      if (seen.has(fingerprint)) continue
      seen.add(fingerprint)
      stored.push({
        id: server.id,
        name: typeof server.name === 'string' && server.name !== '' ? server.name : server.id,
        privateKey: material,
        ...(typeof blob.passphrase === 'string' ? { passphrase: blob.passphrase } : {})
      })
    }
    return loadKeys(stored)
  }

  /** Keys as the UI sees them, INCLUDING the ones that will not parse.
   *
   *  The wire protocol filters those out -- they cannot be signed with -- but
   *  a key that silently vanishes from a settings panel is a support ticket,
   *  and one shown with "the passphrase does not open this key" is fixed in
   *  ten seconds. */
  identities(): AgentIdentity[] {
    return this.keys().map((k) => k.identity)
  }

  /**
   * Whether a signature may happen at all, before any prompt.
   *
   * The keys are always readable from this machine's keychain. A future
   * session-lock hook can return false here without changing the protocol.
   */
  private canSign(): boolean {
    return true
  }

  async start(settings: SshAgentSettings): Promise<AgentStatus> {
    this.settings = settings
    if (!settings.enabled) {
      await this.stop()
      return this.status()
    }
    if (this.listener) return this.status()

    try {
      this.listener = await listen({
        deps: {
          keys: () => {
            return this.keys()
          },
          policy: () => this.policy,
          canSign: () => this.canSign(),
          log: (m) => console.log('[sshAgent]', m)
        },
        log: (m) => console.log('[sshAgent]', m)
      })
      this.lastError = undefined
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err)
    }
    return this.status()
  }

  /** Settings changed while running. Restart only when it matters: `enabled`
   *  is the one that needs a socket opened or closed, and rebinding for a
   *  changed window length would drop every live connection for nothing. */
  async configure(settings: SshAgentSettings): Promise<AgentStatus> {
    const wasEnabled = this.settings.enabled
    this.settings = settings
    if (settings.enabled !== wasEnabled) return this.start(settings)
    return this.status()
  }

  async stop(): Promise<void> {
    const held = this.listener
    this.listener = null
    // Every pending prompt refuses. A prompt whose agent has gone would
    // resolve into nothing and leave the caller hanging.
    for (const p of this.requester.pending.values()) p.settle({ allow: false })
    await held?.close()
  }

  /** The sensitive application session locked. Every remembered approval goes
   *  with it: carrying one across a lock would leave a key usable after the
   *  user deliberately shut the session. */
  onSessionLocked(): void {
    this.policy.forgetAll()
    for (const p of this.requester.pending.values()) p.settle({ allow: false })
  }

  resolve(id: string, decision: AgentDecision): boolean {
    const held = this.requester.pending.get(id)
    if (!held) return false
    held.settle(decision)
    return true
  }

  pending(): AgentApprovalRequest[] {
    return [...this.requester.pending.values()].map((p) => p.request)
  }

  status(): AgentStatus {
    return {
      running: this.listener !== null,
      path: this.listener?.path,
      identities: this.identities().filter((i) => !i.problem).length,
      error: this.lastError
    }
  }
}

export const sshAgent = new SshAgentService()
