import { useEffect, useRef, useState } from 'react'
import { LOCAL_ID, LOCAL_TARGET } from '../../../shared/execTarget'
import type { Server } from '../types'
import { sshHopsFor } from '../lib/ssh'
import { checkResourceAlerts } from '../store/alerts'
import { useFleet } from '../store/fleet'
import type {HostMetrics, SshAuth} from '../../../shared/ssh'

export interface LiveMetrics {
  cpu: number
  ram: number
  disk: number
  rx: number // bytes/sec
  tx: number
  cpuHistory: number[]
  ramHistory: number[]
  diskHistory: number[]
  rxHistory: number[]
  txHistory: number[]
  /** Per-device disk IO rate in bytes/sec, keyed by /proc/diskstats name. */
  diskRates: Record<string, { read: number; write: number }>
  host: HostMetrics | null
  error: string | null
  loading: boolean
}

const LEN = 40
const push = (arr: number[], v: number): number[] => [...arr.slice(1), v]
const asAuth = (a: string): SshAuth => (a === 'password' || a === 'agent' ? a : 'key')

function seed(id: string): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 100
  return h
}

function initial(server: Server): LiveMetrics {
  const real = server.demo === false
  const b = seed(server.id)
  const cpu = real ? 0 : 20 + (b % 40)
  const ram = real ? 0 : 45 + (b % 30)
  const disk = real ? 0 : 60 + (b % 25)
  return {
    cpu,
    ram,
    disk,
    rx: 0,
    tx: 0,
    cpuHistory: Array(LEN).fill(cpu),
    ramHistory: Array(LEN).fill(ram),
    diskHistory: Array(LEN).fill(disk),
    rxHistory: Array(LEN).fill(0),
    txHistory: Array(LEN).fill(0),
    diskRates: {},
    host: null,
    error: null,
    loading: real
  }
}

function walk(prev: number, min: number, max: number, step: number): number {
  return Math.max(min, Math.min(max, prev + (Math.random() - 0.5) * step))
}

// Live metrics for a server. Real servers are polled over SSH every 2s;
// demo servers use a smooth random walk so the UI still animates.
export function useServerMetrics(
  server: Server,
  active: boolean,
  /**
   * True where a person is looking at THIS host: the Monitor tab and the
   * terminal's monitor strip. False — the default — for the fleet grid, which
   * polls every server at once and must not be able to raise a
   * verification-code dialog per host out of a screen nobody clicked into.
   */
  interactive = false
): LiveMetrics {
  const real = server.demo === false
  const ref = useRef<LiveMetrics>(initial(server))
  const net = useRef<{ rx: number; tx: number; t: number } | null>(null)
  // Previous cumulative disk counters, for the per-device rate diff.
  const diskPrev = useRef<{ io: Record<string, { read: number; write: number }>; t: number } | null>(null)
  // Consecutive failed polls. A sample rides the connection the shell types
  // over, so one busy `cat` or a momentary VPN blip produces a single 15s
  // timeout and then the next poll lands — replacing good gauges with "metrics
  // unavailable" for that one beat is what made the panel seem to flicker.
  // The error is only shown once it has survived a few polls, or when there has
  // never been a reading to keep.
  const failures = useRef(0)
  const [, tick] = useState(0)

  useEffect(() => {
    // An offline or hidden host never starts a poll below, so `loading` would
    // stay at the `true` it was seeded with and the panel would spin forever.
    // Clear it and surface the honest state instead.
    if (!active) {
      const s = ref.current
      if (s.loading) {
        ref.current = { ...s, loading: false, error: s.error ?? 'unavailable' }
        tick((n) => n + 1)
      }
      return
    }
    let alive = true

    if (real) {
      const cfg = {
        sessionId: `metrics-${server.id}`,
        serverId: server.id,
        host: server.host,
        port: server.port,
        username: server.username,
        auth: asAuth(server.auth),
        cols: 80,
        rows: 24,
        hops: sshHopsFor(server)
      }
      const poll = async (): Promise<void> => {
        /**
         * This machine sends the marker, not a connection config.
         *
         * `isLocalTarget` in main is what decides between the SSH collector
         * and the local one, and it is deliberately exact — a config that
         * merely carries a `local` field must not be mistaken for it, because
         * the difference decides whether a command runs here or on somebody's
         * production host. So the marker is sent as itself rather than mixed
         * into the config above.
         *
         * Bounded here as well as in main: an IPC call that never settles must
         * not strand the panel on its loading state. The main-process exec has
         * its own timeout, but a build that has not picked it up — or a stalled
         * IPC reply — would otherwise leave `loading` true forever.
         */
        // A rejection must not kill the loop — catch it into the same
        // undefined the timeout produces, so the error branch clears loading
        // and the next poll is still scheduled.
        const res = await Promise.race([
          window.opsmaxx?.metrics.sample(
            server.id,
            server.id === LOCAL_ID ? (LOCAL_TARGET as unknown as typeof cfg) : cfg,
            interactive
          ) ?? Promise.resolve(undefined),
          new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 20_000))
        ]).catch(() => undefined)
        if (!alive) return
        const s = ref.current
        if (res?.ok && res.data) {
          failures.current = 0
          const d = res.data
          let rx = 0
          let tx = 0
          const now = Date.now()
          if (net.current) {
            const dt = (now - net.current.t) / 1000
            if (dt > 0) {
              rx = Math.max(0, (d.netRx - net.current.rx) / dt)
              tx = Math.max(0, (d.netTx - net.current.tx) / dt)
            }
          }
          net.current = { rx: d.netRx, tx: d.netTx, t: now }
          // Diskstats are cumulative sectors; the rate is the delta over the
          // elapsed time. First sample has no previous point, so it shows no
          // rate rather than a fabricated one.
          let diskRates = s.diskRates
          if (d.diskIo) {
            const prevIo = diskPrev.current
            const dt = prevIo ? (now - prevIo.t) / 1000 : 0
            const rates: Record<string, { read: number; write: number }> = {}
            for (const [dev, cur] of Object.entries(d.diskIo)) {
              const prev = prevIo?.io[dev]
              rates[dev] = prev && dt > 0
                ? {
                    read: Math.max(0, (cur.read - prev.read) * 512 / dt),
                    write: Math.max(0, (cur.write - prev.write) * 512 / dt)
                  }
                : { read: 0, write: 0 }
            }
            diskRates = rates
            diskPrev.current = { io: d.diskIo, t: now }
          }
          // A sweep that could not read the CPU or the memory holds the last
          // number the gauge had rather than dropping it to zero. Zero is a
          // perfectly idle machine, and a trough in the sparkline for a probe
          // that failed is a picture of something that did not happen. What
          // the reading actually was — including null — is on `host`, which is
          // what every honest reader of this hook uses.
          const cpu = d.cpu ?? s.cpu
          const ram = d.memPct ?? s.ram
          // Held like cpu and ram: the gauge keeps the last figure it had
          // rather than dropping to zero on one failed probe. What the
          // reading actually was stays on `host`, and the alert path below
          // uses that rather than this.
          const disk = d.diskPct ?? s.disk
          ref.current = {
            cpu,
            ram,
            disk,
            rx,
            tx,
            cpuHistory: push(s.cpuHistory, cpu),
            ramHistory: push(s.ramHistory, ram),
            diskHistory: push(s.diskHistory, disk),
            rxHistory: push(s.rxHistory, rx),
            txHistory: push(s.txHistory, tx),
            diskRates,
            host: d,
            error: null,
            loading: false
          }
          // Evaluated from samples that are already being collected, so
          // alerting never adds SSH load of its own.
          // A disk of null rather than 0 when df reported nothing: see
          // checkResourceAlerts. 0 would read as an empty disk and clear a
          // real alert.
          checkResourceAlerts(server.id, server.name, {
            // The raw reading, not the held display value above: the gauge may
            // keep showing the last number it had, but nothing may raise or
            // resolve on a measurement that did not happen.
            cpu: d.cpu ?? null,
            ram: d.memPct ?? null,
            // Was `diskTotal > 0 ? diskPct : null`, which asked the same
            // question sideways. diskPct is null when it was not measured.
            disk: d.diskPct,
            // Both already null when the host could not answer; passing them
            // through unchanged is the point. `?? null` covers a sample taken
            // by an older build of main, where the fields do not exist at all —
            // which is "not measured", not "fine".
            inode: d.inodePct ?? null,
            load: d.load1 === null || d.load1 === undefined ? null : d.load1 / Math.max(1, d.cores)
          })
          // Publish capacity so the Fleet Monitor can total the estate without
          // sampling anything itself.
          useFleet.getState().report(server.id, d)
        } else {
          failures.current += 1
          // One slow sample is not a broken panel: keep the last gauges until
          // the failure repeats, which is what distinguishes a busy connection
          // from a host that is actually gone. With no reading yet there is
          // nothing to keep, so the error goes straight through.
          if (s.host !== null && failures.current < 3) return
          ref.current = { ...s, error: res?.error ?? 'unavailable', loading: false }
        }
        tick((n) => n + 1)
      }
      // Chained rather than on a fixed interval: when a link is slow, an
      // interval queues polls faster than they finish, and each queued poll is
      // another exec channel on the same connection the terminal types over.
      // Waiting for one to land before scheduling the next keeps at most one
      // outstanding.
      let timer: ReturnType<typeof setTimeout> | null = null
      const loop = async (): Promise<void> => {
        await poll()
        if (!alive) return
        timer = setTimeout(() => void loop(), 2000)
      }
      void loop()
      return () => {
        alive = false
        if (timer) clearTimeout(timer)
      }
    }

    // Demo random walk.
    const iv = setInterval(() => {
      const s = ref.current
      const cpu = walk(s.cpu, 3, 96, 14)
      const ram = walk(s.ram, 30, 92, 5)
      const disk = walk(s.disk, s.disk - 0.1, 95, 0.3)
      const rx = walk(s.rx || 2_000_000, 200_000, 9_000_000, 2_000_000)
      const tx = walk(s.tx || 600_000, 80_000, 3_000_000, 800_000)
      ref.current = {
        ...s,
        cpu,
        ram,
        disk,
        rx,
        tx,
        cpuHistory: push(s.cpuHistory, cpu),
        ramHistory: push(s.ramHistory, ram),
        diskHistory: push(s.diskHistory, disk),
        rxHistory: push(s.rxHistory, rx),
        txHistory: push(s.txHistory, tx)
      }
      tick((n) => n + 1)
    }, 1000)
    return () => {
      alive = false
      clearInterval(iv)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, real, server.id, interactive])

  return ref.current
}
