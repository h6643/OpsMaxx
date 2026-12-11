// Window.opsmaxx compatibility shim for the Tauri port.
//
// The Electron preload (src/preload/index.ts) exposes a TWO-level object:
//
//   window.opsmaxx.<method>(...)        top-level methods, channel `app:<method>`
//   window.opsmaxx.<ns>.<method>(...)   namespaced methods, channel `<ns>:<method>`
//   window.opsmaxx.<ns>.on<X>(...)      subscriptions, event channel `<ns>:...`
//
// Instead of porting 60+ namespaces up front, these Proxies turn any such
// call into a single Tauri `bridge` command using the same channel naming
// scheme as the Electron preload. Unported channels reject with a typed
// error, which the renderer's existing try/catch blocks absorb — the UI
// still loads, just with inactive panels, so the shell can be measured first.
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

// Top-level METHODS (not namespaces) on the Electron `api` object, mapped to
// the channel they actually invoke. A new one added to src/preload/index.ts
// must be registered here or it will be mistaken for a namespace.
//
// The channel is NOT always `app:<name>`: the preload calls `getVersion`
// through `app:version`, so mechanical derivation sent it to a channel that
// does not exist and every boot logged `NOT_IMPLEMENTED: app:getVersion`.
const TOP_LEVEL_CHANNELS: Record<string, string> = {
  platform: 'app:platform',
  hostname: 'app:hostname',
  getVersion: 'app:version'
}

// Subscription methods whose event channel is known. Keyed by the shim's
// `<ns>:<method>` name; value is the Tauri event name the Rust side emits.
// Subscriptions missing from this map stay no-ops (see below).
const EVENT_CHANNELS: Record<string, string> = {
  'window:onMaximizedChange': 'window:maximized',
}

// Every `on*` method in the preload is a subscription (ipcRenderer.on),
// none is an invoke. The event channel a subscription listens to is not
// derivable mechanically — onLinkRefused -> `addy:linkRefused` but
// onApprovalEvent -> `sshAgent:approval-event`. The ones in EVENT_CHANNELS
// get a real Tauri `listen` (Rust emits the matching event); the rest no-op:
// the caller gets the same shape (a stop function, synchronously) and simply
// receives no events until they are ported. Treating one as an invoke is
// what bricked boot: the renderer stores the return value as `stop` and
// calls it on unmount.
function isSubscription(name: string): boolean {
  return /^on[A-Z]/.test(name)
}

// A few preload methods invoke a channel whose name is not `<ns>:<method>`.
// Kept here so the proxy can map them without a per-namespace hand-written
// object; anything not listed falls back to the mechanical name.
const CHANNEL_OVERRIDES: Record<string, string> = {
  'ssh:replyPrompt': 'ssh:prompt-reply',
  'vpn:promptReply': 'vpn:prompt-reply',
  // The preload invokes `sshconfig:read` — all lower case, because Electron
  // channel names are not camelCase. Deriving it from the namespace
  // (`sshConfig.read`) produced `sshConfig:read`, which nothing answers.
  'sshConfig:read': 'sshconfig:read',
  // Same reason: the namespace is `workspaceLock`, the channels are `wslock:*`.
  'workspaceLock:ids': 'wslock:ids',
  'workspaceLock:verify': 'wslock:verify',
  'workspaceLock:set': 'wslock:set',
  'workspaceLock:remove': 'wslock:remove',
  'workspaceLock:delete': 'wslock:delete',
  // Hyphenated on the Electron side, camelCase on the shim's side.
  'ssh:setPoolIdle': 'ssh:pool-idle'
}

// Methods the preload sends with `ipcRenderer.send`: fire-and-forget, they
// return void and no caller awaits a reply. Resolving them through `invoke`
// returned a REJECTED promise nobody catches, and for `debug:event` that was a
// self-amplifying loop: installDebugForwarding() reports every unhandled
// rejection through `debug.event`, so each rejection produced the next one —
// roughly 1800/second, which is what filled the window's console.
const FIRE_AND_FORGET = new Set([
  'clipboard:write',
  'debug:event',
  'ssh:write',
  'ssh:resize',
  'ssh:close',
  'ssh:prompt-reply',
  'local:write',
  'local:ack',
  'local:resize',
  'local:close',
  'vpn:prompt-reply',
])

function makeNamespace(prefix: string): Record<string, unknown> {
  return new Proxy(
    {},
    {
      get(_target, name) {
        if (typeof name !== 'string' || name === 'then') return undefined
        if (isSubscription(name)) {
          const event = EVENT_CHANNELS[`${prefix}:${name}`]
          if (!event) return () => () => {}
          return (handler: (payload: unknown) => void): (() => void) => {
            let stop: (() => void) | undefined
            void listen(event, (e) => handler(e.payload)).then((unlisten) => {
              stop = unlisten
            })
            return () => {
              stop?.()
            }
          }
        }
        const mechanical = `${prefix}:${name}`
        const channel = CHANNEL_OVERRIDES[mechanical] ?? mechanical
        // Fire-and-forget: swallow the failure, the caller has nothing to
        // catch and the preload's own return type is `void`.
        if (FIRE_AND_FORGET.has(channel)) {
          return (...args: unknown[]) => {
            void invoke('bridge', { channel, args }).catch(() => {})
          }
        }
        return (...args: unknown[]) => invoke('bridge', { channel, args })
      }
    }
  )
}

;(window as unknown as { opsmaxx: unknown }).opsmaxx = new Proxy(
  {},
  {
    get(_target, name) {
      if (typeof name !== 'string' || name === 'then') return undefined
      const topLevel = TOP_LEVEL_CHANNELS[name]
      if (topLevel) {
        return (...args: unknown[]) => invoke('bridge', { channel: topLevel, args })
      }
      return makeNamespace(name)
    }
  }
)
