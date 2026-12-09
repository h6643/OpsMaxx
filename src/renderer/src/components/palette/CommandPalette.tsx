import { useMemo, useRef, useState, useEffect } from 'react'
import {
  Search,
  Server as ServerIcon,
  Layers,
  Settings,
  Plus,
  Copy,
  Terminal as TerminalIcon,
  Download,
  Bug,
  CornerDownLeft
} from 'lucide-react'
import { findLocalTab, useApp } from '../../store/app'
import { useClickOutside } from '../../hooks/useClickOutside'
import {
  SETTINGS_SECTIONS,
  SETTINGS_SECTION_LABEL_KEYS,
  openSettings
} from '../../store/nav'
import { ACTIVITY_ITEMS } from '../layout/ActivityBar'
import { reportBug } from '../../lib/reportBug'
import { fuzzyScore } from '../../lib/fuzzy'
import { useT } from '../../lib/i18n'

interface Cmd {
  id: string
  group: string
  title: string
  sub?: string
  icon: React.ReactNode
  run: () => void
}

export function CommandPalette(): React.JSX.Element {
  const t = useT()
  const store = useApp()
  const close = (): void => store.togglePalette(false)
  const ref = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  useClickOutside(ref, close)

  const [q, setQ] = useState('')
  const [idx, setIdx] = useState(0)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const commands = useMemo<Cmd[]>(() => {
    const list: Cmd[] = []
    store.workspaces
      .filter((w) => !w.hidden)
      .forEach((w) =>
        list.push({
          id: `ws-${w.id}`,
          group: t('palette.group.workspaces'),
          title: w.name,
          sub: t('palette.switchWorkspace'),
          icon: <Layers size={16} />,
          run: () => store.setWorkspace(w.id)
        })
      )
    store
      .workspaceServers()
      .forEach((s) =>
        list.push({
          id: `s-${s.id}`,
          group: t('palette.group.servers'),
          title: s.name,
          sub: `${s.username}@${s.host}`,
          icon: <ServerIcon size={16} />,
          run: () => {
            store.setActivity('connections')
            store.openServer(s.id, 'terminal')
          }
        })
      )
    // Shells on this machine. Read straight from the store slice — nothing is
    // fetched here, because a useMemo cannot await and a palette that populated
    // itself asynchronously would render its first frame without these. The
    // slice is filled by the tab bar's shell menu, which is mounted for the life
    // of the workspace panel.
    if (store.settings.localTerminalEnabled !== false) {
      const tabs = store.workspaceTabs()
      const ws = store.activeId()
      store.localShells.forEach((sh) => {
        // Named entries in this palette take you to the thing they name. A
        // server row focuses its open tab rather than dialling a second
        // session; a shell row did the opposite, so "zsh" meant a new tab every
        // time no matter how many were already running. Identity — workspace,
        // shell id, cwd — lives in `findLocalTab` beside the action, which is
        // where the reasoning is written down.
        const open = findLocalTab(tabs, ws, sh.id)
        list.push({
          id: `local-${sh.id}`,
          group: t('palette.group.localShells'),
          title: sh.label,
          // The path, never the id: ids are opaque and mean nothing to a reader.
          sub: open
            ? t('palette.shellOpen', { path: sh.path })
            : sh.isDefault
              ? t('palette.shellDefault', { path: sh.path })
              : sh.path,
          icon: <TerminalIcon size={16} />,
          run: () => {
            store.setActivity('connections')
            store.focusOrOpenLocal(sh)
          }
        })
        // A second zsh is a real thing to want, so focusing must not be the only
        // thing on offer. Same idiom as Duplicate Current Tab above: a separate
        // row, present only while focusing is what the plain row would do, so
        // the deliberate path is one keystroke away rather than behind
        // reopening the palette on the tab you just landed on.
        if (open)
          list.push({
            id: `local-new-${sh.id}`,
            group: t('palette.group.localShells'),
            title: t('palette.newShellSession', { label: sh.label }),
            sub: t('palette.newShellSessionSub'),
            icon: <Plus size={16} />,
            run: () => {
              store.setActivity('connections')
              store.openLocal(sh)
            }
          })
      })
    }
    const current = store.activeTab()
    const actions: Cmd[] = [
      // Opening a server from here focuses its existing tab, so duplicating is
      // the way to get a second session on the same box from the palette.
      ...(current
        ? [
            {
              id: 'a-dup',
              group: t('palette.group.actions'),
              title: t('palette.duplicateTab'),
              sub: current.title,
              icon: <Copy size={16} />,
              run: () => store.duplicateTab(current.id)
            }
          ]
        : []),
      { id: 'a-add', group: t('palette.group.actions'), title: t('palette.addServer'), icon: <Plus size={16} />, run: () => store.setModal('add-server') },
      { id: 'a-ws', group: t('palette.group.actions'), title: t('palette.newWorkspace'), icon: <Plus size={16} />, run: () => store.setModal('workspaces') },
      { id: 'a-term', group: t('palette.group.actions'), title: t('palette.openConnections'), icon: <TerminalIcon size={16} />, run: () => store.setActivity('connection-center') },
      {
        id: 'a-import',
        group: t('palette.group.actions'),
        title: t('palette.importSsh'),
        sub: t('palette.importSshSub'),
        icon: <Download size={16} />,
        run: () => {
          store.setActivity('connection-center')
          store.setModal('import-ssh')
        }
      },
      // The same one click as the rail's bug button, for the half of this
      // audience that reaches for Ctrl+K before it reaches for a mouse. Both
      // call the one function, so neither can drift into saving or copying
      // without opening, or opening without either.
      {
        id: 'a-bug',
        group: t('palette.group.actions'),
        title: t('palette.reportBug'),
        sub: t('palette.reportBugSub'),
        icon: <Bug size={16} />,
        run: () => void reportBug()
      },
      { id: 'a-set', group: t('common.settings'), title: t('palette.openSettings'), icon: <Settings size={16} />, run: () => store.setActivity('settings') }
    ]

    /**
     * Everywhere the app can go.
     *
     * Built from the same registries the chrome is built from -- the activity
     * bar's own list, the module registry, the settings section list -- rather
     * than from a hand-kept copy. The hand-kept copy is why Databases, Vault,
     * the HTTP client, AI & MCP, Operations, twenty monitor modules and
     * fourteen settings pages were all unreachable from Ctrl+K while the
     * walkthrough said it "reaches every server, workspace, tunnel and action
     * in the app".
     */
    const destinations: Cmd[] = ACTIVITY_ITEMS.map((a) => ({
      id: `go-${a.id}`,
      group: t('palette.group.goTo'),
      title: t(a.labelKey),
      icon: a.icon,
      run: () => store.setActivity(a.id)
    }))

    const settingsPages: Cmd[] = SETTINGS_SECTIONS.map((id) => ({
      id: `set-${id}`,
      group: t('common.settings'),
      title: t(SETTINGS_SECTION_LABEL_KEYS[id]),
      sub: t('common.settings'),
      icon: <Settings size={16} />,
      run: () => openSettings(id)
    }))

    return [...actions, ...destinations, ...settingsPages, ...list]
  }, [store, t])

  const filtered = useMemo(() => {
    const query = q.trim()
    if (!query) return commands
    // Scored rather than filtered, so "kbs" finds Keyboard Shortcuts and the
    // best match is the one under the cursor when you press Enter. A palette
    // matched with `includes` makes you type the beginning of a word you would
    // have to already know.
    return commands
      .map((c) => ({ c, score: fuzzyScore(query, `${c.title} ${c.sub ?? ''} ${c.group}`) }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((r) => r.c)
  }, [q, commands])

  useEffect(() => setIdx(0), [q])

  const exec = (c?: Cmd): void => {
    if (!c) return
    c.run()
    close()
  }

  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setIdx((i) => Math.min(filtered.length - 1, i + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setIdx((i) => Math.max(0, i - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      exec(filtered[idx])
    }
  }

  // group rendering
  let lastGroup = ''

  return (
    <div className="palette-scrim">
      <div className="palette" ref={ref}>
        <div className="palette-input">
          <Search size={18} className="faint" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKey}
            placeholder={t('palette.placeholder')}
          />
          <span className="kbd">Esc</span>
        </div>
        <div className="palette-list">
          {filtered.length === 0 && <div className="palette-empty">{t('palette.noResults', { query: q })}</div>}
          {filtered.map((c, i) => {
            const showGroup = c.group !== lastGroup
            lastGroup = c.group
            return (
              <div key={c.id}>
                {showGroup && <div className="palette-group">{c.group}</div>}
                <div
                  className={`palette-item${i === idx ? ' active' : ''}`}
                  onMouseEnter={() => setIdx(i)}
                  onClick={() => exec(c)}
                >
                  <span className="p-icon">{c.icon}</span>
                  <span className="p-title">{c.title}</span>
                  {c.sub && <span className="p-sub">{c.sub}</span>}
                  <span className="spacer" />
                  {i === idx && <CornerDownLeft size={14} className="faint" />}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
