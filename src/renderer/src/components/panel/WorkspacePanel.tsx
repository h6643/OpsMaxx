import { useEffect, useState } from 'react'
import { FolderSharesIndicator } from './LocalMounts'
import {
  X,
  Plus,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Terminal as TerminalIcon,
  FolderOpen,
  File,
  Activity,
  SplitSquareHorizontal,
  SplitSquareVertical,
  Columns3,
  Search,
  Pencil,
  Copy,
  Server as ServerIcon,
  Download,
  Trash2
} from 'lucide-react'
import {
  MAX_PANES,
  splitDirectionOf,
  useApp,
  useWorkspaceServers,
  useWorkspaceTabs
} from '../../store/app'
import type { TabPanes } from '../../store/app'
import { clsx } from '../../lib/format'
import { EmptyState } from '../common/EmptyState'
import { TerminalView } from '../terminal/TerminalView'
import { containerTransport, localTransport, sshTransport } from '../../lib/transport'
import { PaneGrid } from './PaneGrid'
import { MonitorView } from './MonitorView'
import { groupKeyOf } from '../../lib/tabGroups'
import { ContextMenu, type MenuEntry } from '../connections/ContextMenu'
import { TabKindIcon } from './TabKindIcon'
import { LOCAL_ID, LOCAL_NAME } from '../../../../shared/execTarget'
import { rdpSecretId } from '../../../../shared/rdp'
import { SftpView } from './SftpView'
import { EditorView } from './EditorView'
import { UnsavedEditorsDialog } from './UnsavedEditorsDialog'
import { RdpView } from '../rdp/RdpView'
import type { Server, Tab } from '../../types'
import { useT } from '../../lib/i18n'

// A connected session is one layout: files on the left, terminal(s) in the
// centre, monitor on the right. The two side columns live in WorkspacePanel so
// they follow the active tab; this keeps the terminal and its split panes
// mounted for every tab, including the hidden ones.
function TabPane({
  tab,
  server,
  tp,
  active
}: {
  tab: Tab
  server: Server | undefined
  tp: TabPanes | undefined
  active: boolean
}): React.JSX.Element {
  const t = useT()
  const closedShell = useApp((s) => s.closedShells[tab.id] === true)
  const newSession = useApp((s) => s.newSession)
  const openLocalById = useApp((s) => s.openLocalById)

  /**
   * The shell was closed and its files are what kept the tab: there is nothing
   * to connect. This shows only when no buffer is in front (the editor renders
   * instead otherwise), so it offers the way back rather than pretending to be
   * a terminal.
   */
  if (closedShell) {
    return (
      <EmptyState
        icon={<TerminalIcon size={26} />}
        title={t('panel.pane.shellClosedTitle')}
        message={t('panel.pane.shellClosedMessage')}
        action={
          <button
            className="btn primary"
            onClick={() =>
              tab.kind === 'local' ? openLocalById(tab.shellId, tab.cwd) : newSession(tab.serverId)
            }
          >
            {t('panel.tabs.reopenTerminal')}
          </button>
        }
      />
    )
  }

  if (tab.kind === 'local') {
    return (
      <div className="tab-fill">
        <Terminals tab={tab} tp={tp} />
      </div>
    )
  }

  if (!server) {
    return (
      <EmptyState
        icon={<TerminalIcon size={26} />}
        title={t('panel.pane.unavailableTitle')}
        message={t('panel.pane.serverGone')}
      />
    )
  }

  if (tab.kind === 'rdp') {
    return <RdpView server={server} visible={active} />
  }

  if (server.sftpOnly === true) {
    return (
      <div className="tab-fill">
        <SftpView server={server} tabId={tab.id} />
      </div>
    )
  }

  return (
    <div className="tab-fill">
      <Terminals tab={tab} tp={tp} />
    </div>
  )
}
/**
 * This machine, in the shape the monitor pane takes.
 *
 * A module constant rather than a row: it is never written anywhere, and the
 * fields below exist only because `MonitorView` and `useServerMetrics` are
 * typed against `Server`. `demo: false` is what marks it as a real target, and
 * `id` is what the metrics hook matches to send the local marker.
 */
/**
 * What to call the machine this window is running on.
 *
 * `navigator.userAgent` rather than `navigator.platform`, which is deprecated
 * and frozen in several browsers. Electron's renderer is Chromium, so the
 * strings here are the ones it actually produces; anything unrecognised falls
 * through to a name rather than to a guess about which OS it is.
 */
function localPlatformName(): string {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent
  if (/Windows/i.test(ua)) return 'windows'
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macos'
  if (/Linux|X11/i.test(ua)) return 'linux'
  return 'this machine'
}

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
  // THE PLATFORM THIS IS ACTUALLY RUNNING ON.
  //
  // Hardcoded 'linux' until now, which was right by accident on one of the
  // three platforms and a flat lie on the other two: the Monitor tab of a local
  // shell on Windows 11 said "OS: linux" directly above a kernel line reading
  // "Microsoft Windows 11 Pro". Read from the renderer's own navigator rather
  // than asked over IPC, because this object is a module-level constant and a
  // promise cannot be one.
  os: localPlatformName(),
  route: [],
  vpnProfileId: null,
  demo: false
} as unknown as Server

// The terminal half of a tab: its panes, or — for a tab that somehow has none —
// the single-pane rendering this file had before panes existed.
//
// The fallback is unreachable through the store, which mints `panes[tab.id]` in
// every action that creates a tab. It exists so that a tab written straight into
// state (a test, or a future session-restore path) still shows a working
// terminal instead of a blank rectangle; it just cannot be split, and its
// session is keyed by the tab id rather than a pane id.
function Terminals({ tab, tp }: { tab: Tab; tp: TabPanes | undefined }): React.JSX.Element {
  const t = useT()
  const servers = useApp((s) => s.servers)
  const localShells = useApp((s) => s.localShells)
  const setServerStatus = useApp((s) => s.setServerStatus)

  if (tp) return <PaneGrid tabId={tab.id} tp={tp} />

  if (tab.kind === 'local') {
    const shell = localShells.find((sh) => sh.id === tab.shellId)
    if (!shell) {
      return (
        <EmptyState
          icon={<TerminalIcon size={26} />}
          title={t('panel.pane.unavailableTitle')}
          message={t('panel.pane.shellGone')}
        />
      )
    }
    return <TerminalView transport={localTransport(shell, tab.cwd)} tabId={tab.id} />
  }
  // An RDP tab never reaches here — TabPane returns RdpView before rendering
  // any terminal — but the narrowing has to say so, because everything below
  // reads fields that only an SSH tab has.
  if (tab.kind === 'rdp') {
    return (
      <EmptyState
        icon={<TerminalIcon size={26} />}
        title={t('panel.pane.unavailableTitle')}
        message={t('panel.pane.rdpNoTerminal')}
      />
    )
  }
  const server = servers.find((sv) => sv.id === tab.serverId)
  if (!server) {
    return (
      <EmptyState
        icon={<TerminalIcon size={26} />}
        title={t('panel.pane.unavailableTitle')}
        message={t('panel.pane.serverGone')}
      />
    )
  }
  // A demo server has no transport: TerminalView falls through to the
  // simulated shell, which is what `server` is still passed for.
  const transport =
    server.demo === false
      ? tab.containerRef
        ? containerTransport(server, tab.containerRef, setServerStatus, tab.containerSudo === true)
        : sshTransport(server, setServerStatus)
      : undefined
  return <TerminalView transport={transport} server={server} tabId={tab.id} />
}

// Two different empty states wearing one set of words.
//
// It used to say, always: "No open sessions. Select a server from the sidebar
// to open a terminal, or add your first connection to get started." On a fresh
// install the sidebar it points at reads `CONNECTIONS 0`, so the first half of
// the sentence describes an action the reader cannot take — and the headline
// names a session problem when the actual state is "there are no servers".
//
// The other half of the defect is what it did NOT offer. This audience
// overwhelmingly already has a ~/.ssh/config; the tour promotes importing it and
// the command palette advertises it as "Bulk-import servers you already have,
// ProxyJump included". Here it appeared only as an unlabelled download arrow in
// the sidebar header, so the fastest path in was the one nobody could see.
//
// The config is probed rather than assumed. `sshConfig.read()` already
// separates "no such file" from "could not read it", and Import is only made
// the primary action when a file was actually found — promoting it on a machine
// with no config would send a first-run user to a dialog that can only tell
// them there is nothing there.
function NoTabs(): React.JSX.Element {
  const t = useT()
  const setModal = useApp((s) => s.setModal)
  const openServer = useApp((s) => s.openServer)
  const deleteServer = useApp((s) => s.deleteServer)
  const servers = useWorkspaceServers()
  // null while the probe is outstanding: not "no config", which would make the
  // buttons jump once the answer arrives.
  const [config, setConfig] = useState<{ found: boolean; count: number } | null>(null)

  useEffect(() => {
    let live = true
    void window.opsmaxx?.sshConfig?.read().then((r) => {
      if (!live) return
      setConfig(r?.ok ? { found: true, count: r.hosts?.length ?? 0 } : { found: false, count: 0 })
    })
    return () => {
      live = false
    }
  }, [])

  // Launch lands here: pick the machine first, then the three-column session
  // opens. The sidebar is still there, but it is no longer the only door.
  if (servers.length > 0) {
    return (
      <div className="connect-chooser">
        <div className="connect-chooser-head">
          <ServerIcon size={26} />
          <h2>{t('panel.noTabs.noSessionsTitle')}</h2>
          <p>{t('panel.noTabs.noSessionsMessage')}</p>
        </div>
        <div className="connect-chooser-list">
          {servers.map((s) => (
            <div key={s.id} className="connect-choice-row">
              <button
                className="connect-choice"
                onClick={() => openServer(s.id)}
                title={`${s.username}@${s.host}:${s.port}`}
              >
                <span className={clsx('status-dot', s.status)} />
                <span className="connect-choice-name">{s.name}</span>
                <span className="connect-choice-host mono">{s.host}</span>
              </button>
              <button
                className="connect-choice-delete icon-btn"
                title={t('connections.tree.deleteTitle', { name: s.name })}
                aria-label={t('connections.tree.deleteTitle', { name: s.name })}
                onClick={() => {
                  if (
                    !window.confirm(
                      `${t('connections.tree.deleteTitle', { name: s.name })}\n\n${t('connections.tree.deleteBody')}`
                    )
                  ) {
                    return
                  }
                  deleteServer(s.id)
                  void window.opsmaxx?.secrets.delete(s.id)
                  void window.opsmaxx?.secrets.delete(rdpSecretId(s.id))
                }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
        <div className="connect-chooser-actions">
          <button className="btn" onClick={() => setModal('import-ssh')}>
            <Download size={15} /> {t('panel.noTabs.import')}
          </button>
          <button className="btn" onClick={() => setModal('add-server')}>
            <Plus size={15} /> {t('panel.noTabs.addServer')}
          </button>
        </div>
      </div>
    )
  }

  const importFirst = config?.found === true
  return (
    <EmptyState
      icon={<ServerIcon size={26} />}
      title={t('panel.noTabs.noServersTitle')}
      message={
        importFirst
          ? t('panel.noTabs.foundHosts', { count: config.count })
          : t('panel.noTabs.noServersMessage')
      }
      action={
        <div className="row" style={{ gap: 8, justifyContent: 'center' }}>
          <button
            className={clsx('btn', importFirst && 'primary')}
            onClick={() => setModal('import-ssh')}
          >
            <Download size={15} /> {t('panel.noTabs.import')}
          </button>
          <button
            className={clsx('btn', !importFirst && 'primary')}
            onClick={() => setModal('add-server')}
          >
            <Plus size={15} /> {t('panel.noTabs.addServer')}
          </button>
        </div>
      }
    />
  )
}

export function WorkspacePanel(): React.JSX.Element {
  const tr = useT()
  // Tabs shown in the bar: this workspace only.
  const tabs = useWorkspaceTabs()
  // Every tab in every workspace stays mounted, so switching workspace does
  // not tear down a session and kill whatever command is running in it.
  const allTabs = useApp((s) => s.tabs)
  const activeTabId = useApp((s) => s.activeTabId)
  const setActiveTab = useApp((s) => s.setActiveTab)
  const closeTab = useApp((s) => s.closeTab)
  const requestTerminalFind = useApp((s) => s.requestTerminalFind)
  const setTabView = useApp((s) => s.setTabView)
  const setModal = useApp((s) => s.setModal)
  const newSession = useApp((s) => s.newSession)
  const openLocalById = useApp((s) => s.openLocalById)
  const servers = useApp((s) => s.servers)
  const active = tabs.find((t) => t.id === activeTabId) ?? null
  const panes = useApp((s) => s.panes)
  const editorTabs = useApp((s) => s.editorTabs)
  const activeEditorId = useApp((s) => s.activeEditorId)
  const closedShells = useApp((s) => s.closedShells)
  const setActiveEditor = useApp((s) => s.setActiveEditor)
  const closeEditorTab = useApp((s) => s.closeEditorTab)
  const toggleSplit = useApp((s) => s.toggleSplit)
  const splitPane = useApp((s) => s.splitPane)
  // The connected workspace is three columns. Each side column folds from its
  // own header; when folded it leaves a slim rail that reopens it.
  const [filesSidebarOpen, setFilesSidebarOpen] = useState(true)
  const [monitorSidebarOpen, setMonitorSidebarOpen] = useState(true)
  const [filesWidth, setFilesWidth] = useState(320)
  const [monitorWidth, setMonitorWidth] = useState(280)

  const server = active?.kind === 'ssh' ? servers.find((s) => s.id === active.serverId) : undefined
  const filesOnly = server?.sftpOnly === true
  // Editors belong to the SESSION, not to one of its terminals: the Files
  // sidebar serves every shell on the server, so a file opened from one of
  // them is offered from all of them. The strip used to show them only on the
  // tab that opened the file, so clicking a sibling terminal made the files
  // vanish. A buffer still never crosses sessions: switching to another
  // server's terminal must not put this one's files over its shell.
  const sessionTabIds = new Set(
    active
      ? tabs
          .filter((t) => t.workspaceId === active.workspaceId && groupKeyOf(t) === groupKeyOf(active))
          .map((t) => t.id)
      : []
  )
  const tabEditors = active ? editorTabs.filter((e) => sessionTabIds.has(e.tabId)) : []
  /**
   * A tab whose shell was closed shows the buffer it was kept for.
   *
   * `activeEditorId` is workspace-wide; after switching to a documents tab it
   * can name an editor of a different tab, and falling back keeps the reason
   * the tab exists on screen instead of an empty "shell closed" card. The
   * fallback stays on this tab's own buffers: a documents-only tab is kept
   * for ITS files, not for a sibling terminal's.
   */
  const ownEditors = active ? tabEditors.filter((e) => e.tabId === active.id) : []
  const activeEditor =
    tabEditors.find((e) => e.id === activeEditorId) ??
    (active && closedShells[active.id] ? (ownEditors[ownEditors.length - 1] ?? null) : null)
  const duplicateTab = useApp((s) => s.duplicateTab)
  const renameTab = useApp((s) => s.renameTab)

  /**
   * Every live session on the target in front.
   *
   * This is the list the title bar's entry stands for: the strip names the
   * server, this names the shells open on it. Sessions of one target can sit
   * apart in `tabs` (one was opened after another server was), so this filters
   * rather than slicing. Tabs whose shell has been closed are not terminals any
   * more — their files are listed beside this strip, not in it.
   */
  const groupSessions = active
    ? tabs.filter(
        (t) =>
          t.workspaceId === active.workspaceId &&
          groupKeyOf(t) === groupKeyOf(active) &&
          !closedShells[t.id]
      )
    : []

  /** Inline rename of a terminal tab, same rules as the title bar's. */
  const [renaming, setRenaming] = useState<{ id: string; text: string } | null>(null)
  const commitRename = (): void => {
    if (!renaming) return
    renameTab(renaming.id, renaming.text)
    setRenaming(null)
  }
  const [sessionMenu, setSessionMenu] = useState<{ x: number; y: number; id: string } | null>(null)

  // A tab restored on `files` from before the side column existed is moved
  // back to the terminal; the files column is always present now. A files-only
  // account keeps the main Files view: it has no terminal to put beside it, and
  // neither has a tab whose shell was closed and kept for its documents.
  useEffect(() => {
    if (
      active &&
      active.kind !== 'rdp' &&
      !filesOnly &&
      !closedShells[active.id] &&
      active.view === 'files'
    ) {
      setTabView(active.id, 'terminal')
    }
  }, [active?.id, active?.kind, active?.view, filesOnly, closedShells, setTabView])

  const threePane =
    !!active &&
    active.kind !== 'rdp' &&
    !filesOnly &&
    (active.kind === 'local' || !!server)
  /** Drag either side column wider or narrower, within what the window keeps
   *  usable for the terminal between them. */
  const startResize = (side: 'files' | 'monitor') => (e: React.MouseEvent): void => {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = side === 'files' ? filesWidth : monitorWidth
    const move = (ev: MouseEvent): void => {
      if (side === 'files') {
        setFilesWidth(Math.min(560, Math.max(220, startWidth + ev.clientX - startX)))
      } else {
        setMonitorWidth(Math.min(520, Math.max(200, startWidth - (ev.clientX - startX))))
      }
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  // Null while the tab holds a single pane: `TabPanes.direction` always holds a
  // letter, but there is no split to highlight until there are two panes. This
  // is the replacement for reading `tabSplit[id]`, which is gone.
  const activeSplit = splitDirectionOf(panes, active?.id)
  const activePaneCount = active ? panes[active.id]?.panes.length ?? 1 : 1
  const atPaneCap = activePaneCount >= MAX_PANES
  // A new session on whatever the current tab is: another shell on the same
  // server, another shell of the same kind on this machine, or — with no tab
  // at all — the only thing left to offer, which is adding a server.
  const addTab = (): void => {
    if (active?.kind === 'ssh') newSession(active.serverId)
    else if (active?.kind === 'local') openLocalById(active.shellId, active.cwd)
    else setModal('add-server')
  }

  /**
   * A terminal tab's menu: the per-session actions that used to live on the
   * title bar's entry. They stay on the session because that is what they act
   * on — renaming a shell must not rename the host it connects to.
   */
  const sessionMenuEntries = (id: string): MenuEntry[] => [
    {
      label: tr('panel.tabMenu.rename'),
      icon: <Pencil size={14} />,
      onClick: () => {
        const t = groupSessions.find((x) => x.id === id)
        if (t) setRenaming({ id: t.id, text: t.title })
      }
    },
    {
      label: tr('panel.tabMenu.duplicate'),
      icon: <Copy size={14} />,
      onClick: () => duplicateTab(id)
    },
    { separator: true, label: '' },
    { label: tr('common.close'), icon: <X size={14} />, onClick: () => closeTab(id) },
    {
      label: tr('panel.tabMenu.closeOthersHere'),
      icon: <X size={14} />,
      disabled: groupSessions.length < 2,
      onClick: () => {
        for (const t of groupSessions) if (t.id !== id) closeTab(t.id)
        setActiveTab(id)
      }
    }
  ]

  return (
    <div className="main">
      <div className="panel-body-row">
      {threePane && active && (filesSidebarOpen ? (
        <>
        <aside className="files-sidebar" style={{ width: filesWidth }} aria-label={tr('panel.view.files')}>
          <div className="files-sidebar-head">
            <FolderOpen size={14} />
            <span>{tr('panel.view.files')}</span>
            <span className="spacer" />
            {/* Folder shares ride the session, so the control lives beside the
                files it mounts. A files-only account cannot run sshfs. */}
            {server && !filesOnly && !server.rdpOnly && <FolderSharesIndicator server={server} />}
            <button
              className="icon-btn"
              title={tr('panel.sidebar.fold')}
              aria-label={tr('panel.sidebar.fold')}
              onClick={() => setFilesSidebarOpen(false)}
            >
              <PanelLeftClose size={14} />
            </button>
          </div>
          <div className="files-sidebar-body">
            {active.kind === 'local' ? (
              <SftpView tabId={active.id} />
            ) : (
              <SftpView server={server} tabId={active.id} />
            )}
          </div>
        </aside>
        <div
          className="resizer static"
          role="separator"
          aria-orientation="vertical"
          onMouseDown={startResize('files')}
        />
        </>
      ) : (
        <button
          className="sidebar-rail left"
          title={tr('panel.sidebar.unfold', { name: tr('panel.view.files') })}
          aria-label={tr('panel.sidebar.unfold', { name: tr('panel.view.files') })}
          onClick={() => setFilesSidebarOpen(true)}
        >
          <PanelLeftOpen size={16} />
        </button>
      ))}
      <div className="terminal-column">
        {active && (active.kind === 'local' || server) && (
          <div className="terminal-target">
            {/* The terminals of the session in front: this server's own strip.
                The title bar names the server; which shell on it is listed
                here, so a second terminal is a second button rather than a
                second server tab. */}
            <div className="terminal-tabs">
              {groupSessions.map((t) => (
                <button
                  key={t.id}
                  className={clsx('terminal-tab', t.id === active.id && !activeEditor && 'active')}
                  onClick={() => {
                    setActiveTab(t.id)
                    setActiveEditor(null)
                  }}
                  onDoubleClick={() => setRenaming({ id: t.id, text: t.title })}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    setSessionMenu({ x: e.clientX, y: e.clientY, id: t.id })
                  }}
                  title={t.title}
                >
                  <TabKindIcon tab={t} />
                  {renaming?.id === t.id ? (
                    <input
                      className="tab-rename"
                      aria-label={tr('panel.tabs.renameLabel', { title: t.title })}
                      value={renaming.text}
                      autoFocus
                      onChange={(e) => setRenaming({ id: t.id, text: e.target.value })}
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      // Committing on blur is what makes clicking away mean
                      // "keep it", the same as the title bar's inline rename.
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        e.stopPropagation()
                        if (e.key === 'Enter') commitRename()
                        else if (e.key === 'Escape') setRenaming(null)
                      }}
                    />
                  ) : (
                    <span>{t.title}</span>
                  )}
                  <span
                    className="close"
                    role="presentation"
                    aria-hidden
                    onClick={(e) => {
                      e.stopPropagation()
                      closeTab(t.id)
                    }}
                  >
                    <X size={13} />
                  </span>
                </button>
              ))}
            </div>
            {/* Files opened from the Files pane sit beside the shell tabs —
                the session's, whichever terminal opened them. One in front
                covers the terminal in the body without unmounting it. */}
            {tabEditors.map((ed) => (
              <button
                key={ed.id}
                className={clsx('terminal-tab editor-tab', activeEditor?.id === ed.id && 'active')}
                onClick={() => setActiveEditor(ed.id)}
                title={ed.path}
              >
                <File size={13} />
                <span>{ed.name}</span>
                {ed.content !== ed.saved && <span className="dirty" />}
                <span
                  className="close"
                  role="presentation"
                  aria-hidden
                  onClick={(e) => {
                    e.stopPropagation()
                    closeEditorTab(ed.id)
                  }}
                >
                  <X size={13} />
                </span>
              </button>
            ))}
            {/* Only where a second terminal exists: a files-only account has no
                shell, and a desktop has nothing to open beside itself. */}
            {active.kind !== 'rdp' && !filesOnly && (
              <button
                className="terminal-tab-new"
                title={tr('panel.tabs.newSession')}
                onClick={addTab}
              >
                <Plus size={15} />
              </button>
            )}
            {filesOnly && (
              <div className="segment">
                <button className="seg-btn active">
                  <FolderOpen size={14} /> {tr('panel.view.files')}
                </button>
              </div>
            )}
            <span className="spacer" />
            {/* Nothing to find or split in a tab whose shell was closed and
                kept for its files; its browsers and editors do not use these. */}
            {active.view === 'terminal' && !closedShells[active.id] && (
              <div className="row" style={{ gap: 2 }}>
                <button
                  className="icon-btn"
                  title={tr('panel.toolbar.find')}
                  onClick={() =>
                    requestTerminalFind(panes[active.id]?.activePaneId ?? active.id)
                  }
                >
                  <Search size={15} />
                </button>
                <button
                  className={clsx('icon-btn', activeSplit === 'v' && 'active')}
                  title={tr('panel.toolbar.splitVertical')}
                  onClick={() => toggleSplit(active.id, 'v')}
                >
                  <SplitSquareHorizontal size={15} />
                </button>
                <button
                  className={clsx('icon-btn', activeSplit === 'h' && 'active')}
                  title={tr('panel.toolbar.splitHorizontal')}
                  onClick={() => toggleSplit(active.id, 'h')}
                >
                  <SplitSquareVertical size={15} />
                </button>
                <button
                  className="icon-btn"
                  disabled={atPaneCap}
                  title={
                    atPaneCap
                      ? tr('panel.toolbar.paneCap', { max: MAX_PANES })
                      : tr('panel.toolbar.addPane')
                  }
                  onClick={() => splitPane(active.id, activeSplit ?? 'v')}
                >
                  <Columns3 size={15} />
                </button>
              </div>
            )}
          </div>
        )}
        <div className="panel-body">
          {tabs.length === 0 && <NoTabs />}
          {allTabs.map((t) => (
            <div
              key={t.id}
              className="tab-pane"
              style={{ display: t.id === activeTabId ? 'flex' : 'none' }}
            >
              {/* The shell stays mounted while a file is in front of it: the
                  editor COVERS the terminal rather than replacing it, so
                  coming back finds the same session — the running command,
                  the scrollback — instead of a fresh dial. Replacing it is
                  what used to `close()` the very shell the file opened over,
                  so "switch back to the terminal" reconnected. */}
              <div
                className="tab-fill"
                style={t.id === activeTabId && activeEditor ? { display: 'none' } : undefined}
              >
                <TabPane
                  tab={t}
                  server={
                    t.kind === 'local' ? undefined : servers.find((s) => s.id === t.serverId)
                  }
                  tp={panes[t.id]}
                  active={t.id === activeTabId && !activeEditor}
                />
              </div>
              {t.id === activeTabId && activeEditor && <EditorView editor={activeEditor} />}
            </div>
          ))}
        </div>
      </div>
      {threePane && active && (monitorSidebarOpen ? (
        <>
        <div
          className="resizer static"
          role="separator"
          aria-orientation="vertical"
          onMouseDown={startResize('monitor')}
        />
        <aside className="monitor-sidebar" style={{ width: monitorWidth }} aria-label={tr('panel.view.monitor')}>
          <div className="files-sidebar-head">
            <Activity size={14} />
            <span>{tr('panel.view.monitor')}</span>
            <span className="spacer" />
            <button
              className="icon-btn"
              title={tr('panel.sidebar.fold')}
              aria-label={tr('panel.sidebar.fold')}
              onClick={() => setMonitorSidebarOpen(false)}
            >
              <PanelRightClose size={14} />
            </button>
          </div>
          <div className="files-sidebar-body">
            <MonitorView
              server={active.kind === 'local' ? localHost : (server as Server)}
              visible
            />
          </div>
        </aside>
        </>
      ) : (
        <button
          className="sidebar-rail right"
          title={tr('panel.sidebar.unfold', { name: tr('panel.view.monitor') })}
          aria-label={tr('panel.sidebar.unfold', { name: tr('panel.view.monitor') })}
          onClick={() => setMonitorSidebarOpen(true)}
        >
          <PanelRightOpen size={16} />
        </button>
      ))}
      </div>
      {sessionMenu && (
        <ContextMenu
          x={sessionMenu.x}
          y={sessionMenu.y}
          entries={sessionMenuEntries(sessionMenu.id)}
          ariaLabel={groupSessions.find((t) => t.id === sessionMenu.id)?.title}
          onClose={() => setSessionMenu(null)}
        />
      )}
      <UnsavedEditorsDialog />
    </div>
  )
}
