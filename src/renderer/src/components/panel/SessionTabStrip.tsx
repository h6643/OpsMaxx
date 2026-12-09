import { useState } from 'react'
import {
  X,
  Copy,
  Pencil,
  ArrowLeftToLine,
  ArrowRightToLine,
  Terminal as TerminalIcon,
  Box,
  Monitor as MonitorIcon,
  HardDrive
} from 'lucide-react'
import { useApp, useWorkspaceTabs } from '../../store/app'
import { ContextMenu, MenuEntry } from '../connections/ContextMenu'
import { TabStrip } from './TabStrip'
import type { Tab } from '../../types'
import { useT } from '../../lib/i18n'
import { clsx } from '../../lib/format'

/**
 * What KIND of thing a tab is talking to.
 *
 * With shells on this machine, servers and desktops sharing one strip, the
 * title stops being enough to tell them apart — "web" could be any of them —
 * and the panel is the only other place that says which. A glyph in the tab
 * answers it without switching to find out.
 */
function TabKindIcon({ tab }: { tab: Tab }): React.JSX.Element {
  const size = 13
  if (tab.kind === 'rdp') return <MonitorIcon size={size} className="tab-kind" />
  if (tab.kind === 'local') return <HardDrive size={size} className="tab-kind" />
  // A shell inside a container is still an SSH tab, but it is not a shell on
  // the host and the strip is the only place that difference is visible.
  if (tab.containerRef) return <Box size={size} className="tab-kind" />
  return <TerminalIcon size={size} className="tab-kind" />
}

/**
 * The session tab strip, rendered in the title bar beside the workspace
 * switcher.
 *
 * Lifted out of WorkspacePanel so that every open session is reachable from
 * the top of the window — the classic "tabs under the title bar" desktop
 * layout — rather than buried inside the connections panel. The panel keeps
 * the per-tab toolbar (terminal/files/monitor) and the panes themselves; this
 * owns the strip, its context menu and the "+" affordances.
 *
 * This component only mounts its strip when there is at least one tab, so a
 * fresh workspace shows the connect-chooser home page without a stray strip.
 */
export function SessionTabStrip(): React.JSX.Element | null {
  const tr = useT()
  // Tabs shown in the bar: this workspace only.
  const tabs = useWorkspaceTabs()
  const activeTabId = useApp((s) => s.activeTabId)
  const setActiveTab = useApp((s) => s.setActiveTab)
  const setActivity = useApp((s) => s.setActivity)
  const activity = useApp((s) => s.activity)
  const closeTab = useApp((s) => s.closeTab)
  const moveTab = useApp((s) => s.moveTab)
  const renameTab = useApp((s) => s.renameTab)
  const duplicateTab = useApp((s) => s.duplicateTab)
  const closeOtherTabs = useApp((s) => s.closeOtherTabs)
  const closeTabsToLeft = useApp((s) => s.closeTabsToLeft)
  const closeTabsToRight = useApp((s) => s.closeTabsToRight)
  const closeAllTabs = useApp((s) => s.closeAllTabs)
  const servers = useApp((s) => s.servers)
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; tabId: string } | null>(null)
  // Which tab the context menu asked to rename. The strip owns the editor.
  const [renaming, setRenaming] = useState<{ id: string; nonce: number } | null>(null)

  // Clicking a tab shows its session. From the connection center that means
  // leaving the directory for the sessions panel — the tab strip is the door
  // between the two, and a click that only changed `activeTabId` would leave
  // the user staring at the list over a terminal they asked for.
  const selectTab = (id: string): void => {
    setActiveTab(id)
    if (activity !== 'connections') setActivity('connections')
  }

  const tabMenuEntries = (tabId: string): MenuEntry[] => {
    const idx = tabs.findIndex((t) => t.id === tabId)
    return [
      {
        label: tr('panel.tabMenu.rename'),
        icon: <Pencil size={14} />,
        // The strip owns the editor; this only asks for it. A nonce, because
        // asking twice for the same tab must be two events.
        onClick: () => setRenaming({ id: tabId, nonce: Date.now() })
      },
      { label: tr('panel.tabMenu.duplicate'), icon: <Copy size={14} />, onClick: () => duplicateTab(tabId) },
      { separator: true, label: '' },
      { label: tr('common.close'), icon: <X size={14} />, onClick: () => closeTab(tabId) },
      {
        label: tr('panel.tabMenu.closeOthers'),
        icon: <X size={14} />,
        disabled: tabs.length < 2,
        onClick: () => closeOtherTabs(tabId)
      },
      {
        label: tr('panel.tabMenu.closeLeft'),
        icon: <ArrowLeftToLine size={14} />,
        disabled: idx <= 0,
        onClick: () => closeTabsToLeft(tabId)
      },
      {
        label: tr('panel.tabMenu.closeRight'),
        icon: <ArrowRightToLine size={14} />,
        disabled: idx === tabs.length - 1,
        onClick: () => closeTabsToRight(tabId)
      },
      { separator: true, label: '' },
      { label: tr('panel.tabMenu.closeAll'), icon: <X size={14} />, danger: true, onClick: () => closeAllTabs() }
    ]
  }

  return (
    <>
      {/* With no open sessions there is nothing to switch between and the
          connect-chooser home page is already on screen; the strip only earns
          its row once a session is open. */}
      {tabs.length > 0 && (
        <div className="titlebar-tabs">
          <TabStrip
            label={tr('panel.tabs.sessionTabs')}
            items={tabs.map((t) => {
              const srv =
                t.kind === 'ssh' || t.kind === 'rdp'
                  ? servers.find((s) => s.id === t.serverId)
                  : undefined
              return {
                id: t.id,
                title: t.title,
                // The kind, at a glance. With local shells, servers and desktops
                // in one strip the name alone stops being enough: "web" could be
                // any of the three, and the icon is the only thing that says
                // which without reading the panel.
                icon: <TabKindIcon tab={t} />,
                status: srv ? <span className={clsx('status-dot', srv.status)} /> : undefined,
                // The full name plus what it is connected to, because the title
                // itself is ellipsised at 220px and a truncated hostname is the
                // one thing a user hovers a tab to find out.
                tooltip: srv ? tr('panel.tabs.tooltip', { title: t.title, server: srv.name }) : t.title
              }
            })}
            activeId={activeTabId}
            onSelect={selectTab}
            onClose={closeTab}
            onReorder={moveTab}
            onContextMenu={(tabId, x, y) => setTabMenu({ x, y, tabId })}
            onRename={renameTab}
            renameRequest={renaming ?? undefined}
          />
        </div>
      )}

      {tabMenu && (
        <ContextMenu
          x={tabMenu.x}
          y={tabMenu.y}
          entries={tabMenuEntries(tabMenu.tabId)}
          onClose={() => setTabMenu(null)}
        />
      )}
    </>
  )
}
