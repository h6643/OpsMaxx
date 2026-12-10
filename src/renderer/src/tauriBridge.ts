// Window.opsmaxx compatibility shim for the Tauri port.
//
// The Electron renderer calls `window.opsmaxx.<namespace>.<method>(...args)`.
// Instead of porting 60+ namespaces up front, this Proxy turns any such call
// into a single Tauri `bridge` command using the same channel naming scheme as
// the Electron preload (namespace:method). Unported channels reject with a
// typed error, which the renderer's existing try/catch blocks absorb — the UI
// still loads, just with inactive panels, so the shell can be measured first.
import { invoke } from '@tauri-apps/api/core'

function makeNamespace(prefix: string): Record<string, unknown> {
  return new Proxy(
    {},
    {
      get(_target, method) {
        if (typeof method !== 'string' || method === 'then') return undefined
        const channel = prefix ? `${prefix}:${method}` : method
        return (...args: unknown[]) => invoke('bridge', { channel, args })
      }
    }
  )
}

;(window as unknown as { opsmaxx: unknown }).opsmaxx = makeNamespace('')
