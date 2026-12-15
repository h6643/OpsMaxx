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
import { DefaultSigningPolicy, type ApprovalRequester, type SigningPolicy } from './policy'
import { listen, type RunningListener } from './listener'

/**
 * The agent as the app runs it.
 *
 * Holds two things the layers below deliberately do not: the renderer and the
 * settings. Each of those is a reason the core could not be tested without an
 * Electron app, which is why neither of them is down there.
 *
 * ---------------------------------------------------------------------------
 * WHAT IT IS NOW
 * ---------------------------------------------------------------------------
 *
 * This service used to hold a third thing here: the vault, which was the ONLY
 * place the agent got the key material it offers. `loadKeys` in ./agent took
 * the vault's entries and parsed each `sshkey` one.
 *
 * The vault is gone, so the agent has no key to offer and `identities()` is
 * deliberately empty rather than silently borrowing from somewhere else. The
 * listener, the signing policy and the approval prompts are all still intact
 * and still exercised by their tests — they are transport- and source-free —
 * and the agent stays reachable so that a key source can be put back in front
 * of it without rewiring the socket, the policy or the renderer.
 *
 * Left here on purpose rather than dropped: a socket that opens and answers
 * with no keys is a different, explicable state from a socket that refuses to
 * open at all, and the settings panel says which one this is.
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

  /** Keys as the UI sees them, INCLUDING the ones that will not parse.
   *
   *  The wire protocol filters those out -- they cannot be signed with -- but
   *  a key that silently vanishes from a settings panel is a support ticket,
   *  and one shown with "the passphrase does not open this key" is fixed in
   *  ten seconds.
   *
   *  Empty now, for the reason in the class header: the vault was the source
   *  of these and it is gone. Kept rather than throwing, because an empty
   *  list is the state the panel can say out loud. */
  identities(): AgentIdentity[] {
    return []
  }

  /**
   * Whether a signature may happen at all, before any prompt.
   *
   *  Used to be gated on the vault's stage: `locked` was an absolute no, and
   *  `requireOpenVault` let somebody who wanted the agent inert the moment
   *  they walk away demand `open` rather than `secured`. That gate read a
   *  state that no longer exists, so there is nothing left to refuse on here,
   *  and the refusal that actually matters is the one the policy makes below,
   *  which is about a destination rather than about a lock.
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
          keys: () => [],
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

  /** The vault locked. Every remembered approval goes with it: carrying one
   *  across a lock would leave a key usable after the user deliberately shut
   *  the thing that holds it. */
  onVaultLocked(): void {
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
