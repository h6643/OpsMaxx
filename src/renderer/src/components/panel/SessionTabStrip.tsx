import { useState } from 'react'
import { X, Plus } from 'lucide-react'
import { useApp, useWorkspaceTabs } from '../../store/app'
import { ContextMenu, MenuEntry } from '../connections/ContextMenu'
import { TabStrip } from './TabStrip'
import { TabKindIcon } from './TabKindIcon'
import { groupKeyOf, groupTabs, type TabGroup } from '../../lib/tabGroups'
import { useT } from '../../lib/i18n'
import { clsx } from '../../lib/format'

/**
 * The session strip, rendered in the title bar.
 *
 * One entry per SERVER (or per local shell): a second terminal on the same host
 * belongs under that host, not beside it. The terminals themselves are listed
 * in the terminal column's own strip, where opening, closing and renaming one
 * is a per-terminal act. `lib/tabGroups` derives the entries from the store's
 * session-per-tab model, so nothing below here changes how a session lives.
 */
export function SessionTabStrip(): React.JSX.Element | null {
  const tr = useT()
  // Sessions shown in the bar: this workspace only.
  const tabs = useWorkspaceTabs()
  const activeTabId = useApp((s) => s.activeTabId)
  const setActivity = useApp((s) => s.setActivity)
  const activity = useApp((s) => s.activity)
  const selectGroup = useApp((s) => s.selectGroup)
  const closeGroup = useApp((s) => s.closeGroup)
  const moveGroup = useApp((s) => s.moveGroup)
  const newSession = useApp((s) => s.newSession)
  const openLocalById = useApp((s) => s.openLocalById)
  const servers = useApp((s) => s.servers)
  const localShells = useApp((s) => s.localShells)
  const closedShells = useApp((s) => s.closedShells)
  const [groupMenu, setGroupMenu] = useState<{ x: number; y: number; key: string } | null>(null)

  const groups = groupTabs(tabs)
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null
  const activeKey = activeTab ? groupKeyOf(activeTab) : null
  /** Terminals still running in an entry — documents-only tabs are not counted. */
  const liveShells = (g: TabGroup): number => g.tabs.filter((t) => !closedShells[t.id]).length

  /** The host's name, not the session's: renaming a terminal renames nothing. */
  const labelOf = (g: TabGroup): string => {
    const lead = g.tabs[0]
    if (lead.kind === 'local') {
      return localShells.find((s) => s.id === lead.shellId)?.label ?? g.baseLabel
    }
    return servers.find((s) => s.id === lead.serverId)?.name ?? g.baseLabel
  }

  const serverOf = (g: TabGroup) => {
    const lead = g.tabs[0]
    return lead.kind === 'local' ? undefined : servers.find((s) => s.id === lead.serverId)
  }

  /** Whether "new terminal" can do anything for this entry. */
  const canAdd = (g: TabGroup): boolean => {
    const lead = g.tabs[0]
    if (lead.kind === 'local') return localShells.some((s) => s.id === lead.shellId)
    const server = serverOf(g)
    return !!server && server.sftpOnly !== true && server.rdpOnly !== true
  }

  const addTerminal = (g: TabGroup): void => {
    const lead = g.tabs[0]
    if (lead.kind === 'local') openLocalById(lead.shellId, lead.cwd)
    else if (lead.kind === 'ssh') newSession(lead.serverId)
  }

  // Clicking an entry shows the session last used there. From the connection
  // center that means leaving the directory for the sessions panel — the strip
  // is the door between the two, and a click that only changed `activeTabId`
  // would leave the user staring at the list over a terminal they asked for.
  const selectEntry = (key: string): void => {
    selectGroup(key)
    if (activity !== 'connections') setActivity('connections')
  }

  const groupMenuEntries = (group: TabGroup): MenuEntry[] => {
    const entries: MenuEntry[] = []
    const live = liveShells(group)
    if (canAdd(group)) {
      entries.push({
        label: tr('panel.groupMenu.newSession'),
        icon: <Plus size={14} />,
        onClick: () => addTerminal(group)
      })
      if (live > 0) entries.push({ separator: true, label: '' })
    }
    // Nothing to end when only documents are left; an item that would close
    // zero terminals is a promise the menu cannot keep.
    if (live > 0) {
      entries.push({
        label: tr('panel.groupMenu.closeAll', { count: live, name: labelOf(group) }),
        icon: <X size={14} />,
        // Says what the count means. Without it, "Close all" on a host with one
        // terminal and one with five read identically.
        detail: tr('panel.groupMenu.closeAllDetail', { name: labelOf(group) }),
        onClick: () => closeGroup(group.key)
      })
    }
    return entries
  }

  const openGroup = groupMenu ? (groups.find((g) => g.key === groupMenu.key) ?? null) : null

  return (
    <>
      {/* With no open sessions there is nothing to switch between and the
          connect-chooser home page is already on screen; the strip only earns
          its row once a session is open. */}
      {tabs.length > 0 && (
        <div className="titlebar-tabs">
          <TabStrip
            label={tr('panel.tabs.targetTabs')}
            items={groups.map((g) => {
              const srv = serverOf(g)
              return {
                id: g.key,
                title: labelOf(g),
                icon: <TabKindIcon tab={g.tabs[0]} />,
                status: srv ? <span className={clsx('status-dot', srv.status)} /> : undefined,
                // The full name plus how many terminals are open under it: the
                // title itself is ellipsised, and "why did my second shell not
                // make a new tab" is answered by this line. Documents-only
                // entries have no shells to count.
                tooltip:
                  liveShells(g) > 1
                    ? tr('panel.tabs.groupTooltip', { title: labelOf(g), count: liveShells(g) })
                    : labelOf(g)
              }
            })}
            activeId={activeKey}
            onSelect={selectEntry}
            // A single live terminal closes with its ×. For a host with several
            // terminals open — or with files kept beside one — ending terminals
            // belongs behind the menu item that says how many, not under a 13px
            // glyph.
            onClose={closeGroup}
            canClose={(key) => {
              const g = groups.find((x) => x.key === key)
              return !!g && g.tabs.length === 1 && liveShells(g) === 1
            }}
            onReorder={moveGroup}
            onContextMenu={(key, x, y) => setGroupMenu({ x, y, key })}
          />
        </div>
      )}

      {groupMenu && openGroup && (
        <ContextMenu
          x={groupMenu.x}
          y={groupMenu.y}
          entries={groupMenuEntries(openGroup)}
          ariaLabel={labelOf(openGroup)}
          onClose={() => setGroupMenu(null)}
        />
      )}
    </>
  )
}
