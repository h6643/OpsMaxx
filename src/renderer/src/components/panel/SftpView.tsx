import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ExternalLink,
  Folder,
  File,
  Upload,
  FolderUp,
  Download,
  FolderPlus,
  ChevronRight,
  Home,
  RefreshCw,
  Search,
  Edit3,
  Trash2,
  Link2,
  Loader2,
  AlertTriangle, CornerLeftUp, SquareTerminal, Copy
} from 'lucide-react'
import { ContextMenu, MenuEntry } from '../connections/ContextMenu'
import { Modal } from '../common/Modal'
import { toast } from '../../store/toast'
import { useApp } from '../../store/app'
import { bytes, clsx } from '../../lib/format'
import { sshHopsFor } from '../../lib/ssh'
import { LOCAL_TARGET } from '../../../../shared/execTarget'
import { REMOTE_CWD_BOOTSTRAP, cdLine } from '../../../../shared/shellIntegration'

import { classifyConnectionError, errorText } from '../../lib/connectionError'
import { openSettings } from '../../store/nav'
import type { Server } from '../../types'
import type { SftpEntry, SftpProgress, SftpResult, SftpUploadSummary, SshAuth } from '../../../../shared/ssh'
import { bridgeOn } from '../../lib/bridge'
import { EmptyState } from '../common/EmptyState'
import { t as tr, useT } from '../../lib/i18n'

const asAuth = (a: string): SshAuth => (a === 'password' || a === 'agent' ? a : 'key')

function join(dir: string, name: string): string {
  return dir === '/' ? `/${name}` : `${dir}/${name}`
}

// Local paths come from the OS, so they may be Windows-style.
function baseName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p
}

/** Something the user can click about a failure. */
interface Fix {
  label: string
  run: () => void
}

interface SftpFailure {
  message: string
  detail?: string
  fix?: Fix
  retry: Fix
}

const MISSING = /no such file|ENOENT/i

// A file operation that failed, said as a sentence.
//
// "Rename failed" tells the user only that they already know. Which file, in
// which directory, and whether the server said "you may not" or "that is not
// there" is the part that decides what they do next — so that is what this
// says. An error nothing recognises keeps the server's own words: an unhelpful
// string still beats discarding the only evidence there is.
type FileVerb = 'open' | 'read' | 'save' | 'create' | 'rename' | 'delete' | 'upload' | 'download'

function fileFailure(verb: FileVerb, what: string, dir: string, error: string | undefined): string {
  if (classifyConnectionError(error) === 'permission') return tr(`panel.files.fail.denied.${verb}`, { dir, what })
  if (error && MISSING.test(error)) return tr('panel.files.fail.missing', { what, dir })
  return error
    ? tr(`panel.files.fail.failedDetail.${verb}`, { what, error })
    : tr(`panel.files.fail.failed.${verb}`, { what })
}

// Why the SSH chain behind the Files tab would not come up, and the one screen
// that holds the setting to change.
function connectFailure(
  server: Server,
  error: string | undefined,
  editServer: (id: string) => void,
  retry: Fix
): SftpFailure {
  const fixServer: Fix = { label: tr('panel.files.connect.editServer', { name: server.name }), run: () => editServer(server.id) }
  const of = (message: string, fix?: Fix): SftpFailure => ({ message, detail: error, fix, retry })

  switch (classifyConnectionError(error)) {
    case 'host-key':
      return of(tr('panel.files.connect.hostKey', { name: server.name }), {
        label: tr('panel.files.connect.reviewKeys'),
        run: () => openSettings('security')
      })
    case 'key-missing':
      return of(tr('panel.files.connect.keyMissing', { name: server.name }), fixServer)
    case 'passphrase':
      return of(tr('panel.files.connect.passphrase', { name: server.name }), fixServer)
    case 'auth':
      return of(tr('panel.files.connect.auth', { name: server.name }), fixServer)
    case 'refused':
      return of(tr('panel.files.connect.refused', { address: `${server.host}:${server.port}` }), fixServer)
    case 'unreachable':
      return of(tr('panel.files.connect.unreachable', { host: server.host }), fixServer)
    default:
      return of(tr('panel.files.connect.failed', { name: server.name }))
  }
}

// Partial files a transfer could not remove, said once with every path.
function reportLeftover(paths: string[] | undefined, where: 'server' | 'local'): void {
  if (!paths?.length) return
  const list = paths.join(', ')
  if (where === 'server')
    toast(
      paths.length === 1
        ? tr('panel.files.leftover.oneServer', { paths: list })
        : tr('panel.files.leftover.manyServer', { count: paths.length, paths: list }),
      'error'
    )
  else
    toast(
      paths.length === 1
        ? tr('panel.files.leftover.oneLocal', { paths: list })
        : tr('panel.files.leftover.manyLocal', { count: paths.length, paths: list }),
      'error'
    )
}

/** An upload or download waiting for the channel, or on it. */
type Transfer = { kind: 'upload'; paths: string[]; dir: string } | { kind: 'download'; remotes: string[]; dir: string }

type OverwriteAnswer = 'overwrite' | 'skip' | 'cancel'

/**
 * Why the overwrite dialog is up. `exists`: files of these names are there.
 * `unchecked`: the folder could not be listed, so they may be. `dir` and
 * `owner`: main could not replace them with a new copy (see planUpload) and
 * they can only be overwritten in place.
 */
type OverwriteWhy = 'exists' | 'unchecked' | 'dir' | 'owner'

// The next few names in the queue, which is what tells the user their drop
// was kept.
function queueNames(queue: Transfer[]): string {
  const names = queue.flatMap((t) => (t.kind === 'upload' ? t.paths.map(baseName) : t.remotes.map(baseName)))
  return names.length > 3
    ? tr('panel.files.queueMore', { names: names.slice(0, 3).join(', '), count: names.length - 3 })
    : names.join(', ')
}

// ---- Real SFTP -------------------------------------------------------------
function RealSftp({ server, tabId }: { server?: Server; tabId?: string }): React.JSX.Element {
  const t = useT()
  // Absent server means this machine.
  const local = server === undefined
  // One session per server, as before; one for this machine, shared the same
  // way across every tab showing it.
  const key = server?.id ?? 'local'
  const [path, setPath] = useState('/')
  const [entries, setEntries] = useState<SftpEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<SftpFailure | null>(null)
  const [query, setQuery] = useState('')
  const [ctx, setCtx] = useState<{ x: number; y: number; entry: SftpEntry } | null>(null)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [progress, setProgress] = useState<SftpProgress | null>(null)
  const [queue, setQueue] = useState<Transfer[]>([])
  const [running, setRunning] = useState<Transfer | null>(null)
  const [overwrite, setOverwrite] = useState<{
    names: string[]
    dir: string
    why: OverwriteWhy
    answer: (a: OverwriteAnswer) => void
  } | null>(null)
  const [dropping, setDropping] = useState(false)
  /** Where the upload button is, when its Files…/Folder… menu is open. */
  const [uploadMenu, setUploadMenu] = useState<DOMRect | null>(null)
  // Non-null while the breadcrumb is being typed into.
  const [editingPath, setEditingPath] = useState<string | null>(null)
  const editorCommand = useApp((s) => s.settings.externalEditorCommand)
  const preferExternal = useApp((s) => s.settings.openFilesExternally)
  const openServerEditor = useApp((s) => s.openServerEditor)
  const openEditorTab = useApp((s) => s.openEditorTab)

  // Remote writes triggered by an external save happen in the main process, so
  // the result is reported back here.
  useEffect(() => {
    return bridgeOn('sftp.onExternalSaved', window.opsmaxx?.sftp?.onExternalSaved, (r) => {
      const name = r.remotePath.split('/').pop() ?? r.remotePath
      if (r.ok) toast(tr('panel.files.external.saved', { name }), 'ok')
      // No button: the file is open in the user's own editor, and saving it
      // there again is the retry — one that exists outside this window.
      else if (r.error) toast(tr('panel.files.external.notUploadedDetail', { name, error: r.error }), 'error')
      else toast(tr('panel.files.external.notUploaded', { name }), 'error')
    })
  }, [])
  // Following is one-way — the terminal moves this pane, browsing here never
  // types into the terminal (that is the explicit "cd terminal here" button).
  //
  // On by default for a local pane, where following only reads what the shell
  // already reports. Off for a remote one: linking there types the cwd
  // bootstrap into the terminal, which may not be at a prompt — on by default,
  // opening this tab beside Claude Code on a server typed it into Claude Code.
  const [linked, setLinked] = useState(local)
  const connectedRef = useRef(false)

  // Sync with the terminal: follow its cwd (via OSC 7).
  //
  // Both live under the **active pane's** id, not the tab's: a tab holds up to
  // four terminals and "the terminal" this view follows is whichever one has
  // focus. Reading `tabSession[tabId]` — which is what this did while a tab had
  // exactly one session — now matches nothing at all, so the link silently
  // stops working rather than following the wrong pane.
  //
  // And only a pane on *this* server: a tab can hold a local shell beside a
  // remote one, and a local pane's OSC-7 cwd is a path on this machine. Left
  // unfiltered, focusing it would send the browser off to list `/Users/…` on
  // the server and push a `cd` for it down the wrong session.
  const paneId = useApp((s) => {
    const tp = tabId ? s.panes[tabId] : undefined
    const pane = tp?.panes.find((p) => p.id === tp.activePaneId)
    if (!pane) return undefined
    // A local Files view follows a LOCAL pane, and a server's follows a pane on
    // that server. Crossing them would send the browser off to list a path
    // from the wrong machine and push a `cd` down the wrong session.
    if (local) return pane.target.kind === 'local' ? pane.id : undefined
    return pane.target.kind === 'ssh' && pane.target.serverId === server?.id ? pane.id : undefined
  })
  const session = useApp((s) => (paneId ? s.tabSession[paneId] : undefined))
  const reportedCwd = useApp((s) => (paneId ? s.tabCwd[paneId] : undefined))
  const setTabView = useApp((s) => s.setTabView)
  // A local shell only reports its directory when the shell-integration snippet
  // was injected at spawn, and that is a setting which ships OFF. Without it
  // there is nothing to follow and no amount of waiting will produce one.
  const integration = useApp((s) => s.settings.shellIntegration === true)

  /**
   * Write to whichever kind of session this pane actually is.
   *
   * This used to be `window.opsmaxx.ssh.write(session, …)` unconditionally. A
   * local pane's session id belongs to the local pty map, so `ssh:write` looked
   * it up among the SSH sessions, found nothing and returned — every `cd` the
   * Files pane pushed to a local shell was dropped in silence.
   */
  const writeToShell = useCallback(
    (data: string): void => {
      if (!session) return
      if (local) window.opsmaxx?.local?.write(session, data)
      else window.opsmaxx?.ssh?.write(session, data)
    },
    [local, session]
  )

  /**
   * Ask a REMOTE shell to report its directory — only from a click on the link
   * button, and only the session active at that click.
   *
   * A local shell is spawned by this app and gets the OSC 7 emitter through its
   * own startup files (shared/shellIntegration.ts). Nothing spawns the remote
   * one, so the only way in is the channel the user types on — hence a line
   * typed into it, which echoes once.
   *
   * Never from an effect. This view stays mounted while hidden, so an effect
   * keyed on the session fired whenever focus moved to another pane on the
   * server or a reconnect minted a new session id — typing the line into
   * whatever that terminal was running, with nobody having clicked anything
   * here. A session not yet asked says so on the button and waits for a click.
   *
   * It cannot be made to work everywhere: the snippet installs a prompt hook in
   * bash and zsh, and deliberately evaluates to nothing in fish or dash rather
   * than erroring there. Those shells report no directory at all, which the
   * link button below has to say out loud.
   */
  const [asked, setAsked] = useState<ReadonlySet<string>>(() => new Set())
  const canAsk = !local && !!session && !asked.has(session)
  // A remote pane's reported cwd is trusted only from a session this view has
  // asked. tabCwd is kept per pane across reconnects and restarts (persist.ts),
  // so after either it holds the previous shell's folder — which would make the
  // pane look followed while a new, never-asked shell sits behind it.
  const termCwd = local || (session && asked.has(session)) ? reportedCwd : undefined
  const ask = (): void => {
    if (!session) return
    setAsked((prev) => new Set(prev).add(session))
    window.opsmaxx?.ssh?.write(session, REMOTE_CWD_BOOTSTRAP)
  }

  /**
   * Whether following can work here at all, and why not when it cannot.
   *
   * Four distinct states, because they need four different things from the
   * user: there is no terminal to follow; the setting that makes a local shell
   * report is off; the shell has been asked and has not answered; or it works.
   * Collapsing them into an enabled-looking toggle is what made this read as
   * broken — the button was on, the pane never moved, and nothing said why.
   */
  const follow: { can: boolean; why: string; fix?: Fix } = server?.sftpOnly
    ? // A files-only tab still gets an ssh pane id, but no terminal is ever
      // started for it, so without this it read as "still connecting" forever.
      { can: false, why: t('panel.files.follow.noTerminalAccount') }
    : !paneId
    ? {
        can: false,
        why: local
          ? t('panel.files.follow.noLocalShell')
          : t('panel.files.follow.noTerminal', { server: server?.name ?? t('panel.files.thisServer') })
      }
    : local && !integration
      ? {
          can: false,
          why: t('panel.files.follow.integrationOff'),
          fix: { label: t('panel.files.follow.turnOnIntegration'), run: () => openSettings('terminal') }
        }
      : !session
        ? { can: false, why: t('panel.files.terminalNotConnected') }
        : !termCwd
          ? {
              can: true,
              why: local
                ? t('panel.files.follow.localNoReport')
                : canAsk
                  ? t('panel.files.follow.notAsked')
                  : t('panel.files.follow.noReport')
            }
          : { can: true, why: '' }
  const following = linked && follow.can && !!termCwd

  const cfg = useCallback(
    () =>
      server === undefined
        ? LOCAL_TARGET
        : {
            sessionId: `sftp-${server.id}`,
            serverId: server.id,
            host: server.host,
            port: server.port,
            username: server.username,
            auth: asAuth(server.auth),
            cols: 80,
            rows: 24,
            hops: sshHopsFor(server)
          },
    [server]
  )

  const unlocked = useCallback(<T,>(run: () => Promise<T>): Promise<T> => run(), [])

  /** Reopen the channel main dropped under us — idle timeout, VPN blip, reconnect. */
  const reconnectSftp = useCallback(async (): Promise<boolean> => {
    const res = await window.opsmaxx?.sftp.connect(key, cfg())
    connectedRef.current = res?.ok === true
    return res?.ok === true
  }, [key, cfg])

  /** The directory whose listing is in flight, so one gesture lists once. */
  const listingRef = useRef<string | null>(null)

  const list = useCallback(
    async (p: string): Promise<boolean> => {
      // A double-click on `..`, or a second press of Refresh, asks for the same
      // directory twice before the first answer arrives. Two round trips and
      // two listings for one intent is the flash this pane is being cured of.
      if (listingRef.current === p) return false
      listingRef.current = p
      setLoading(true)
      setError(null)
      let res: SftpResult<SftpEntry[]> | undefined
      try {
        res = await unlocked(async () => window.opsmaxx?.sftp.list(key, p))
      } catch (err) {
        res = { ok: false, error: errorText(err) }
      }
      // The cached channel is dropped when the SSH connection goes — an idle
      // timeout, a VPN blip, the terminal reconnecting. A listing is the first
      // thing asked for after that, and it used to answer with a bare
      // "not connected" until the pane was remounted.
      if (!res?.ok && /not connected/i.test(res?.error ?? '') && (await reconnectSftp())) {
        try {
          res = await unlocked(async () => window.opsmaxx?.sftp.list(key, p))
        } catch (err) {
          res = { ok: false, error: errorText(err) }
        }
      }
      if (res?.ok && res.data) {
        if (listingRef.current === p) listingRef.current = null
        setEntries(res.data)
        setPath(p)
        setLoading(false)
        return true
      }
      if (listingRef.current === p) listingRef.current = null
      const detail = res?.error
      const message =
        classifyConnectionError(detail) === 'permission'
          ? tr('panel.files.list.denied', { path: p })
          : detail && MISSING.test(detail)
            ? tr('panel.files.list.missing', { path: p })
            : tr('panel.files.list.failed', { path: p })
      // A failed step into a directory leaves the last good one loaded, so the
      // way out is back to it rather than a retry that fails the same way.
      setError({
        message,
        detail,
        retry:
          p === path
            ? { label: tr('panel.files.tryAgain'), run: () => void list(p) }
            : { label: tr('panel.files.list.backTo', { path }), run: () => void list(path) }
      })
      setLoading(false)
      return false
    },
    [key, path, unlocked, reconnectSftp]
  )

  /**
   * Re-listing is deliberate, never a side effect of the pointer.
   *
   * It used to happen on every `mouseenter`, to heal rows changed in the
   * terminal or by another session. But this pane sits beside the terminal in
   * the same window, so simply moving the mouse across the window re-listed the
   * directory — a spinner and a round trip for every pass, on a remote link.
   * The listing now refreshes when the user asks (the Refresh button), when
   * following the terminal lands somewhere new, and after every transfer. A
   * stale row is cheap to fix; a pane that reloads under the pointer is not
   * cheap to like.
   */

  /**
   * "cd terminal here": the one way a path reaches the terminal, and only when
   * asked. Typed but not submitted — the tab switches to its terminal and the
   * user presses Enter, so a half-typed command or a program that is not a
   * shell is seen before anything runs.
   *
   * Browsing used to push a `cd` per click while linked, into a terminal the
   * Files view hides. It landed in whatever had the terminal: Claude Code or
   * vim got it as input, and a half-typed command at the prompt got it appended
   * and ran — `rm -rf ` plus a click on `build` deleted `build`.
   */
  const cdBlocked = server?.sftpOnly
    ? t('panel.files.cd.noTerminalAccount')
    : !paneId
      ? local
        ? t('panel.files.cd.noLocalShell')
        : t('panel.files.cd.noTerminal', { server: server?.name ?? t('panel.files.thisServer') })
      : !session
        ? t('panel.files.terminalNotConnected')
        : // The quoting is POSIX. A local shell that reports its folder is one
          // OpsMaxx instrumented — zsh, bash or fish — and cmd, PowerShell or
          // WSL never do, so this is what keeps a Windows path out of them.
          local && !termCwd
          ? t('panel.files.cd.needsReporting')
          : !connectedRef.current
            ? t('panel.files.cd.notLoaded')
            : ''
  const cdHere = (): void => {
    if (cdBlocked) return toast(cdBlocked, 'error')
    const line = cdLine(path)
    if (line === null)
      return toast(t('panel.files.cd.unsafeName'), 'error')
    writeToShell(line)
    if (tabId) setTabView(tabId, 'terminal')
  }

  // Opening the channel, and the way back in after it failed. Retrying a failed
  // connect has to redial — listing a key that never connected only produces a
  // second, less recognisable failure.
  const connect = useCallback(
    async (alive: () => boolean): Promise<void> => {
      setLoading(true)
      setError(null)
      let res: SftpResult<{ home: string }> | undefined
      try {
        res = await unlocked(async () => window.opsmaxx?.sftp.connect(key, cfg()))
      } catch (err) {
        res = { ok: false, error: errorText(err) }
      }
      if (!alive()) return
      if (res?.ok) {
        connectedRef.current = true
        // Start where the terminal is, if known; otherwise the SFTP home.
        await list(termCwd || res.data?.home || '/')
        return
      }
      setError(
        // connectFailure names SSH failure modes — a changed host key, a
        // missing private key, a refused credential. None of them can happen
        // opening a folder on this machine, so a local failure is reported as
        // itself rather than dressed as a connection problem.
        server === undefined
          ? {
              message: res?.error ?? tr('panel.files.connect.localFailed'),
              retry: { label: tr('panel.files.tryAgain'), run: () => void connect(() => true) }
            }
          : connectFailure(server, res?.error, openServerEditor, {
              label: tr('panel.files.tryAgain'),
              run: () => void connect(() => true)
            })
      )
      setLoading(false)
    },
    // list and termCwd deliberately excluded: this reconnects a channel, and
    // rebuilding it whenever the current directory changes would redial the
    // whole jump chain on every navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, cfg, unlocked, server, openServerEditor]
  )

  useEffect(() => {
    let alive = true
    void connect(() => alive)
    return () => {
      // Keep the SFTP connection cached in the main process so re-opening the
      // Files tab is instant instead of re-establishing the SSH/jump chain.
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  // Follow the terminal's cwd when it changes (does not push cd back).
  //
  // `loading` is a dependency, not just a read. A cwd that arrives while a
  // listing is in flight — which is exactly what happens when the pane is
  // connecting and the shell prints its first prompt — was previously tested
  // once against a stale `loading`, dropped, and never re-tested, so the first
  // `cd` after opening the tab was the one most likely to be missed.
  //
  // Acts on a cwd once, not whenever it differs from `path`: browsing here no
  // longer moves the terminal, so the two legitimately disagree after any click,
  // and comparing against `path` would yank the pane back to the terminal's
  // directory as soon as the listing finished. Cleared on link, so linking
  // jumps to wherever the terminal is now.
  const followed = useRef<string | null>(null)
  useEffect(() => {
    if (!linked) followed.current = null
    else if (termCwd && connectedRef.current && !loading && termCwd !== followed.current) {
      followed.current = termCwd
      if (termCwd !== path) void list(termCwd)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [termCwd, linked, loading])

  /** The last entry opened, so one gesture is one navigation. See `open`. */
  const lastOpen = useRef<{ name: string; at: number } | null>(null)

  const open = (e: SftpEntry): void => {
    // A double-click fires click twice and then dblclick, and both the name and
    // the row are clickable — so one gesture used to call this three times. The
    // second call is made with the ALREADY-updated `path` and the same entry
    // name, which walks one level too deep (or re-lists the folder that just
    // opened). One open per entry per gesture.
    const at = Date.now()
    if (lastOpen.current && lastOpen.current.name === e.name && at - lastOpen.current.at < 500) {
      return
    }
    lastOpen.current = { name: e.name, at }
    if (e.dir) void list(join(path, e.name))
    else if (preferExternal) void openExternally(e)
    else void openFile(e)
  }

  // Opens in the user's own editor (VS Code by default) and writes the file
  // back on every save, instead of the built-in inline editor.
  const openExternally = async (e: SftpEntry): Promise<void> => {
    const remote = join(path, e.name)
    const r = await window.opsmaxx?.sftp.editExternal(key, remote, editorCommand)
    if (r?.ok) toast(t('panel.files.external.opened', { name: e.name }), 'ok')
    else
      toast(fileFailure('open', e.name, path, r?.error), 'error', {
        label: t('panel.files.external.openHere'),
        run: () => void openFile(e)
      })
  }

  const openFile = async (e: SftpEntry): Promise<void> => {
    if (e.size > 2_000_000) {
      toast(t('panel.files.tooLarge', { name: e.name, size: bytes(e.size) }), 'error', {
        label: editorCommand ? t('panel.files.openIn', { editor: editorCommand }) : t('panel.files.openInYourEditor'),
        run: () => void openExternally(e)
      })
      return
    }
    const full = join(path, e.name)
    // Already open: focus its tab instead of reading the file again. Clicking a
    // file that is already in the strip used to go back over SFTP for a buffer
    // that was on screen, which reads as the editor refreshing for no reason.
    const open = useApp
      .getState()
      .editorTabs.find((t) => t.tabId === (tabId ?? '') && t.key === key && t.path === full)
    if (open) {
      useApp.getState().setActiveEditor(open.id)
      return
    }
    let res = await window.opsmaxx?.sftp.read(key, full)
    // Same dropped channel as the listing: reopen once and read again, rather
    // than showing "not connected" for a file whose name was already on screen.
    if (!res?.ok && /not connected/i.test(res?.error ?? '') && (await reconnectSftp())) {
      res = await window.opsmaxx?.sftp.read(key, full)
    }
    // A tab in the terminal column, not a modal: the file opens beside the
    // shell so it can be read while the session keeps running. Re-reading an
    // already-open path just focuses its tab and keeps the edits in the buffer.
    if (res?.ok) openEditorTab(tabId ?? '', key, full, e.name, res.data ?? '')
    // No button: the same read through the external editor goes down the same
    // channel and is refused for the same reason.
    else toast(fileFailure('read', e.name, path, res?.error), 'error')
  }

  const createFolder = async (): Promise<void> => {
    if (!newName.trim()) return setCreating(false)
    const res = await window.opsmaxx?.sftp.mkdir(key, join(path, newName.trim()))
    if (res?.ok) {
      toast(t('panel.files.created', { name: newName.trim() }))
      setNewName('')
      setCreating(false)
      void list(path)
      // The name field stays open behind this, so there is nothing a button
      // would do that the still-focused input does not already offer.
    } else toast(fileFailure('create', newName.trim(), path, res?.error), 'error')
  }

  const doRename = async (from: SftpEntry, to: string): Promise<void> => {
    setRenaming(null)
    if (!to.trim() || to === from.name) return
    const res = await window.opsmaxx?.sftp.rename(key, join(path, from.name), join(path, to.trim()))
    if (res?.ok) void list(path)
    else
      toast(fileFailure('rename', from.name, path, res?.error), 'error', {
        label: t('panel.files.renameAgain'),
        run: () => setRenaming(from.name)
      })
  }

  const remove = async (e: SftpEntry): Promise<void> => {
    // A folder is removed with what is in it, so the question says that rather
    // than leaving "delete the folder" to imply an empty one.
    const confirmKey = e.dir ? 'panel.files.deleteFolderConfirm' : 'panel.files.deleteConfirm'
    if (!window.confirm(t(confirmKey, { name: e.name }))) return
    const res = await window.opsmaxx?.sftp.remove(key, join(path, e.name), e.dir)
    if (res?.ok) {
      toast(t('panel.files.deleted', { name: e.name }))
      void list(path)
      // Actionless on purpose: the same delete against the same permissions
      // fails the same way, and a button that repeats it is theatre.
    } else toast(fileFailure('delete', e.name, path, res?.error), 'error')
  }

  // Transfer progress is reported from the main process while a transfer runs.
  useEffect(() => {
    return bridgeOn('sftp.onProgress', window.opsmaxx?.sftp?.onProgress, (p) => {
      if (p.key === key) setProgress(p)
    })
  }, [key])

  const askOverwrite = (names: string[], dir: string, why: OverwriteWhy): Promise<OverwriteAnswer> =>
    new Promise((resolve) =>
      setOverwrite({
        names,
        dir,
        why,
        answer: (a) => {
          setOverwrite(null)
          resolve(a)
        }
      })
    )

  const upload = (locals: string[]): void => {
    const paths = locals.filter(Boolean)
    if (paths.length) setQueue((q) => [...q, { kind: 'upload', paths, dir: path }])
  }

  const runUpload = async ({ paths, dir }: { paths: string[]; dir: string }): Promise<void> => {
    // Checked when the upload starts rather than when it was queued: the
    // transfer ahead of it may have just put a file of the same name there.
    // A listing that failed says nothing about what is there, and reading it
    // as "nothing clashes" is how a file gets replaced without a word. Every
    // name is treated as a possible clash instead, and the dialog says why.
    let listing = await window.opsmaxx?.sftp.list(key, dir)
    // The connection may have gone since the pane last listed. Reopen before
    // deciding there is nothing to clash with; a dropped channel is not the
    // same answer as an unreadable folder.
    if (!listing?.ok && /not connected/i.test(listing?.error ?? '') && (await reconnectSftp())) {
      listing = await window.opsmaxx?.sftp.list(key, dir)
    }
    const unchecked = !listing?.ok
    const there = new Set(unchecked ? paths.map(baseName) : (listing.data ?? []).map((x) => x.name))
    let chosen = paths
    const clashes = paths.map(baseName).filter((n) => there.has(n))
    if (clashes.length) {
      const answer = await askOverwrite(clashes, dir, unchecked ? 'unchecked' : 'exists')
      if (answer === 'cancel') return
      if (answer === 'skip') chosen = paths.filter((p) => !there.has(baseName(p)))
      if (!chosen.length) return
    }
    const send = async (files: string[], inPlace?: string[]): Promise<SftpResult<SftpUploadSummary> | undefined> => {
      // Shown immediately: the first step event only arrives once bytes move.
      setProgress({ key, name: baseName(files[0]), transferred: 0, total: 0, index: 1, count: files.length })
      return window.opsmaxx?.sftp.upload(key, files, dir, inPlace)
    }
    let res = await send(chosen)
    if (!res?.ok && /not connected/i.test(res?.error ?? '') && (await reconnectSftp())) {
      res = await send(chosen)
    }
    const sum: SftpUploadSummary = {
      uploaded: [...(res?.data?.uploaded ?? [])],
      failed: [...(res?.data?.failed ?? [])],
      total: res?.data?.total,
      cancelled: res?.data?.cancelled,
      leftover: [...(res?.data?.leftover ?? [])],
      incomplete: [...(res?.data?.incomplete ?? [])]
    }
    // Files main could not replace with a new copy go out again, in place —
    // but only once the user has been told what that risks.
    const again = sum.cancelled ? [] : (res?.data?.needsInPlace ?? [])
    const approved: string[] = []
    for (const why of ['dir', 'owner'] as const) {
      const names = again.filter((x) => x.reason === why).map((x) => x.name)
      if (names.length && (await askOverwrite(names, dir, why)) === 'overwrite') approved.push(...names)
    }
    if (approved.length) {
      // `approved` names are relative paths; a selected folder whose contents
      // were approved goes as a whole, because that is the unit main was sent.
      const contains = (p: string): boolean =>
        approved.includes(baseName(p)) || approved.some((a) => a.startsWith(`${baseName(p)}/`))
      const second = await send(chosen.filter(contains), approved)
      sum.uploaded.push(...(second?.data?.uploaded ?? []))
      sum.failed.push(...(second?.data?.failed ?? []))
      sum.leftover?.push(...(second?.data?.leftover ?? []))
      sum.incomplete?.push(...(second?.data?.incomplete ?? []))
      sum.cancelled ||= second?.data?.cancelled
      if (!second?.ok && second?.error && !second.data) sum.failed.push({ name: approved[0], error: second.error })
    }

    const done = sum.uploaded.length
    // Files a folder brings with it make the transfer larger than the number of
    // paths it was given, so the total is main's count when it sent one.
    const total = sum.total ?? chosen.length
    // One toast for how it ended. A Cancel that lands while a file is being
    // swapped into place lets that swap finish (see sftpUpload), so "cancelled"
    // and "uploaded" can both be true — said as what actually happened.
    if (sum.cancelled)
      toast(
        !done
          ? t('panel.files.upload.cancelled')
          : done === total
            ? t('panel.files.upload.finishedBeforeCancel')
            : t('panel.files.upload.partlyCancelled', { done, total, dir }),
        'info'
      )
    else if (done) toast(t('panel.files.upload.done', { count: done, dir }), 'ok')
    for (const f of sum.failed) {
      // The summary reports relative paths; the local item that produced one is
      // still in `chosen`, which is what makes a per-file (or per-folder) retry
      // possible. A nested path has no entry in `chosen` itself, so no retry.
      const local = chosen.find(
        (x) => baseName(x) === f.name || f.name.startsWith(`${baseName(x)}/`)
      )
      toast(
        fileFailure('upload', f.name, dir, f.error),
        'error',
        local
          ? { label: t('panel.files.tryAgain'), run: () => setQueue((q) => [...q, { kind: 'upload', paths: [local], dir }]) }
          : undefined
      )
    }
    // A new copy leaves the target untouched until it is complete (see
    // sftpUpload), so what a cancel or failure can leave is a temporary copy —
    // named whenever removing one failed — or, for a file the user agreed to
    // overwrite in place, the file itself, part-written.
    reportLeftover(sum.leftover, 'server')
    if (sum.incomplete?.length)
      toast(
        sum.incomplete.length === 1
          ? t('panel.files.upload.incompleteOne', { names: sum.incomplete.join(', ') })
          : t('panel.files.upload.incompleteMany', { names: sum.incomplete.join(', ') }),
        'error'
      )
    if (!sum.cancelled && !done && !sum.failed.length && !again.length)
      toast(
        res?.error
          ? t('panel.files.upload.nothingDetail', { dir, error: res.error })
          : t('panel.files.upload.nothing', { dir }),
        'error',
        {
          label: t('panel.files.upload.chooseFiles'),
          run: () => void pickAndUpload()
        }
      )
  }

  const pickAndUpload = async (): Promise<void> => {
    const picked = await window.opsmaxx?.dialog.openUpload()
    if (picked?.length) upload(picked)
  }

  /** A folder is sent like a file: main walks it and recreates it here. */
  const pickAndUploadFolder = async (): Promise<void> => {
    const dir = await window.opsmaxx?.dialog.openUploadDir()
    if (dir) upload([dir])
  }

  /**
   * Save a file or folder into a folder the user picks.
   *
   * The folder comes from the OS picker in main, and main refuses a download
   * into any folder that did not. A folder is recreated under its own name and
   * walked by main; a file lands directly in the picked folder.
   */
  const download = async (e: SftpEntry): Promise<void> => {
    const remote = join(path, e.name)
    const dir = await window.opsmaxx?.dialog.pickDownloadFolder()
    if (dir) setQueue((q) => [...q, { kind: 'download', remotes: [remote], dir }])
  }

  const runDownload = async ({ remotes, dir }: { remotes: string[]; dir: string }): Promise<void> => {
    const name = (r: string): string => r.split('/').pop() ?? r
    const first = name(remotes[0])
    setProgress({ key, name: first, transferred: 0, total: 0, index: 1, count: remotes.length, direction: 'down' })
    let res = await window.opsmaxx?.sftp.download(key, remotes, dir)
    if (!res?.ok && /not connected/i.test(res?.error ?? '') && (await reconnectSftp())) {
      res = await window.opsmaxx?.sftp.download(key, remotes, dir)
    }
    const saved = res?.data?.saved ?? []
    const failed = res?.data?.failed ?? []
    if (saved.length)
      toast(
        saved.length === 1
          ? t('panel.files.download.savedOne', { name: saved[0], dir })
          : t('panel.files.download.savedMany', { count: saved.length, dir }),
        'ok'
      )
    for (const f of failed) {
      const remote = remotes.find((r) => name(r) === f.name)
      toast(
        fileFailure('download', f.name, remote ? remote.slice(0, -f.name.length - 1) || '/' : path, f.error),
        'error',
        remote
          ? { label: t('panel.files.tryAgain'), run: () => setQueue((q) => [...q, { kind: 'download', remotes: [remote], dir }]) }
          : undefined
      )
    }
    reportLeftover(res?.data?.leftover, 'local')
    if (res?.data?.cancelled) toast(t('panel.files.download.cancelled'), 'info')
    else if (!saved.length && !failed.length)
      toast(
        res?.error
          ? t('panel.files.download.nothingDetail', { error: res.error })
          : t('panel.files.download.nothing'),
        'error'
      )
  }

  // Pressed, and not yet answered. Main returns at once even on a stalled link,
  // so this is normally a flicker — but a button that looks unpressed after a
  // click invites a second one.
  const [cancelling, setCancelling] = useState(false)
  const cancelTransfer = (): void => {
    setCancelling(true)
    void window.opsmaxx?.sftp.cancel(key)
  }

  // One transfer at a time: they share the single cached SFTP channel. What
  // arrives meanwhile — a second drop, the Upload button, a Download — waits
  // here in order. It used to be dropped on the floor, with nothing said.
  useEffect(() => {
    if (running || !queue.length) return
    const [next, ...rest] = queue
    setQueue(rest)
    setRunning(next)
    void (next.kind === 'upload' ? runUpload(next) : runDownload(next)).finally(() => {
      setProgress(null)
      setCancelling(false)
      setRunning(null)
    })
    // runUpload and runDownload are rebuilt every render; the queue is what
    // decides when the next one starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue, running])

  const onDrop = (ev: React.DragEvent): void => {
    ev.preventDefault()
    setDropping(false)
    const paths = Array.from(ev.dataTransfer.files)
      .map((f) => window.opsmaxx?.sftp.pathFor(f))
      .filter((p): p is string => !!p)
    if (paths.length) upload(paths)
  }

  /** The entry's absolute path, on this machine or the server, on the clipboard. */
  const copyPath = (e: SftpEntry): void => {
    const full = join(path, e.name)
    window.opsmaxx?.clipboard.write(full)
    toast(t('panel.files.copiedPath', { path: full }))
  }

  const menu = (e: SftpEntry): MenuEntry[] => [
    ...(!e.dir
      ? [
          { label: t('panel.files.menu.openInline'), icon: <Edit3 size={14} />, onClick: () => void openFile(e) },
          {
            label: editorCommand ? t('panel.files.openIn', { editor: editorCommand }) : t('panel.files.menu.openDefault'),
            icon: <ExternalLink size={14} />,
            onClick: () => void openExternally(e)
          }
        ]
      : []),
    { label: t('panel.files.menu.rename'), icon: <Edit3 size={14} />, onClick: () => setRenaming(e.name) },
    {
      label: e.dir ? t('panel.files.menu.downloadFolder') : t('panel.files.menu.download'),
      icon: <Download size={14} />,
      onClick: () => void download(e)
    },
    { label: t('panel.files.menu.copyPath'), icon: <Copy size={14} />, onClick: () => copyPath(e) },
    { separator: true, label: '' },
    { label: t('common.delete'), icon: <Trash2 size={14} />, danger: true, onClick: () => void remove(e) }
  ]

  const parts = path === '/' ? [] : path.split('/').filter(Boolean)
  const parent = parts.length > 0 ? `/${parts.slice(0, -1).join('/')}` : null

  /**
   * The parent, written the way every shell and file manager writes it.
   *
   * The breadcrumb above can already go up, but `..` is the notation people
   * arrive with — from `ls`, from Finder, from every SFTP client — and its
   * absence is the kind of small unfamiliarity that makes a tree feel like
   * somebody else's idea of a filesystem.
   *
   * Only `..`, not `.`: it is the one that DOES something. A row for the
   * directory you are already looking at is a control that cannot be pressed,
   * and `ls` prints it because `ls` prints entries, not because anyone
   * navigates to it.
   *
   * Filtered out while searching, because it matches no query and a stray `..`
   * on top of three results reads as a result.
   */
  const upRow: SftpEntry | null =
    parent !== null && query.trim() === ''
      ? { name: '..', dir: true, link: false, size: 0, mtime: 0, perms: '' }
      : null

  const visible = entries.filter((e) => e.name.toLowerCase().includes(query.toLowerCase()))

  return (
    <div
      className="content"
      style={{
        paddingTop: 0,
        outline: dropping ? '2px dashed var(--accent)' : undefined,
        outlineOffset: -4
      }}
      onDragOver={(ev) => {
        // Without this the window would try to navigate to the dropped file.
        ev.preventDefault()
        setDropping(true)
      }}
      onDragLeave={(ev) => {
        if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setDropping(false)
      }}
      onDrop={onDrop}
    >
      <div className="viewbar" style={{ margin: '0 -6px 8px', paddingLeft: 6, paddingRight: 6 }}>
        <button className="icon-btn" onClick={() => void list('/')} title={t('panel.files.root')}>
          <Home size={15} />
        </button>
        {/* Click the trail to type a path.
            Crumbs are for walking a tree you are exploring; an administrator
            who already knows they want /etc/postgresql should not have to walk
            there. Editing turns the same strip into a field, which is where
            everyone looks for it — the address bar of a browser, the path bar
            of a file manager. */}
        {editingPath === null ? (
          <div
            className="row"
            style={{ gap: 2, flex: 1, overflow: 'hidden', cursor: 'text' }}
            title={t('panel.files.typePath')}
            onClick={() => setEditingPath(path)}
          >
            {parts.map((p, i) => (
              <span key={i} className="row" style={{ gap: 2 }}>
                <ChevronRight size={13} className="faint" />
                <button
                  className="btn ghost sm"
                  onClick={(ev) => {
                    ev.stopPropagation()
                    void list('/' + parts.slice(0, i + 1).join('/'))
                  }}
                >
                  {p}
                </button>
              </span>
            ))}
            {parts.length === 0 && <span className="faint mono">/</span>}
          </div>
        ) : (
          <input
            className="input mono"
            style={{ flex: 1, height: 26 }}
            autoFocus
            aria-label={t('panel.files.pathLabel')}
            value={editingPath}
            onChange={(ev) => setEditingPath(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter') {
                const target = editingPath.trim()
                setEditingPath(null)
                // A path that does not exist reports itself through the usual
                // failure banner rather than being validated here, so the
                // message says what the server said.
                if (target !== '') void list(target.startsWith('/') ? target : `/${target}`)
              }
              if (ev.key === 'Escape') setEditingPath(null)
            }}
            onBlur={() => setEditingPath(null)}
          />
        )}
        {/* Follow the terminal.
            Three visual states, not two. `active` means a directory is
            actually arriving; a link that is on but has heard nothing is lit
            no differently from one that is off, because a control that looks
            on and does nothing is the defect this path exists to fix.

            Not `disabled` when following is impossible: a disabled button
            swallows the click and the explanation with it. `aria-disabled`
            plus the muted styling says the same thing to a screen reader and
            to the eye, and the click still lands — on the reason, and on the
            one setting that fixes it. */}
        <button
          className={clsx('icon-btn', following && 'active')}
          style={follow.can ? undefined : { opacity: 0.45 }}
          aria-disabled={!follow.can}
          aria-label={t('panel.files.follow.label')}
          aria-pressed={follow.can ? linked : undefined}
          title={
            !follow.can
              ? follow.why
              : !linked
                ? canAsk && !termCwd
                  ? t('panel.files.follow.linkAndAsk')
                  : t('panel.files.follow.link')
                : termCwd
                  ? t('panel.files.follow.following', { cwd: termCwd })
                  : canAsk
                    ? t('panel.files.follow.ask')
                    : t('panel.files.follow.unlink', { why: follow.why })
          }
          onClick={() => {
            // A reason on a tooltip is a reason nobody on a keyboard ever
            // reads, and nobody reads one before clicking anyway. Say it when
            // they ask for the thing it prevents.
            if (!follow.can) return toast(follow.why, 'error', follow.fix)
            const asking = canAsk && !termCwd
            // Linked to a shell that has not been asked (focus moved, or the
            // terminal reconnected): the click asks rather than unlinking.
            if (linked && !asking) return setLinked(false)
            setLinked(true)
            if (asking) {
              ask()
              toast(t('panel.files.follow.asked'), 'info')
            } else if (follow.why) toast(follow.why, 'error', follow.fix)
          }}
        >
          <Link2 size={15} />
        </button>
        {/* The only way a path reaches the terminal. Browsing used to type a
            `cd` per click; this types one, when asked. */}
        <button
          className="icon-btn"
          style={cdBlocked ? { opacity: 0.45 } : undefined}
          aria-disabled={!!cdBlocked}
          aria-label={t('panel.files.cd.label')}
          title={cdBlocked || t('panel.files.cd.title', { path })}
          onClick={cdHere}
        >
          <SquareTerminal size={15} />
        </button>
        {/* A folder is being listed: the rows stay put and only this says so.
            Replacing them with a spinner is the "it refreshes" flash. */}
        {loading && entries.length > 0 && (
          <Loader2 size={13} className="spin faint" aria-hidden />
        )}
        <button className="icon-btn" title={t('common.refresh')} onClick={() => void list(path)}>
          <RefreshCw size={14} />
        </button>
        <button
          className="icon-btn"
          title={t('panel.files.newFolder')}
          aria-label={t('panel.files.newFolder')}
          onClick={() => setCreating(true)}
        >
          <FolderPlus size={14} />
        </button>
        <button
          className="icon-btn"
          title={t('panel.files.uploadMenuTitle')}
          aria-label={t('panel.files.upload')}
          aria-haspopup="menu"
          aria-expanded={uploadMenu !== null}
          onClick={(e) => setUploadMenu(e.currentTarget.getBoundingClientRect())}
        >
          <Upload size={14} />
        </button>
      </div>

      <div className="row" style={{ marginBottom: 8, gap: 6, position: 'relative' }}>
        <Search size={14} className="faint" style={{ position: 'absolute', left: 10 }} />
        <input
          className="input grow"
          style={{ paddingLeft: 30 }}
          placeholder={t('panel.files.filter')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      {progress && (
        <div className="row" style={{ marginBottom: queue.length ? 4 : 8, gap: 10 }}>
          {progress.direction === 'down' ? (
            <Download size={14} className="faint" aria-label={t('panel.files.downloading')} />
          ) : (
            <Upload size={14} className="faint" aria-label={t('panel.files.uploading')} />
          )}
          <span className="faint" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
            {progress.name}
            {progress.count > 1 ? ` · ${progress.index}/${progress.count}` : ''}
            {progress.total ? ` · ${bytes(progress.transferred)} / ${bytes(progress.total)}` : ''}
          </span>
          <div className="bar" style={{ flex: 1 }}>
            <span
              style={{
                width: `${progress.total ? Math.round((progress.transferred / progress.total) * 100) : 0}%`
              }}
            />
          </div>
          <button className="btn ghost sm" disabled={cancelling} onClick={cancelTransfer}>
            {cancelling ? t('panel.files.cancelling') : t('common.cancel')}
          </button>
        </div>
      )}

      {queue.length > 0 && (
        <div className="row faint" style={{ marginBottom: 8, gap: 10, fontSize: 'var(--fs-caption)' }} data-testid="transfer-queue">
          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {t('panel.files.queued', { count: queue.length, names: queueNames(queue) })}
          </span>
          <button className="btn ghost sm" onClick={() => setQueue([])}>
            {t('panel.files.clearQueue')}
          </button>
        </div>
      )}

      {loading && entries.length === 0 && (
        <div className="empty" style={{ height: 200 }}>
          <Loader2 size={22} className="spin" />
          <p>{t('panel.files.loadingPath', { path })}</p>
        </div>
      )}

      {error && !loading && (
        <div className="empty" style={{ height: 220 }}>
          <div className="empty-icon" style={{ color: 'var(--danger)' }}>
            <AlertTriangle size={22} />
          </div>
          <h3>{error.message}</h3>
          {error.detail && error.detail !== error.message && (
            <p className="mono selectable" style={{ fontSize: 11 }}>
              {error.detail}
            </p>
          )}
          <div className="row" style={{ gap: 8 }}>
            {error.fix && (
              <button className="btn primary" onClick={error.fix.run}>
                {error.fix.label}
              </button>
            )}
            <button className="btn" onClick={error.retry.run}>
              <RefreshCw size={14} /> {error.retry.label}
            </button>
          </div>
        </div>
      )}

      {!error && (entries.length > 0 || !loading) && (
        <div
          className="file-list"
          // Rows from the folder being left stay on screen for the round trip,
          // so the pane does not blank between two directories. They are not
          // clickable meanwhile: a row from the old folder must not be opened
          // against the new path.
          style={loading ? { pointerEvents: 'none' } : undefined}
        >
          {creating && (
            <div className="file-row">
              <span className="file-icon"><FolderPlus size={14} /></span>
              <input
                className="input"
                autoFocus
                style={{ height: 22, flex: 1, minWidth: 0 }}
                placeholder={t('panel.files.folderName')}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void createFolder()
                  if (e.key === 'Escape') setCreating(false)
                }}
                onBlur={() => void createFolder()}
              />
            </div>
          )}
          {upRow && (
            <div
              className="file-row"
              onDoubleClick={() => void list(parent as string)}
              data-testid="parent-row"
            >
              <span className="file-icon"><CornerLeftUp size={14} /></span>
              <span className="file-name mono">..</span>
            </div>
          )}
          {visible.map((e) => (
            <div
              key={e.name}
              className={clsx('file-row', e.dir && 'is-dir')}
              onDoubleClick={() => open(e)}
              onContextMenu={(ev) => {
                ev.preventDefault()
                setCtx({ x: ev.clientX, y: ev.clientY, entry: e })
              }}
            >
              {renaming === e.name ? (
                <input
                  className="input"
                  autoFocus
                  style={{ height: 22, flex: 1, minWidth: 0 }}
                  defaultValue={e.name}
                  // Selecting a word in the rename box is not a second click on
                  // the row; without this the double-click opens the file under
                  // the editor instead of renaming it.
                  onDoubleClick={(ev) => ev.stopPropagation()}
                  onKeyDown={(ev) => {
                    if (ev.key === 'Enter') void doRename(e, (ev.target as HTMLInputElement).value)
                    if (ev.key === 'Escape') setRenaming(null)
                  }}
                  onBlur={(ev) => void doRename(e, ev.target.value)}
                />
              ) : (
                <>
                  <span className="file-icon">
                    {e.dir ? (
                      <Folder size={14} style={{ color: 'var(--warn)' }} />
                    ) : e.link ? (
                      <Link2 size={14} className="faint" />
                    ) : (
                      <File size={14} className="faint" />
                    )}
                  </span>
                  <span className="file-name">{e.name}</span>
                  {!e.dir && <span className="file-size">{bytes(e.size)}</span>}
                  {/* The toolbar has Upload and Upload folder; this is the way
                      back, and the row is where the file is. Present for
                      folders too — main recreates the tree under the picked
                      folder. */}
                  <button
                    className="icon-btn file-dl"
                    title={t(e.dir ? 'panel.files.menu.downloadFolder' : 'panel.files.menu.download')}
                    aria-label={t(e.dir ? 'panel.files.menu.downloadFolder' : 'panel.files.menu.download')}
                    onClick={(ev) => {
                      ev.stopPropagation()
                      void download(e)
                    }}
                  >
                    <Download size={13} />
                  </button>
                </>
              )}
            </div>
          ))}
          {visible.length === 0 && (
            <EmptyState
              compact
              title={query ? t('panel.files.noMatchTitle') : t('panel.files.emptyTitle')}
              message={
                query
                  ? t('panel.files.noMatchMessage', { query })
                  : t('panel.files.emptyMessage')
              }
            />
          )}
        </div>
      )}

      {ctx && <ContextMenu x={ctx.x} y={ctx.y} entries={menu(ctx.entry)} onClose={() => setCtx(null)} />}

      {uploadMenu && (
        <ContextMenu
          x={uploadMenu.left}
          y={uploadMenu.bottom}
          anchor={uploadMenu}
          ariaLabel={t('panel.files.upload')}
          onClose={() => setUploadMenu(null)}
          entries={[
            {
              label: t('panel.files.uploadFiles'),
              icon: <Upload size={14} />,
              onClick: () => void pickAndUpload()
            },
            {
              label: t('panel.files.uploadFolder'),
              icon: <FolderUp size={14} />,
              onClick: () => void pickAndUploadFolder()
            }
          ]}
        />
      )}

      {overwrite && (
        <Modal
          title={
            overwrite.why === 'dir' || overwrite.why === 'owner'
              ? t('panel.files.overwrite.inPlaceTitle')
              : t('panel.files.overwrite.replaceTitle')
          }
          subtitle={overwrite.dir}
          // Closing an in-place question is a Skip: those files were the only
          // ones left, so there is nothing else to cancel.
          onClose={() => overwrite.answer(overwrite.why === 'dir' || overwrite.why === 'owner' ? 'skip' : 'cancel')}
          cancelLabel={overwrite.why === 'dir' || overwrite.why === 'owner' ? null : t('panel.files.overwrite.cancelAll')}
          footer={
            <button className="btn secondary size-28" onClick={() => overwrite.answer('skip')}>
              {t('common.skip')}
            </button>
          }
          confirm={{
            label:
              overwrite.why === 'dir' || overwrite.why === 'owner'
                ? t('panel.files.overwrite.inPlace')
                : t('panel.files.overwrite.overwrite'),
            destructive: true,
            onClick: () => overwrite.answer('overwrite')
          }}
        >
          <p style={{ marginTop: 0 }}>
            {overwrite.why === 'unchecked'
              ? t('panel.files.overwrite.unchecked', { dir: overwrite.dir })
              : overwrite.why === 'dir'
                ? t('panel.files.overwrite.dirNotWritable')
                : overwrite.why === 'owner'
                  ? t('panel.files.overwrite.owner')
                  : overwrite.names.length === 1
                    ? t('panel.files.overwrite.existsOne', { dir: overwrite.dir })
                    : t('panel.files.overwrite.existsMany', { dir: overwrite.dir })}
          </p>
          <ul className="mono" style={{ fontSize: 'var(--fs-identifier)', maxHeight: 180, overflow: 'auto' }}>
            {overwrite.names.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </Modal>
      )}

    </div>
  )
}

// ---- Demo (simulated) ------------------------------------------------------
const DEMO_TREE: Record<string, { name: string; dir: boolean; size: number; mtime: string; perms: string }[]> = {
  '/': [
    { name: 'etc', dir: true, size: 0, mtime: 'Apr 12', perms: 'drwxr-xr-x' },
    { name: 'home', dir: true, size: 0, mtime: 'Mar 02', perms: 'drwxr-xr-x' },
    { name: 'opt', dir: true, size: 0, mtime: 'Jan 20', perms: 'drwxr-xr-x' },
    { name: 'var', dir: true, size: 0, mtime: 'May 01', perms: 'drwxr-xr-x' }
  ],
  '/opt': [
    { name: 'app', dir: true, size: 0, mtime: 'May 08', perms: 'drwxr-xr-x' },
    { name: 'docker-compose.yml', dir: false, size: 2143, mtime: 'May 08', perms: '-rw-r--r--' },
    { name: '.env', dir: false, size: 512, mtime: 'May 08', perms: '-rw-------' }
  ],
  '/opt/app': [
    { name: 'src', dir: true, size: 0, mtime: 'May 07', perms: 'drwxr-xr-x' },
    { name: 'package.json', dir: false, size: 1820, mtime: 'May 07', perms: '-rw-r--r--' },
    { name: 'nginx.conf', dir: false, size: 3412, mtime: 'Apr 30', perms: '-rw-r--r--' },
    { name: 'server.js', dir: false, size: 9821, mtime: 'May 07', perms: '-rw-r--r--' }
  ]
}
const EDITORS = ['VS Code', 'Cursor', 'Sublime Text', 'Notepad++', 'System Default']

function DemoSftp(): React.JSX.Element {
  const t = useT()
  const setModal = useApp((s) => s.setModal)
  const [path, setPath] = useState('/opt/app')
  const [query, setQuery] = useState('')
  const [ctx, setCtx] = useState<{ x: number; y: number; name: string; dir: boolean } | null>(null)
  const entries = (DEMO_TREE[path] ?? []).filter((e) => e.name.toLowerCase().includes(query.toLowerCase()))
  const parts = path === '/' ? [] : path.split('/').filter(Boolean)

  // Everything in this pane is a fixture. Saying "(demo)" after the fact
  // explains nothing to someone who never chose a demo — the way out of it is
  // a real server, so that is the button.
  const notReal = (what: string): void =>
    toast(t('panel.files.demo.notReal', { what }), 'info', {
      label: t('panel.files.demo.addServer'),
      run: () => setModal('add-server')
    })

  const open = (e: { name: string; dir: boolean }): void => {
    if (e.dir) {
      const next = path === '/' ? `/${e.name}` : `${path}/${e.name}`
      if (DEMO_TREE[next]) setPath(next)
      else notReal(`${e.name}/`)
    } else notReal(e.name)
  }

  return (
    <div className="content" style={{ paddingTop: 0 }}>
      <div className="viewbar" style={{ margin: '0 -6px 8px', paddingLeft: 6, paddingRight: 6 }}>
        <button className="icon-btn" onClick={() => setPath('/')} title={t('panel.files.root')}>
          <Home size={15} />
        </button>
        <div className="row" style={{ gap: 2, flex: 1, overflow: 'hidden' }}>
          {parts.map((p, i) => (
            <span key={i} className="row" style={{ gap: 2 }}>
              <ChevronRight size={13} className="faint" />
              <button className="btn ghost sm" onClick={() => setPath('/' + parts.slice(0, i + 1).join('/'))}>
                {p}
              </button>
            </span>
          ))}
        </div>
        <span className="chip warn">{t('panel.files.demo.chip')}</span>
        {/* The only control in this pane that used to fail silently, in a pane
            whose entire design is "nothing works here, and it says so". */}
        <button className="btn sm" onClick={() => notReal(t('panel.files.upload'))}>
          <Upload size={13} /> {t('panel.files.upload')}
        </button>
      </div>

      <div className="row" style={{ marginBottom: 8, gap: 6, position: 'relative' }}>
        <Search size={14} className="faint" style={{ position: 'absolute', left: 10 }} />
        <input
          className="input grow"
          style={{ paddingLeft: 30 }}
          placeholder={t('panel.files.filter')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      <table className="table">
        <thead>
          <tr>
            <th style={{ width: '50%' }}>{t('panel.files.col.name')}</th>
            <th>{t('panel.files.col.size')}</th>
            <th>{t('panel.files.col.modified')}</th>
            <th>{t('panel.files.col.perms')}</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr
              key={e.name}
              style={{ cursor: 'pointer' }}
              onClick={() => open(e)}
              onContextMenu={(ev) => {
                ev.preventDefault()
                setCtx({ x: ev.clientX, y: ev.clientY, name: e.name, dir: e.dir })
              }}
            >
              <td>
                <span className="row" style={{ gap: 8 }}>
                  {e.dir ? <Folder size={15} style={{ color: 'var(--warn)' }} /> : <File size={15} className="faint" />}
                  {e.name}
                </span>
              </td>
              <td className="faint">{e.dir ? '—' : bytes(e.size)}</td>
              <td className="faint">{e.mtime}</td>
              <td className="mono faint">{e.perms}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {ctx && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          onClose={() => setCtx(null)}
          entries={[
            {
              label: t('panel.files.demo.download'),
              icon: <Download size={14} />,
              onClick: () => notReal(t('panel.files.demo.download'))
            },
            ...(!ctx.dir
              ? EDITORS.map((ed) => ({
                  label: t('panel.files.demo.openWith', { editor: ed }),
                  icon: <Edit3 size={14} />,
                  onClick: () => notReal(t('panel.files.demo.openWith', { editor: ed }))
                }))
              : []),
            { separator: true, label: '' },
            {
              label: t('common.delete'),
              icon: <Trash2 size={14} />,
              danger: true,
              onClick: () => notReal(t('common.delete'))
            }
          ]}
        />
      )}
    </div>
  )
}

/**
 * The Files view.
 *
 * `server` is optional: absent means this machine, which main serves from
 * node:fs behind the same channel and the same result shape. Deliberately not
 * a synthesized Server — see shared/execTarget.ts for why that row must not
 * exist.
 */
export function SftpView({ server, tabId }: { server?: Server; tabId?: string }): React.JSX.Element {
  if (!server) return <RealSftp server={undefined} tabId={tabId} />
  return server.demo === false ? <RealSftp server={server} tabId={tabId} /> : <DemoSftp />
}
