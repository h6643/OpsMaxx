import { create } from 'zustand'
import { useApp } from './app'
import { type ModuleId } from '../../../shared/modules'
import type { LogPriority } from '../../../shared/logtail'
import type { MessageKey } from '../../../shared/i18n'

// Which page of AI & MCP, and which page of Settings, is open. Both used to be
// local `useState` inside their panel, which meant nothing outside the panel
// could point at anything inside it.

export type AiSection = 'overview' | 'agents' | 'groups' | 'sessions' | 'approvals' | 'audit' | 'security'

export const AI_SECTION_LABEL_KEYS: Record<AiSection, MessageKey> = {
  overview: 'nav.ai.overview',
  agents: 'nav.ai.agents',
  groups: 'nav.ai.groups',
  sessions: 'nav.ai.sessions',
  approvals: 'nav.ai.approvals',
  audit: 'nav.ai.audit',
  security: 'nav.ai.security'
}

export const AI_SECTIONS = Object.keys(AI_SECTION_LABEL_KEYS) as AiSection[]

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
  aiSection: AiSection
  aiGroupId: string | null
  aiSessionId: string | null
  settingsSection: SettingsSection
  monitorTab: MonitorTab
  logTailJump: LogTailJumpRequest | null
  setAiSection: (s: AiSection) => void
  setSettingsSection: (s: SettingsSection) => void
  setMonitorTab: (t: MonitorTab) => void
  clearAiGroup: () => void
  clearAiSession: () => void
}

export const useNav = create<NavState>((set) => ({
  aiSection: 'overview',
  aiGroupId: null,
  aiSessionId: null,
  settingsSection: 'appearance',
  monitorTab: 'overview',
  logTailJump: null,
  setAiSection: (s) => set({ aiSection: s, aiGroupId: null }),
  setSettingsSection: (s) => set({ settingsSection: s }),
  setMonitorTab: (t) => set({ monitorTab: t }),
  clearAiGroup: () => set({ aiGroupId: null }),
  clearAiSession: () => set({ aiSessionId: null })
}))

/** Open a page of AI & MCP, optionally on a particular access group. */
export function openAi(section: AiSection, groupId?: string | null): void {
  useNav.setState({ aiSection: section, aiGroupId: groupId ?? null })
  useApp.getState().setActivity('ai')
}

/** Open Active Sessions on one agent session: its group and mode live there. */
export function openAiSession(sessionId: string): void {
  useNav.setState({ aiSection: 'sessions', aiGroupId: null, aiSessionId: sessionId })
  useApp.getState().setActivity('ai')
}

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
