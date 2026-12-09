import { Cpu, MemoryStick, HardDrive, ArrowDown, ArrowUp, Loader2, AlertTriangle } from 'lucide-react'
import { useServerMetrics } from '../../hooks/useServerMetrics'
import { Sparkline } from '../common/Sparkline'
import { rate, bytes, clsx } from '../../lib/format'
import { useFleet } from '../../store/fleet'
import { LOCAL_ID } from '../../../../shared/execTarget'
import type { Server } from '../../types'
import { t as tr, useT } from '../../lib/i18n'

function level(v: number): string {
  return v > 85 ? 'danger' : v > 65 ? 'warn' : 'ok'
}

function uptimeLabel(sec: number): string {
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  return tr('panel.monitor.uptime', { d, h, m })
}

const short = (v: string): string => v.replace(/iB/g, 'B')

/** The df column is KiB; bytes() is the one formatter every other panel uses.
 *  "3.7 TiB" → "3.7 T", matching the units the host tools print. */
const kb = (n: number): string => bytes(n * 1024).replace('iB', '')

export function MonitorView({
  server,
  visible = true
}: {
  server: Server
  // The pane stays mounted once opened, so polling must follow visibility or
  // it keeps sampling over the shell's SSH connection in the background.
  visible?: boolean
}): React.JSX.Element {
  const t = useT()
  // One host the user navigated to, so it may prompt. See the hook.
  const m = useServerMetrics(server, visible && server.status !== 'offline', true)
  const real = server.demo === false
  const local = server.id === LOCAL_ID
  const mounts = m.host?.mounts ?? []

  const totalKb = mounts.reduce((sum, d) => sum + d.totalKb, 0)
  const usedKb = mounts.reduce((sum, d) => sum + d.usedKb, 0)

  // The distribution the host reported about itself, from the hourly facts
  // sweep. Absent until that has run at least once, which is why it falls back
  // to the stored `os` rather than blanking the row.
  const facts = useFleet((st) => st.facts[server.id]?.facts ?? null)
  const distro =
    facts?.prettyName ??
    (facts?.distroId
      ? `${facts.distroId}${facts.distroVersion ? ` ${facts.distroVersion}` : ''}`
      : null)

  const cpuDetails: [string, string][] = [
    [t('panel.monitor.info.cores'), t('panel.monitor.vcpu', { count: m.host?.cores ?? 8 })]
  ]

  const memDetails: [string, string][] = m.host
    ? [
        [t('panel.monitor.info.memory'), bytes(m.host.memTotal)],
        // "not measured" rather than a percentage nobody took. memUsed is
        // still printed: it is what /proc/meminfo gave, and it is zero for the
        // same honest reason the percentage is absent.
        [
          // `MemTotal - MemAvailable`, which is what modern `free` calls used.
          t('panel.monitor.info.usedMemory'),
          `${bytes(m.host.memUsed)}${m.host.memPct === null ? '' : ` (${m.host.memPct.toFixed(0)}%)`}`
        ],
        // The columns beside it, so the headline is attributable. htop's Mem
        // bar excludes reclaimable cache and `free` counts it as available, so
        // the two differ by roughly the page cache — a difference nobody can
        // account for unless the parts are on screen.
        ...(m.host.memAvailable === null
          ? []
          : ([[t('panel.monitor.info.availableMemory'), bytes(m.host.memAvailable)]] as [string, string][])),
        ...(m.host.memCache === null
          ? []
          : ([[t('panel.monitor.info.cache'), bytes(m.host.memCache)]] as [string, string][]))
      ]
    : [[t('panel.monitor.info.memory'), '16 GB']]

  const info: [string, string][] = m.host
    ? [
        [t('panel.monitor.info.hostname'), m.host.hostname],
        // The DETECTED distribution, not the `os` field somebody typed when
        // they added the server. hostFacts has parsed /etc/os-release into
        // prettyName/distroId/distroVersion since it existed, and the
        // inventory panel already shows it — this panel was the one still
        // saying "Linux" at a person who wanted "Ubuntu 24.04".
        [t('panel.monitor.info.os'), distro ?? server.os],
        [t('panel.monitor.info.kernel'), m.host.kernel],
        [t('panel.monitor.info.uptime'), uptimeLabel(m.host.uptime)],
        [t('panel.monitor.info.disk'), bytes(m.host.diskTotal)],
        [
          // Says WHICH filesystem. The headline has always been the root one —
          // every stored sample means that — and on a host whose data volume
          // is the full one, an unlabelled "57%" reads as the whole machine.
          t('panel.monitor.info.usedDisk', { root: m.host.diskRoot ?? '/' }),
          `${bytes(m.host.diskUsed)}${m.host.diskPct === null ? '' : ` (${m.host.diskPct.toFixed(0)}%)`}`
        ],
        [t('panel.monitor.info.serverIp'), server.host]
      ]
    : [
        [t('panel.monitor.info.hostname'), server.name.toLowerCase().replace(/\s+/g, '-')],
        [t('panel.monitor.info.os'), server.os],
        [t('panel.monitor.info.kernel'), '6.5.0-generic'],
        [t('panel.monitor.info.uptime'), '—'],
        [t('panel.monitor.info.disk'), '320 GB SSD'],
        [t('panel.monitor.info.publicIp'), server.host],
        [t('panel.monitor.info.privateIp'), '—'],
        [t('panel.monitor.info.latency'), '—']
      ]

  const Metric = ({
    label,
    icon,
    value,
    history,
    cores,
    details
  }: {
    label: string
    icon: React.ReactNode
    value: number
    history: number[]
    /** Per-core percentages, for the CPU card only. */
    cores?: number[] | null
    /** Secondary host facts that belong to this metric. */
    details?: [string, string][]
  }): React.JSX.Element => (
    <div className="metric-card">
      <div className="m-head">
        <span className="row">
          {icon} {label}
        </span>
      </div>
      <div className="m-value">
        {value.toFixed(0)}
        <small>%</small>
      </div>
      <div className={clsx('bar', level(value))}>
        <span style={{ width: `${value}%` }} />
      </div>
      <Sparkline data={history} max={100} height={40} color={`var(--${level(value)})`} />
      {details !== undefined && details.length > 0 && (
        <div className="col" style={{ gap: 3 }}>
          {details.map(([k, v]) => (
            <div
              className="row"
              key={k}
              style={{ justifyContent: 'space-between', gap: 'var(--sp-3)' }}
            >
              <span className="faint" style={{ fontSize: 11 }}>
                {k}
              </span>
              <span className="mono" style={{ fontSize: 11, textAlign: 'right' }}>
                {v}
              </span>
            </div>
          ))}
        </div>
      )}
      {/* Per core, under the aggregate that names the card.
          One core pinned at 88% on an eight-core box is 11% of the machine.
          The headline says 11 and is right; without these ticks a person
          watching htop sees the 88 and concludes the headline is broken. Both
          numbers are true and they answer different questions. */}
      {cores !== undefined && cores !== null && cores.length > 1 && (
        <div className="row" style={{ gap: 2, marginTop: 6 }} title={cores.map((c, i) => `cpu${i}: ${c.toFixed(0)}%`).join('\n')}>
          {cores.map((c, i) => (
            <span
              key={i}
              className={clsx('core-tick', level(c))}
              style={{ height: `${Math.max(2, Math.round(c / 8) + 2)}px` }}
            />
          ))}
        </div>
      )}
    </div>
  )

  if (real && m.loading) {
    return (
      <div className="content">
        <div className="empty" style={{ height: 260 }}>
          <Loader2 size={22} className="spin" />
          <p>
            {local
              ? t('panel.monitor.collectingLocal')
              : t('panel.monitor.collecting', { host: server.host })}
          </p>
        </div>
      </div>
    )
  }

  if (real && m.error) {
    return (
      <div className="content">
        <div className="empty" style={{ height: 260 }}>
          <div className="empty-icon" style={{ color: 'var(--danger)' }}>
            <AlertTriangle size={22} />
          </div>
          <h3>{t('panel.monitor.unavailable')}</h3>
          <p className="mono">{m.error}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="content">
      {real && (
        <div className="row" style={{ marginBottom: 12 }}>
          <span className="chip ok">{t('panel.monitor.live')}</span>
          <span className="muted" style={{ fontSize: 12 }}>
            {/* This machine is not reached over SSH, and saying so would be a
                small lie in the one place the panel explains itself. */}
            {local ? t('panel.monitor.pollingLocal') : t('panel.monitor.pollingSsh')}
          </span>
        </div>
      )}

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="sidebar-title" style={{ marginBottom: 12 }}>
          {t('panel.monitor.systemInfo')}
        </div>
        <div className="info-grid">
          {info.map(([k, v]) => (
            <div className="info-item" key={k}>
              <span className="k">{k}</span>
              <span className="v selectable">{v}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="monitor" style={{ marginBottom: 16 }}>
        <Metric
            label={t('panel.monitorStrip.cpu')}
            icon={<Cpu size={13} />}
            value={m.cpu}
            history={m.cpuHistory}
            cores={m.host?.cpuCores ?? null}
            details={cpuDetails}
          />
        <Metric
          label={t('panel.monitorStrip.memory')}
          icon={<MemoryStick size={13} />}
          value={m.ram}
          history={m.ramHistory}
          details={memDetails}
        />
        <div className="metric-card">
          <div className="m-head">
            <span>{t('panel.monitor.network')}</span>
          </div>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div className="col" style={{ gap: 2 }}>
              <span className="muted" style={{ fontSize: 11 }}>
                <ArrowDown size={11} /> {t('panel.monitor.download')}
              </span>
              <b className="mono">{rate(m.rx)}</b>
            </div>
            <div className="col" style={{ gap: 2 }}>
              <span className="muted" style={{ fontSize: 11 }}>
                <ArrowUp size={11} /> {t('panel.monitor.upload')}
              </span>
              <b className="mono">{rate(m.tx)}</b>
            </div>
          </div>
          <Sparkline data={m.rxHistory} color="var(--info)" height={40} />
        </div>
      </div>

      {/* Disk panel: one card per real filesystem with its device IO rate. */}
      <div className="disk-panel">
        <div className="disk-head">
          <HardDrive size={14} />
          <b>{t('panel.diskPanel.title')}</b>
          <span className="spacer" />
          <span className="chip mono">
            {kb(usedKb)} / {kb(totalKb)}
          </span>
        </div>

        {mounts.length === 0 ? (
          <div className="empty" style={{ height: 120 }}>
            <p>{t('panel.monitor.unavailable')}</p>
          </div>
        ) : (
          <>
            <div className="disk-cards">
              {mounts.map((d) => {
                // diskstats names partitions (sda1); df prints /dev/sda1. Match
                // by basename, then fall back to the full device path for hosts
                // whose device column is already a bare name.
                const dev = d.device.split('/').pop() ?? d.device
                const io = m.diskRates[dev] ?? m.diskRates[d.device] ?? { read: 0, write: 0 }
                return (
                  <div className="disk-card" key={d.mount}>
                    <div className="disk-card-head">
                      <span className="status-dot ok" />
                      <span className="mono">{d.mount}</span>
                      <span className="spacer" />
                      <span className="faint">{t('panel.diskPanel.type')}</span>
                      <span className="chip mono">{d.type}</span>
                    </div>
                    <div className="disk-card-body">
                      <div className="disk-use" title={`${d.usedPercent}%`}>
                        <span style={{ height: `${Math.min(100, Math.max(0, d.usedPercent))}%` }} />
                      </div>
                      <div className="disk-rates">
                        <div className="disk-rate">
                          <span className="faint">{t('panel.diskPanel.readSpeed')}</span>
                          <b className="mono">{short(rate(io.read))}</b>
                        </div>
                        <div className="disk-rate">
                          <span className="faint">{t('panel.diskPanel.writeSpeed')}</span>
                          <b className="mono">{short(rate(io.write))}</b>
                        </div>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>

            <table className="disk-table">
              <thead>
                <tr>
                  <th>{t('panel.diskPanel.mountPoint')}</th>
                  <th>{t('panel.diskPanel.size')}</th>
                  <th>{t('panel.diskPanel.available')}</th>
                  <th>{t('panel.diskPanel.used')}</th>
                </tr>
              </thead>
              <tbody>
                {mounts.map((d) => (
                  <tr key={d.mount}>
                    <td>
                      <span className={clsx('chip mono', d.usedPercent > 85 && 'danger')}>{d.mount}</span>
                    </td>
                    <td className="mono">{kb(d.totalKb)}</td>
                    <td className="mono">{kb(Math.max(0, d.totalKb - d.usedKb))}</td>
                    <td>
                      <span className={clsx('chip mono', d.usedPercent > 85 ? 'danger' : d.usedPercent > 65 ? 'warn' : '')}>
                        {d.usedPercent}%
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </div>
  )
}
