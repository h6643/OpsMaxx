// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { MonitorView } from '../src/renderer/src/components/panel/MonitorView'
import { LOCAL_ID, LOCAL_NAME } from '../src/shared/execTarget'
import type { Server } from '../src/renderer/src/types'

/**
 * The Monitor tab's network read.
 *
 * IPv4/IPv6 interfaces, resolvers, filesystems and listening sockets are all
 * gone. The only network monitor left is the upload/download throughput tile,
 * and nothing here should reach for the on-demand host reads those cards used.
 *
 * Everything the panel shows comes from the one `metrics.sample` stub below:
 * the fixture's own `kernel` is what the System information card prints, so a
 * kernel string in an assertion is the fixture talking, not this machine.
 */

/** The transient stand-in WorkspacePanel builds. Never persisted. */
const localHost = {
  id: LOCAL_ID,
  workspaceId: '',
  folderId: null,
  name: LOCAL_NAME,
  host: 'localhost',
  port: 0,
  username: '',
  auth: 'key',
  status: 'online',
  tags: [],
  favorite: false,
  os: 'linux',
  route: [],
  vpnProfileId: null,
  demo: false
} as unknown as Server

const server = { ...localHost, id: 's1', name: 'web-1', host: 'web-1.internal', port: 22 } as Server

interface Bridge {
  network: ReturnType<typeof vi.fn>
  listeningPorts: ReturnType<typeof vi.fn>
  sample: ReturnType<typeof vi.fn>
}

function bridge({
  ok = true,
  mounts = []
}: {
  ok?: boolean
  mounts?: unknown[]
} = {}): Bridge {
  const network = vi.fn(async () => ({
    interfaces: [
      {
        name: 'en0',
        addresses: [{ family: 'ipv4', address: '192.168.1.5', prefix: 24 }]
      }
    ],
    dns: ['1.1.1.1'],
    dnsSource: 'resolv.conf'
  }))
  const listeningPorts = vi.fn(async () => ({
    ports: [{ port: 5177, proto: 'tcp', address: '127.0.0.1', process: 'OpsMaxx' }],
    partialOwners: false
  }))
  const sample = vi.fn(async () =>
    ok
      ? {
          ok: true,
          data: {
            cpu: 12, cpuCores: null, memPct: 44, memUsed: 8e9, memTotal: 18e9,
            memAvailable: 10e9, memFree: 4e9, memCache: null,
            diskPct: 40, diskUsed: 18e9, diskTotal: 45e9, inodePct: 0.1, mounts,
            load1: 1.2, netRx: 1e9, netTx: 5e8, uptime: 3600,
            hostname: 'this-mac', kernel: '5.15.0-generic', cores: 12,
            services: null, listeners: null, listenerSource: null
          }
        }
      : { ok: false, error: 'the collector did not run' }
  )
  stubBridge({ fleet: { network, listeningPorts }, metrics: { sample } })
  return { network, listeningPorts, sample }
}

describe('the Monitor tab network read', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('does not read interfaces, resolvers, or listening ports', async () => {
    const { network, listeningPorts } = bridge()
    render(<MonitorView server={localHost} visible={true} />)
    expect(await screen.findByText('Download')).toBeTruthy()
    expect(network).not.toHaveBeenCalled()
    expect(listeningPorts).not.toHaveBeenCalled()
    expect(screen.queryByText(/192\.168\.1\.5/)).toBeNull()
    expect(screen.queryByText(/1\.1\.1\.1/)).toBeNull()
    expect(screen.queryByText('Listening ports')).toBeNull()
  })

  it('keeps the upload and download throughput tile', async () => {
    bridge()
    render(<MonitorView server={localHost} visible={true} />)
    expect(await screen.findByText('Download')).toBeTruthy()
    expect(await screen.findByText('Upload')).toBeTruthy()
  })

  it('moves CPU and memory details into their metric cards', async () => {
    bridge()
    render(<MonitorView server={localHost} visible={true} />)

    const cpu = await screen.findByText('CPU cores')
    const memory = await screen.findByText('Used memory')
    expect(cpu.closest('.metric-card')?.textContent).toContain('CPU')
    expect(memory.closest('.metric-card')?.textContent).toContain('Memory')

    const system = screen.getByText('System information').closest('.card')
    // The fixture's own kernel, so a reader can see the card is showing the
    // stubbed sample rather than anything about the machine running the test.
    expect(system?.textContent).toContain('5.15.0-generic')
    // Disk left this card for the Disks panel below: one sample cannot say
    // which filesystem a total belongs to, and the per-mount cards can.
    expect(system?.textContent).not.toContain('Disk')
    expect(system?.textContent).not.toContain('CPU cores')
    expect(system?.textContent).not.toContain('Used memory')
  })

  it('does not render a filesystems card', async () => {
    bridge({
      mounts: [{ mount: '/data', device: '/dev/sdb1', usedKb: 90_000_000, totalKb: 100_000_000, usedPercent: 90 }]
    })
    render(<MonitorView server={localHost} visible={true} />)
    expect(await screen.findByText('Download')).toBeTruthy()
    expect(screen.queryByText('Filesystems')).toBeNull()
    // The mount still renders, but inside the Disks panel that replaced the
    // Filesystems card: once as a card head and once as a row of the table.
    expect(screen.getAllByText('/data')).toHaveLength(2)
  })

  it('does not claim this machine is polled over SSH', async () => {
    bridge()
    render(<MonitorView server={localHost} visible={true} />)
    expect(await screen.findByText('Download')).toBeTruthy()
    // The `live · polling every 2s …` footnote went with the `live` chip, so the
    // panel says nothing about how it reached this machine at all.
    expect(screen.queryByText(/polling every 2s/)).toBeNull()
    expect(screen.queryByText(/over SSH/)).toBeNull()
  })

  it('shows unavailable when the metrics poll fails', async () => {
    bridge({ ok: false })
    render(<MonitorView server={localHost} visible={true} />)
    expect(await screen.findByText('Metrics unavailable')).toBeTruthy()
    expect(screen.queryByText('Listening ports')).toBeNull()
  })

  it('makes no polling claim for a server either', async () => {
    // The footnote is gone on both sides, so a remote host is described as
    // polled over SSH no more than a local one is described as polled at all.
    bridge()
    render(<MonitorView server={server} visible={true} />)
    expect(await screen.findByText('Download')).toBeTruthy()
    expect(screen.queryByText(/over SSH/)).toBeNull()
    expect(screen.queryByText(/polling every 2s/)).toBeNull()
  })
})
