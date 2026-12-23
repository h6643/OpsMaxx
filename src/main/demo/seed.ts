import { loadData, saveData } from '../services/store'
import { wsLockSet } from '../services/wslock'
import {
  DEMO_PASSWORD,
  GROUP_NAMES,
  SERVERS,
  WORKSPACES,
  WS_ACME,
  WS_GLOBEX,
  type DemoServer
} from './fixtures'

/**
 * Fill an empty demo profile, through the same service functions the app
 * uses, so nothing here re-implements a file format: the data blob is saved
 * by the store, the lock by wslock, the vault by the vault, and every audit
 * row goes through recordAudit so the hash chain and its head are genuine.
 *
 * Only ever called on a fresh profile. `npm run demo` wipes it first.
 */
export async function seedDemoProfile(): Promise<void> {
  if (loadData() !== null) return

  const groups = (['db', 'prod', 'jump', 'staging'] as const).map((g) => ({
    id: `mg-demo-${g}`,
    workspaceId: WS_ACME,
    name: GROUP_NAMES[g],
    collapsed: false,
    serverIds: SERVERS.filter((x) => x.group === g).map((x) => x.id)
  }))
  const folders = (['db', 'prod', 'jump', 'staging'] as const).map((g) => ({
    id: `fld-demo-${g}`,
    workspaceId: WS_ACME,
    name: GROUP_NAMES[g],
    parentId: null,
    kind: 'server'
  }))
  const server = (x: DemoServer): Record<string, unknown> => ({
    id: x.id,
    workspaceId: WS_ACME,
    folderId: `fld-demo-${x.group}`,
    name: x.name,
    host: x.host,
    port: 22,
    username: x.user,
    auth: 'agent',
    status: 'online',
    tags: [x.group === 'prod' ? 'production' : x.group],
    favorite: x.name === 'api-01' || x.name === 'pg-primary',
    os: x.os,
    route: [],
    vpnProfileId: null,
    // `demo: false` is what makes these real servers to the renderer: the
    // terminal, SFTP and metrics then take their real paths, and those paths
    // reach the demo only through ssh.ts's connector.
    demo: false
  })

  saveData({
    version: 2,
    theme: 'opsmaxx',
    themeRevision: 1,
    workspaces: WORKSPACES,
    activeWorkspaceId: WS_ACME,
    monitorGroups: groups,
    folders,
    servers: SERVERS.map(server),
    vpns: [],
    tunnels: [],
    databases: [
      {
        id: 'db-demo-orders',
        workspaceId: WS_ACME,
        name: 'orders (primary)',
        kind: 'postgres',
        host: '10.20.0.11',
        port: 5432,
        username: 'app_readonly',
        database: 'orders',
        ssl: true,
        uri: false,
        folderId: null,
        sshServerId: null,
        vpnProfileId: null
      }
    ],
    settings: {
      // A fresh profile has never been backed up, so the status bar would warn
      // about it in every shot; this one says it was, a minute ago.
      backupDirty: false,
      lastBackupAt: new Date(Date.now() - 60_000).toISOString(),
      lastBackupTo: '~/Backups/opsmaxx-acme.opsmaxx-backup',
      modules: {
        docker: true,
        kubernetes: true,
        posture: true,
        drift: true,
        inventory: true,
        capacity: true,
        fleetSearch: true
      }
    },
    tabs: [],
    activeTabId: null,
    panes: [],
    recentServerIds: ['srv-demo-api1', 'srv-demo-pg1']
  })

  await wsLockSet(WS_GLOBEX, DEMO_PASSWORD)
}
