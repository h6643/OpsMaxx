import { create } from 'zustand'
import { useApp } from './app'
import { type ModuleId } from '../../../shared/modules'
import type { LogPriority } from '../../../shared/logtail'
import type { MessageKey } from '../../../shared/i18n'

// Which page of Settings is open. It used to be local `useState` inside the
// panel, which meant nothing outside the panel could point at anything inside
// it.

export type SettingsSection =
  | 'appearance'
  | 'terminal'
  | 'connections'
  | 'ssh'
  | 'security'
  | 'sftp'
  | 'monitoring'
  | 'modules'
  | 'editor'
  | 'shortcuts'
  | 'backup'
  | 'notifications'
  | 'advanced'

export const SETTINGS_SECTION_LABEL_KEYS: Record<SettingsSection, MessageKey> = {
  appearance: 'nav.settings.appearance',
  terminal: 'nav.settings.terminal',
  connections: 'nav.settings.connections',
  ssh: 'nav.settings.ssh',
  security: 'nav.settings.security',
  sftp: 'nav.settings.sftp',
  monitoring: 'nav.settings.monitoring',
  modules: 'nav.settings.modules',
  editor: 'nav.settings.editor',
  shortcuts: 'nav.settings.shortcuts',
  backup: 'nav.settings.backup',
  notifications: 'nav.settings.notifications',
  advanced: 'nav.settings.advanced'
}

export const SETTINGS_SECTIONS = Object.keys(SETTINGS_SECTION_LABEL_KEYS) as SettingsSection[]

/** Which panel of the Fleet Monitor is showing. */
export type MonitorTab = 'overview' | 'alerts' | ModuleId

export interface LogTailJumpRequest {
  kind: 'unit' | 'file' | 'container'
  target: string
  serverId: string
  nonce: number
  priority?: LogPriority
  since?: string
}

let jumpSeq = 0
const nextNonce = (): number => (jumpSeq += 1)

interface NavState {
  settingsSection: SettingsSection
  monitorTab: MonitorTab
  logTailJump: LogTailJumpRequest | null
  setSettingsSection: (s: SettingsSection) => void
  setMonitorTab: (t: MonitorTab) => void
}

export const useNav = create<NavState>((set) => ({
  settingsSection: 'appearance',
  monitorTab: 'overview',
  logTailJump: null,
  setSettingsSection: (s) => set({ settingsSection: s }),
  setMonitorTab: (t) => set({ monitorTab: t })
}))

/** Open the log tail on one unit on one server, and start it. */
export function openLogTail(
  serverId: string,
  target: string,
  kind: LogTailJumpRequest['kind'] = 'unit',
  filters: { priority?: LogPriority; since?: string } = {}
): void {
  useNav.setState({
    monitorTab: 'logTail',
    logTailJump: {
      kind,
      target,
      serverId,
      nonce: nextNonce(),
      ...(kind === 'unit' && filters.priority !== undefined ? { priority: filters.priority } : {}),
      ...(kind === 'unit' && filters.since !== undefined ? { since: filters.since } : {})
    }
  })
  useApp.getState().setActivity('monitor')
}

/** Open the Fleet Monitor on a particular panel. */
export function openMonitor(tab: MonitorTab): void {
  useNav.setState({ monitorTab: tab })
  useApp.getState().setActivity('monitor')
}

/** Open a page of Settings. */
export function openSettings(section: SettingsSection): void {
  useNav.setState({ settingsSection: section })
  useApp.getState().setActivity('settings')
}
