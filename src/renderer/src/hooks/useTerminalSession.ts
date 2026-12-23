import { useCallback, useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { SearchAddon } from '@xterm/addon-search'
import { useApp } from '../store/app'
import { runShortcut } from './useHotkeys'
import {
  evictPooledConnection,
  useSessionRecovery,
  type RecoveryState
} from './useSessionRecovery'
import { useResolvedTheme } from './useResolvedTheme'
import { resolveScheme, type TerminalScheme } from '../../../shared/terminalTheme'
import { parseOsc133, parseOsc7, REMOTE_INTEGRATION_BOOTSTRAP } from '../../../shared/shellIntegration'
import { parseOsc52 } from '../../../shared/osc52'
import { NO_PROMPT, applyMark, movementFor, isClickNotDrag, type PromptState } from '../lib/clickToMove'
import {
  HINT_MIN_PREFIX,
  createHintState,
  hintCommand,
  hintDismiss,
  hintKey,
  hintMatches,
  hintPrompt,
  pathCandidates,
  pathContext,
  resolveHintDir,
  type CommandHintState,
  type HintItem
} from '../lib/commandHint'
import { sshHopsFor } from '../lib/ssh'
import { LOCAL_TARGET } from '../../../shared/execTarget'
import type { TerminalTransport } from '../lib/transport'
import type { ClipboardImage, SftpEntry, SshAuth } from '../../../shared/ssh'
import { toast } from '../store/toast'
import { t } from '../lib/i18n'
// `dead` is read by classifyConnectionError, which matches English, and sits beside main's
// own English messages; it stays English and the card shows the translated classification.
import { englishT } from '../../../shared/i18n'

// The xterm primitives live here rather than in TerminalView because the hook
// is their only real consumer; TerminalView imports them back for the demo
// shell. The other direction would be a module cycle.

/**
 * The terminal palette: surface colours from the app's own tokens, the sixteen
 * ANSI slots fixed.
 *
 * All sixteen have to be named. xterm fills any slot this omits from its own
 * defaults, which are not this palette — so listing nine of them did not mean
 * "the rest inherit our styling", it meant seven colours came from somewhere
 * else entirely. Every bright except brightBlack was missing, which is the half
 * of the palette that `ls`, `git status` and most prompts actually reach for.
 *
 * The defaults are GitHub's dark set, matching the normals that were already
 * here, and a program that asks for red gets red in every theme. A theme may
 * still restate a slot as `--ansi-<slot>` in tokens.css -- OpsMaxx Light does,
 * because GitHub's dark whites and yellows are unreadable on a light ground.
 * The literal stays as the fallback, so a theme that says nothing keeps it.
 */
/**
 * The product name in the terminal banner, in the theme's accent-as-text colour.
 *
 * It was a fixed ANSI 80, the classic theme's teal, so every other theme opened
 * each session with a teal word. Read from --accent-ink at write time, which is
 * the token that is legible as text on the terminal's ground in every theme.
 */
export function brandBanner(): string {
  const hex = getComputedStyle(document.documentElement).getPropertyValue('--accent-ink').trim()
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (!m) return '\x1b[1mOpsMaxx\x1b[0m'
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16))
  return `\x1b[1;38;2;${r};${g};${b}mOpsMaxx\x1b[0m`
}

/**
 * Undo whatever modes the previous session's programs left switched on.
 *
 * A reconnect reuses the terminal, and a session that dies under a TUI — the
 * laptop slept, the vault locked — never gets to send the TUI's own teardown.
 * Mouse tracking was the visible one: xterm kept reporting every mouse move as
 * `ESC[<35;col;rowM`, the fresh shell's line editor ate the `ESC[<` and typed
 * the rest, and the line filled with `35;90;36M35;90;35M…` until the tab was
 * closed. The same leftovers hid the cursor, kept the alternate screen (no
 * scrollback), and left focus reports and application cursor keys on.
 *
 * DECSTR covers cursor, attributes, scroll region, keypad, cursor keys,
 * bracketed paste and focus reporting, but not mouse tracking or the alternate
 * screen, so those are reset by name. 1047 rather than 1049: 1049 restores a
 * saved cursor, which on the normal screen moves it up over the scrollback.
 */
export const RESET_STALE_MODES = '\x1b[!p\x1b[?1047l\x1b[?9;1000;1002;1003;1006;1016l'

export function themeFromCss(
  schemeId?: string,
  custom?: TerminalScheme[]
): Record<string, string> {
  const css = getComputedStyle(document.documentElement)
  const v = (n: string): string => css.getPropertyValue(n).trim()
  // `brightRed` reads `--ansi-bright-red`, and falls back to the default.
  const ansi = (slot: string, fallback: string): string =>
    v(`--ansi-${slot.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`) || fallback
  const base = {
    background: v('--bg-terminal'),
    foreground: v('--text'),
    cursor: v('--accent'),
    cursorAccent: v('--bg-terminal'),
    selectionBackground: v('--accent-soft'),
    black: ansi('black', '#0b0e14'),
    red: ansi('red', '#f85149'),
    green: ansi('green', '#3fb950'),
    yellow: ansi('yellow', '#d29922'),
    blue: ansi('blue', '#58a6ff'),
    magenta: ansi('magenta', '#a371f7'),
    cyan: ansi('cyan', '#22c7d6'),
    white: ansi('white', '#e6edf3'),
    brightBlack: ansi('brightBlack', '#6b7484'),
    brightRed: ansi('brightRed', '#ff7b72'),
    brightGreen: ansi('brightGreen', '#56d364'),
    brightYellow: ansi('brightYellow', '#e3b341'),
    brightBlue: ansi('brightBlue', '#79c0ff'),
    brightMagenta: ansi('brightMagenta', '#d2a8ff'),
    brightCyan: ansi('brightCyan', '#56d4dd'),
    brightWhite: ansi('brightWhite', '#f0f6fc')
  }

  const scheme = resolveScheme(schemeId, custom)
  if (!scheme) return base

  /**
   * A scheme replaces the sixteen, and its surface colours only if it has them.
   *
   * The split matters: an ANSI-only scheme keeps the app's own background and
   * foreground, so it sits correctly in both light and dark without shipping
   * two variants of itself. A scheme WITH a background is making a deliberate
   * choice about the surface — Solarized Light is not Solarized Dark with a
   * different ground — and overriding that would be worse than honouring it.
   */
  return {
    ...base,
    ...scheme.ansi,
    ...(scheme.background ? { background: scheme.background, cursorAccent: scheme.background } : {}),
    ...(scheme.foreground ? { foreground: scheme.foreground } : {}),
    ...(scheme.cursor ? { cursor: scheme.cursor } : {}),
    ...(scheme.selectionBackground ? { selectionBackground: scheme.selectionBackground } : {})
  }
}

// FitAddon throws "Cannot read properties of undefined (reading 'dimensions')"
// when the host has no layout box (0x0, e.g. a hidden/display:none tab). Only
// fit when the element is actually visible and sized.
export function safeFit(fit: FitAddon, host: HTMLDivElement): void {
  if (host.clientWidth > 0 && host.clientHeight > 0) {
    try {
      fit.fit()
    } catch {
      /* terminal not ready / detached */
    }
  }
}

// Robustly keep the terminal fitted to its container. Fits immediately, on the
// next frame, after a short delay (fonts/layout settle), on every resize, and
// whenever the element transitions hidden -> visible (background tab shown).
export function observeSize(
  fit: FitAddon,
  host: HTMLDivElement,
  onFit?: () => void
): () => void {
  const doFit = (): void => {
    safeFit(fit, host)
    if (host.clientWidth > 0) onFit?.()
  }
  doFit()
  const raf = requestAnimationFrame(doFit)
  const t = setTimeout(doFit, 80)
  const ro = new ResizeObserver(doFit)
  ro.observe(host)
  const io = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) doFit()
  })
  io.observe(host)
  return () => {
    cancelAnimationFrame(raf)
    clearTimeout(t)
    ro.disconnect()
    io.disconnect()
  }
}

/**
 * One step of tearing a terminal down, which must never stop the steps after it.
 *
 * React treats an error thrown from an effect cleanup as an unhandled one, so a
 * throw anywhere in the sequence silently abandons the rest of it. That is a bad
 * trade: the later steps are the ones that free memory, so an early failure is
 * precisely the moment a terminal should still be disposed rather than the one
 * at which it is abandoned. Logged rather than rethrown, because there is
 * nowhere better to put it — the pane is going away.
 */
export function teardownStep(what: string, step: () => void): void {
  try {
    step()
  } catch (err) {
    console.warn(`[terminal] teardown ${what} failed:`, err)
  }
}

/** The app's own monospace stack, which an empty `terminalFontFamily` means. */
export function appFontStack(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim()
}

export function createTerm(
  host: HTMLDivElement,
  fontSize: number,
  schemeId?: string,
  custom?: TerminalScheme[],
  fontFamily?: string,
  cursorBlink?: boolean
): { term: Terminal; fit: FitAddon; search: SearchAddon } {
  const term = new Terminal({
    // The setting, or the app's stack when it is empty. This read the CSS
    // token unconditionally until issue #35: the Settings dropdown offering
    // four fonts wrote nowhere, so the only font the terminal could ever use
    // was whatever `--font-mono` resolved to.
    fontFamily: fontFamily || appFontStack(),
    fontSize,
    lineHeight: 1.35,
    cursorBlink: cursorBlink !== false,
    allowProposedApi: true,
    theme: themeFromCss(schemeId, custom) as never,
    scrollback: 10000,
    // A program that captures the mouse — Claude Code, vim, htop — gets every
    // drag, so the terminal never selects. Elsewhere Shift-drag overrides
    // that; on macOS xterm.js has NO override unless this is on, so a Mac
    // user simply could not copy out of such a program. Option-drag now
    // selects, the way it does in iTerm2 and Terminal.app.
    macOptionClickForcesSelection: true
  })
  // Remote programs copy to this machine's clipboard through OSC 52. See
  // shared/osc52.ts for why it is write-only. Disposed with the terminal.
  // The setting is read per sequence, not at creation, so switching it off
  // covers terminals that are already open.
  term.parser.registerOscHandler(52, (data) => {
    if (useApp.getState().settings.terminalOsc52 === false) return true
    const text = parseOsc52(data)
    if (text !== null) window.opsmaxx?.clipboard.write(text)
    return true
  })
  const fit = new FitAddon()
  const search = new SearchAddon()
  term.loadAddon(fit)
  term.loadAddon(new WebLinksAddon())
  term.loadAddon(search)
  term.open(host)

  // xterm's default renderer builds DOM nodes for every cell, which is what
  // makes typing feel delayed on a busy screen. The GPU renderer draws to a
  // canvas instead. Loaded after open() because it needs a live element, and
  // guarded so a machine without working WebGL simply keeps the DOM renderer.
  void import('@xterm/addon-webgl')
    .then(({ WebglAddon }) => {
      const webgl = new WebglAddon()
      // A lost context (driver reset, GPU switch) must not leave a dead canvas.
      webgl.onContextLoss(() => webgl.dispose())
      term.loadAddon(webgl)
    })
    .catch(() => {
      /* no WebGL here — the DOM renderer still works */
    })

  safeFit(fit, host)
  return { term, fit, search }
}

// Clipboard (copy-on-select + paste) and terminal-aware shortcut routing.
// Only bindings the user has scoped to a terminal (clipboard, find) or to
// every context (Ctrl+Shift+P etc.) are intercepted; all other control keys —
// Ctrl+C/O/X/A/E/W/K/B and friends — pass through to the shell so nano, vim,
// bash line editing and Ctrl+C all behave normally.
export function setupTerminalUX(
  term: Terminal,
  host: HTMLDivElement,
  onFind?: () => void,
  onConfirmPaste?: (text: string, lines: number) => void,
  /**
   * Offer the clipboard's image to the session, resolving false when there is
   * none. Only passed where an image can be delivered (see
   * TerminalTransport.pasteImage); without it nothing below changes.
   */
  onImage?: () => Promise<boolean>,
  /**
   * The command hint's keys, when hints are on.
   *
   * Right/End and Esc are the only ones taken, and only while an offer is
   * actually showing — with no offer every key is the shell's, which is what
   * makes this invisible to anyone who does not use it. `active` reads a ref,
   * so the handler built once per pane always answers for the line as it is now.
   */
  hints?: {
    active: () => boolean
    complete: () => void
    dismiss: () => void
    move: (delta: number) => void
  }
): () => void {
  const copySel = (): void => {
    const sel = term.getSelection()
    if (sel) window.opsmaxx?.clipboard.write(sel)
  }
  // Every paste goes through here, whatever started it: the shortcut and
  // right-click read the clipboard themselves, and a DOM paste event (the
  // Edit menu, Cmd+V when the shortcut is unbound) hands over its own text.
  const guardedPaste = (t: string): void => {
    // No text may still be a screenshot.
    if (!t) {
      void onImage?.().catch(() => undefined)
      return
    }
    // A pasted block runs line by line the moment it lands. Confirm anything
    // multi-line so a stray paste cannot execute a script on a production box.
    //
    // A LONE \r is a line break too. xterm sends every line break of a paste
    // as a carriage return, which the shell takes as Enter, so "a\rb" runs
    // two commands exactly as "a\nb" does -- and it used to go straight
    // through, because only \n was looked for. One trailing break is still
    // allowed without asking (trimEnd), as it always was: that is a single
    // command copied with its newline.
    const lines = t.split(/\r\n|\r|\n/).filter((l) => l.length > 0)
    const multiline = /[\r\n]/.test(t.trimEnd())
    if (multiline && onConfirmPaste) {
      onConfirmPaste(t, lines.length)
      return
    }
    term.paste(t)
  }
  // Asynchronous: the clipboard is read through main (see the preload). The
  // text still arrives here and nowhere else.
  const paste = (): void => {
    void Promise.resolve(window.opsmaxx?.clipboard.read())
      .then((t) => guardedPaste(t ?? ''))
      .catch(() => undefined)
  }

  // The paste EVENT, taken before xterm sees it.
  //
  // xterm listens for 'paste' on its own helper textarea and sends the text
  // straight to the session, so any route that produces a DOM paste event --
  // Edit > Paste from the menu bar, or Cmd+V with the shortcut unbound -- went
  // around the confirmation entirely: "echo one\recho two" ran two commands
  // without a dialog. Captured on the host, which is an ancestor of that
  // textarea, so this runs first; stopping it here means xterm never pastes
  // it, and guardedPaste is the one path that does. term.paste() inside it
  // still brackets the text when the shell asked for bracketed paste.
  const onPasteEvent = (ev: ClipboardEvent): void => {
    ev.preventDefault()
    ev.stopPropagation()
    guardedPaste(ev.clipboardData?.getData('text/plain') ?? '')
  }
  host.addEventListener('paste', onPasteEvent, true)

  // onSelectionChange fires on every mouse move during a drag, and each copy
  // is a clipboard write across IPC to main. Coalesce to
  // the end of the gesture.
  let selTimer: ReturnType<typeof setTimeout> | null = null
  const selDisp = term.onSelectionChange(() => {
    if (selTimer) clearTimeout(selTimer)
    selTimer = setTimeout(copySel, 120)
  })

  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true
    // Every binding — clipboard, find, and the app shortcuts that must win
    // even inside a terminal — resolves through the user's shortcut map.
    // The 'terminal' context is what leaves shell control keys (Ctrl+K,
    // Ctrl+W, Ctrl+L …) untouched, so they still reach the remote host.
    if (runShortcut(e, 'terminal', { copy: copySel, paste, find: onFind })) {
      e.preventDefault()
      return false
    }
    // Ctrl+V is how Claude Code is asked to take an image -- on macOS too,
    // where Cmd+V is text. Remotely it reads the server's clipboard and finds
    // nothing, so with an image on this one the key offers that instead. With
    // no image it is the plain ^V it always was (vim's block select, a shell's
    // quoted insert), sent a clipboard read later.
    if (onImage && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'v') {
      e.preventDefault()
      const plain = (): void => term.input('\x16')
      void onImage().then((offered) => offered || plain(), plain)
      return false
    }
    /**
     * The hint's keys, and ONLY while an offer is showing.
     *
     * Right or End completes the line without running it, the way an inline
     * suggestion is accepted everywhere else; Esc takes it back. Enter is
     * NEVER intercepted here: it must run exactly what is on the line, and a
     * completion may not be able to swap a different command in under it.
     * Any key that moves the cursor or edits the line elsewhere drops the offer
     * instead of pretending the ghost still sits at the caret. Backspace is
     * left to the shell and re-offers from the shorter line, and modifiers are
     * not keys of their own.
     */
    if (hints && hints.active()) {
      const plain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey
      if (plain && e.key === 'Escape') {
        e.preventDefault()
        hints.dismiss()
        return false
      }
      if (plain && (e.key === 'Tab' || e.key === 'ArrowRight' || e.key === 'End')) {
        e.preventDefault()
        hints.complete()
        return false
      }
      if (plain && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault()
        hints.move(e.key === 'ArrowDown' ? 1 : -1)
        return false
      }
      if (['Shift', 'Control', 'Alt', 'Meta', 'Backspace'].includes(e.key)) return true
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        ['ArrowLeft', 'Home', 'PageUp', 'PageDown', 'Delete'].includes(e.key)
      ) {
        hints.dismiss()
      }
    }
    return true // everything else goes to the shell
  })

  // Right-click paste (PuTTY / MobaXterm style).
  const onCtx = (ev: MouseEvent): void => {
    ev.preventDefault()
    paste()
  }
  host.addEventListener('contextmenu', onCtx)

  return () => {
    if (selTimer) clearTimeout(selTimer)
    selDisp.dispose()
    host.removeEventListener('contextmenu', onCtx)
    host.removeEventListener('paste', onPasteEvent, true)
  }
}

/**
 * One live terminal bound to one transport.
 *
 * Two properties this hook exists to preserve, both load-bearing:
 *
 *  - the xterm instance outlives the session. It is built once per PANE and
 *    torn down only when the pane changes, so a reconnect keeps the
 *    scrollback — usually the thing you most want to read after a drop.
 *  - a reconnect is a `generation` bump, which re-runs exactly the same code
 *    path as the first connect rather than a second, subtly different one.
 *
 * So the two effects key on two different strings, never on the transport
 * object, which is rebuilt on every render of the component above: the
 * session on `transport.key`, which carries the saved record's revision, and
 * the terminal on `transport.paneKey`, which does not. Editing a server has
 * to redial without costing the user the scrollback of the pane they were
 * reading.
 */
/**
 * The completion menu: the suggestions for the current token and where the
 * caret is, so the panel can be drawn under it.
 *
 * Coordinates are CSS pixels relative to the terminal wrapper, measured at
 * commit time. The offer is recomputed on every keystroke, and any key that
 * moves the caret elsewhere retracts it, so those coordinates describe the
 * line as it is now.
 */
export interface HintOffer {
  items: HintItem[]
  selected: number
  left: number
  top: number
  cellH: number
  fontFamily: string
  fontSize: number
}

export function useTerminalSession(
  transport: TerminalTransport,
  hostRef: React.RefObject<HTMLDivElement | null>,
  onFind: () => void,
  onConfirmPaste: (text: string, lines: number) => void,
  tabId?: string,
  /**
   * Restored from the last run: do not dial until the user asks.
   *
   * The connect effect below runs on mount, and every tab in the app is mounted
   * at once -- background tabs are hidden, not unmounted. Restoring a window of
   * eight tabs would therefore open eight authenticated sessions because the
   * app launched. `reconnect` is the way out, and it is the same control a
   * dropped connection already offers.
   */
  dormant?: boolean,
  /** Ask before an image is copied to the server. See pasteImage below. */
  onConfirmImage?: (image: ClipboardImage) => void
): {
  termRef: React.RefObject<Terminal | null>
  searchRef: React.RefObject<SearchAddon | null>
  dead: string | null
  reconnect: () => void
  /** The automatic recovery run, when one is under way. */
  recovery: RecoveryState
  cancelRecovery: () => void
  /** Copy a confirmed image to the server and paste its path. */
  pasteImage: (png: Uint8Array) => Promise<void>
  /** The completion menu at this prompt, and where it sits. */
  hint: HintOffer | null
  /** Accept the menu row at `index` (defaults to the highlighted one). */
  acceptHint: (index?: number) => void
} {
  const setTabSession = useApp((s) => s.setTabSession)
  const setTabCwd = useApp((s) => s.setTabCwd)
  const fontSize = useApp((s) => s.settings.terminalFontSize)
  // Not the stored setting, which can be 'system': the concrete mode being
  // painted, so an OS-level flip under 'system' repaints open terminals too.
  const resolvedTheme = useResolvedTheme()
  const terminalScheme = useApp((s) => s.settings.terminalScheme)
  const customSchemes = useApp((s) => s.settings.terminalCustomSchemes)
  const fontFamily = useApp((s) => s.settings.terminalFontFamily)
  const cursorBlink = useApp((s) => s.settings.terminalCursorBlink !== false)
  // Read once at creation like the font size is, then re-applied by the effect
  // below — the session must survive a palette change, not be rebuilt by it.
  const schemeRef = useRef(terminalScheme)
  schemeRef.current = terminalScheme
  const customRef = useRef(customSchemes)
  customRef.current = customSchemes
  const fontFamilyRef = useRef(fontFamily)
  fontFamilyRef.current = fontFamily
  const cursorBlinkRef = useRef(cursorBlink)
  cursorBlinkRef.current = cursorBlink
  // Kept in refs so the zoom effect can reach the live terminal without
  // rebuilding it — recreating would drop the session.
  const termRef = useRef<Terminal | null>(null)
  // Where the shell says its editable input begins, from the OSC 133 marks.
  const promptRef = useRef<PromptState>(NO_PROMPT)
  // Read through a ref so toggling the setting reaches the live listener
  // without rebuilding the terminal and dropping the session.
  const clickToMove = useApp((s) => s.settings.terminalClickToMove === true)
  const clickToMoveRef = useRef(clickToMove)
  clickToMoveRef.current = clickToMove
  /** Everything the hint logic knows, kept off React's render path. */
  const hintRef = useRef<CommandHintState>(createHintState())
  /** Rows in the open completion menu, and which one is highlighted. */
  const hintItemsRef = useRef<HintItem[]>([])
  const hintSelectedRef = useRef(0)
  /** Invalidates in-flight directory listings when the line or menu changes. */
  const hintSeqRef = useRef(0)
  const hintCwdRef = useRef<string | null>(tabId ? useApp.getState().tabCwd[tabId] ?? null : null)
  const hintHomeRef = useRef<string | null>(null)
  const hintSftpKeyRef = useRef<string | null>(null)
  const hintSftpOpeningRef = useRef<Promise<string | null> | null>(null)
  const hintSftpBlockedRef = useRef(false)
  const pathCacheRef = useRef(new Map<string, SftpEntry[]>())
  /** This session ever printed an input mark; false means no hint can work here. */
  const sawInputMarkRef = useRef(false)
  /** The no-integration notice has been said; once per session. */
  const hintPrereqSaidRef = useRef(false)
  /** Printable characters folded without a mark, counting toward the notice. */
  const hintPrereqCharsRef = useRef(0)
  const [hint, setHint] = useState<HintOffer | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const searchRef = useRef<SearchAddon | null>(null)
  const sessionRef = useRef<string | null>(null)

  // Font size is read once at creation; later changes are applied below.
  const initialFontSize = useRef(fontSize)

  /**
   * Where the ghost goes, in pixels relative to the terminal wrapper.
   *
   * Measured from the PROMPT's input mark plus the typed characters, not from
   * the live cursor: `onData` fires as the key is pressed, before the shell has
   * echoed it back, so the cursor on screen is still one or more characters
   * behind what the user has typed. The input column is fixed at the B mark, so
   * adding the length is right the moment the key is folded.
   *
   * Hidden when the prompt is scrolled out of view, or when the suggestion
   * would wrap onto the next row: wrapping the ghost correctly needs one span
   * per row, and a suggestion that long is rare enough that the bar's old
   * ambiguity was worse than simply not drawing it.
   */
  const hintAnchor = (typed: number): Omit<HintOffer, 'items' | 'selected'> | null => {
    const term = termRef.current
    const host = hostRef.current
    const wrap = host?.parentElement
    const screen = host?.querySelector('.xterm-screen') as HTMLElement | null
    const prompt = promptRef.current
    if (!term || !wrap || !screen || prompt.inputRow === null || prompt.inputCol === null) return null
    const buf = term.buffer.active
    const cols = term.cols
    const start = prompt.inputCol + typed
    const row = prompt.inputRow + Math.floor(start / cols) - buf.viewportY
    if (row < 0 || row >= term.rows) return null
    const wr = wrap.getBoundingClientRect()
    const sr = screen.getBoundingClientRect()
    const cellW = sr.width / cols
    const cellH = sr.height / term.rows
    return {
      left: sr.left - wr.left + (start % cols) * cellW,
      top: sr.top - wr.top + row * cellH,
      cellH,
      fontFamily: term.options.fontFamily ?? 'monospace',
      fontSize: term.options.fontSize ?? 13
    }
  }

  const publishHint = (): void => {
    const items = hintItemsRef.current
    if (!items.length) {
      setHint(null)
      return
    }
    const anchor = hintAnchor(hintRef.current.typed.length)
    if (!anchor) {
      setHint(null)
      return
    }
    const selected = Math.min(hintSelectedRef.current, items.length - 1)
    hintSelectedRef.current = selected
    setHint({ ...anchor, items, selected })
  }

  const hideHint = (): void => {
    hintSeqRef.current++
    hintItemsRef.current = []
    hintSelectedRef.current = 0
    setHint(null)
  }

  const ensureHintSftp = async (): Promise<string | null> => {
    if (hintSftpKeyRef.current) return hintSftpKeyRef.current
    if (hintSftpBlockedRef.current) return null
    if (hintSftpOpeningRef.current) return hintSftpOpeningRef.current
    const api = window.opsmaxx?.sftp
    const sid = sessionRef.current
    if (!api || !sid) return null
    const opening = (async (): Promise<string | null> => {
      const key = `hint-${sid}`
      const server = transport.serverId
        ? useApp.getState().servers.find((s) => s.id === transport.serverId)
        : undefined
      const cfg = server
        ? {
            sessionId: key,
            serverId: server.id,
            host: server.host,
            port: server.port,
            username: server.username,
            auth: (server.auth === 'password' || server.auth === 'agent'
              ? server.auth
              : 'key') as SshAuth,
            cols: 80,
            rows: 24,
            hops: sshHopsFor(server)
          }
        : LOCAL_TARGET
      const res = await api.connect(key, cfg)
      if (!res?.ok) {
        hintSftpBlockedRef.current = true
        return null
      }
      if (sid !== sessionRef.current) {
        void api.disconnect(key)
        return null
      }
      hintSftpKeyRef.current = key
      hintHomeRef.current = res.data?.home ?? null
      return key
    })()
    hintSftpOpeningRef.current = opening
    try {
      return await opening
    } finally {
      if (hintSftpOpeningRef.current === opening) hintSftpOpeningRef.current = null
    }
  }

  const fetchHintDir = async (dir: string, seq: number): Promise<void> => {
    let key = await ensureHintSftp()
    if (!key || seq !== hintSeqRef.current) return
    let res = await window.opsmaxx?.sftp.list(key, dir)
    if (!res?.ok && /not connected/i.test(res?.error ?? '')) {
      hintSftpKeyRef.current = null
      key = await ensureHintSftp()
      if (key) res = await window.opsmaxx?.sftp.list(key, dir)
    }
    if (seq !== hintSeqRef.current || !res?.ok || !res.data) return
    pathCacheRef.current.set(dir, res.data)
    const live = pathContext(hintRef.current.typed)
    if (!live) return
    const cwdNow = hintCwdRef.current ?? (tabId ? useApp.getState().tabCwd[tabId] ?? null : null)
    if (resolveHintDir(live, cwdNow, hintHomeRef.current) !== dir) return
    hintItemsRef.current = pathCandidates(live, res.data)
    publishHint()
  }

  const refreshHint = (next: CommandHintState): void => {
    const seq = ++hintSeqRef.current
    const ctx = pathContext(next.typed)
    if (!ctx) {
      hintItemsRef.current = hintMatches(next)
        .slice(0, 12)
        .map((value) => ({ value, label: value, kind: 'command' as const }))
      publishHint()
      return
    }
    const cwdNow = hintCwdRef.current ?? (tabId ? useApp.getState().tabCwd[tabId] ?? null : null)
    const dir = resolveHintDir(ctx, cwdNow, hintHomeRef.current)
    if (!dir) {
      hintItemsRef.current = []
      publishHint()
      if (!hintSftpKeyRef.current && !hintSftpOpeningRef.current) {
        void ensureHintSftp().then(() => {
          if (seq === hintSeqRef.current) refreshHint(hintRef.current)
        })
      }
      return
    }
    const cached = pathCacheRef.current.get(dir)
    if (cached) {
      hintItemsRef.current = pathCandidates(ctx, cached)
      publishHint()
      return
    }
    hintItemsRef.current = []
    publishHint()
    void fetchHintDir(dir, seq)
  }

  /**
   * Fold one chunk of user input into what is being typed.
   *
   * Only at a prompt the shell has marked: elsewhere the keys belong to a
   * program (vim, less, a `read -p`), and guessing at their meaning would put
   * words in the user's mouth. A line that was submitted, or killed, takes the
   * whole guess with it — if the prompt mark never arrives, a stale offer must
   * not outlive the line it described.
   *
   * When no input mark has ever arrived, no hint can work in this session and
   * the user is typing as if one were coming: say once why none will. The
   * failure mode this feature ships in otherwise is "I turned it on and
   * nothing ever happens", with nothing to say where to look.
   */
  const foldHint = (data: string): void => {
    const prompt = promptRef.current
    if (prompt.running) return
    if (prompt.inputRow === null) {
      // eslint-disable-next-line no-control-regex
      if (!sawInputMarkRef.current && !hintPrereqSaidRef.current && !/[\x00-\x1f\x7f]/.test(data)) {
        hintPrereqCharsRef.current += data.length
        if (hintPrereqCharsRef.current >= HINT_MIN_PREFIX) {
          hintPrereqSaidRef.current = true
          const remote = !!transport.serverId
          toast(
            remote
              ? t('hooks.terminalSession.hintsRemoteShell')
              : t('hooks.terminalSession.hintsLocalShell'),
            'info'
          )
        }
      }
      return
    }
    const state = hintRef.current
    if (data === '\r' || data === '\n' || data === '\x03' || data === '\x15') {
      hintRef.current = { ...state, typed: '', active: null }
      hideHint()
      return
    }
    const next = hintKey(state, data)
    hintRef.current = next
    hintSelectedRef.current = 0
    refreshHint(next)
  }

  /**
   * Put the highlighted suggestion on the line, without running it. Enter
   * stays the shell's, so completing is the only thing this ever does.
   */
  const completeHint = (index = hintSelectedRef.current): void => {
    const term = termRef.current
    const id = sessionRef.current
    const item = hintItemsRef.current[index] ?? hintItemsRef.current[0]
    if (!term || !id || !item) return
    const current = hintRef.current
    transport.write(id, '\x7f'.repeat(current.typed.length) + item.value)
    const next: CommandHintState = {
      ...current,
      typed: item.value,
      active: item.kind === 'command' ? item.value : null
    }
    hintRef.current = next
    hintItemsRef.current = []
    hintSelectedRef.current = 0
    setHint(null)
    term.focus()
    if (item.kind === 'dir' && pathContext(item.value)) refreshHint(next)
  }

  /** Keep the menu in step with the highlighted row for the history state. */
  const moveHint = (delta: number): void => {
    const items = hintItemsRef.current
    if (items.length < 2) return
    const next = (hintSelectedRef.current + delta + items.length) % items.length
    hintSelectedRef.current = next
    const item = items[next]
    if (item.kind === 'command') hintRef.current = { ...hintRef.current, active: item.value }
    publishHint()
  }

  /** Esc on the menu: take the highlighted history suggestion back and close. */
  const dismissHint = (): void => {
    const item = hintItemsRef.current[hintSelectedRef.current]
    if (item?.kind === 'command') {
      hintRef.current = hintDismiss({ ...hintRef.current, active: item.value })
    }
    hideHint()
  }

  /**
   * What the terminal's key handler is allowed to do about hints.
   *
   * A tiny interface rather than the state itself: the handler is built once per
   * pane, and reading the ref through these keeps it from answering for the
   * render that created it.
   */
  const hintApiRef = useRef({
    active: (): boolean => hintItemsRef.current.length > 0,
    complete: (): void => completeHint(),
    dismiss: (): void => dismissHint(),
    move: (delta: number): void => moveHint(delta)
  })
  hintApiRef.current.active = (): boolean => hintItemsRef.current.length > 0
  hintApiRef.current.complete = (): void => completeHint()
  hintApiRef.current.dismiss = (): void => dismissHint()
  hintApiRef.current.move = (delta: number): void => moveHint(delta)

  // Why the session ended, or null while it is alive. A closed session used to
  // leave a terminal that could not be typed into and could not be brought
  // back — the only way out was closing the tab and opening the server again.
  const [dead, setDead] = useState<string | null>(
    dormant ? t('hooks.terminalSession.restored') : null
  )
  // Bumped to rebuild the session. The effect already tears everything down on
  // cleanup, so a reconnect is the same code path as the first connect.
  const [generation, setGeneration] = useState(0)
  // This session reached `ready`. The unambiguous success signal, and the only
  // one there is: `dead` going null happens the moment an attempt is STARTED,
  // so automatic recovery cannot tell a working session from an in-flight one
  // without it.
  const [online, setOnline] = useState(false)

  // Identity of the PANE, which is deliberately not `transport.key`.
  //
  // `key` carries the saved record's revision so that editing a server
  // redials. Keying the terminal on it too meant an edit also DISPOSED the
  // xterm, and a password rotation silently took the scrollback with it. The
  // session is what an edit invalidates; the pane is not.
  const paneKey = transport.paneKey ?? transport.key

  // The terminal is built once per pane. Rebuilding it on a reconnect would
  // throw away the scrollback, so it deliberately outlives the session.
  useEffect(() => {
    if (!hostRef.current) return
    const { term, fit, search } = createTerm(
      hostRef.current,
      initialFontSize.current,
      schemeRef.current,
      customRef.current,
      fontFamilyRef.current,
      cursorBlinkRef.current
    )
    termRef.current = term
    fitRef.current = fit
    searchRef.current = search
    const disposeUX = setupTerminalUX(
      term,
      hostRef.current,
      () => onFind(),
      (text, lines) => onConfirmPaste(text, lines),
      transport.pasteImage && onConfirmImage
        ? async () => {
            if (!sessionRef.current) return false
            const image = await window.opsmaxx?.clipboard.readImage()
            if (!image) return false
            onConfirmImage(image)
            return true
          }
        : undefined,
      hintApiRef.current
    )

    // Report cwd changes to the store (for SFTP follow) if the shell emits
    // OSC 7 on each prompt. Harmless when it doesn't — and a local zsh with
    // add-zsh-hook emits it exactly like a remote one, so this works for local
    // tabs with no extra wiring.
    const oscDisp = term.parser.registerOscHandler(7, (data) => {
      const p = parseOsc7(data)
      if (p) {
        hintCwdRef.current = p
        if (tabId) setTabCwd(tabId, p)
      }
      return true
    })

    /**
     * OSC 133 prompt marks, beside the OSC 7 one and for the same reason: a
     * shell that emits them gets the features that need them, and one that does
     * not is unaffected.
     *
     * `133;B` is the only mark that records a position, and it records where the
     * cursor is when the shell has finished printing its prompt — which is
     * exactly where the user's typing starts, whatever the prompt contains and
     * however many lines it took. Nothing on screen can tell you that, which is
     * why click-to-move without this can only guess.
     *
     * Kept in a ref, not state: it changes on every prompt, and re-rendering the
     * terminal host once per command would be a pointless cost.
     */
    const promptDisp = term.parser.registerOscHandler(133, (data) => {
      const mark = parseOsc133(data)
      if (mark) {
        // Where the PREVIOUS prompt's input began, captured before this mark
        // can invalidate it. That position — not the prompt's text — is what
        // says where the finished command line starts, whatever the prompt is.
        const prevInput = mark.kind === 'prompt-start' ? promptRef.current : null
        promptRef.current = applyMark(promptRef.current, mark, {
          row: term.buffer.active.baseY + term.buffer.active.cursorY,
          col: term.buffer.active.cursorX,
          // Recorded with the mark: a resize rewraps the buffer and moves the
          // row this points at, so the width it was taken at is what tells the
          // click handler the position is stale.
          cols: term.cols
        })
        if (mark.kind === 'input-start') sawInputMarkRef.current = true
        if (mark.kind === 'prompt-start') {
          /**
           * A new prompt ends the previous command line. It sits on the
           * previous prompt's input row, from the input column on. Read from
           * the buffer rather than from the keys typed, for two reasons: the
           * keys do not say where the line started, and a command still has to
           * be learned when it was recalled with the up arrow or completed by
           * the shell. The mark finds the start, so any prompt style works —
           * a `$`, a `#`, a coloured line, starship, p10k — and the output
           * between the prompts is never mistaken for a command.
           */
          let learned = hintRef.current
          // A resize rewraps the buffer and moves the row, so a mark taken at
          // another width points at nothing.
          if (
            prevInput &&
            prevInput.inputRow !== null &&
            prevInput.inputCol !== null &&
            (prevInput.cols === null || prevInput.cols === term.cols)
          ) {
            const buffer = term.buffer.active
            const line = buffer.getLine(prevInput.inputRow)
            // A wrapped row is one reading of a line that is already longer
            // than the screen wants to show. Learning the first row alone
            // would remember a command cut off at the margin, and offering
            // that is worse than offering nothing.
            if (line && !line.isWrapped && !buffer.getLine(prevInput.inputRow + 1)?.isWrapped) {
              // A start COLUMN, not a string offset: a wide character in the
              // prompt must not shift the cut.
              learned = hintCommand(learned, line.translateToString(true, prevInput.inputCol).trim())
            }
          }
          hintRef.current = hintPrompt(learned)
          hideHint()
        }
      }
      // False, not true: this is an observation, and other handlers (or xterm's
      // own future support) should still see the sequence.
      return false
    })

    const host = hostRef.current

    /**
     * Click to move the shell's cursor.
     *
     * Geometry from `.xterm-screen`, NOT `.xterm-rows`: the latter is built by
     * xterm's DOM renderer and removed when the WebGL addon attaches, and this
     * app loads WebGL by async dynamic import — so both renderers are live
     * paths depending on timing and GPU support, and only `.xterm-screen` is
     * present on either. Both renderers size it to the grid, and xterm's own
     * DOM renderer computes cell width as exactly this ratio.
     *
     * mouseup rather than mousedown, so a drag can be told from a click: taking
     * the gesture on press would make text unselectable, which is a far worse
     * regression than this is an improvement.
     */
    let downAt: { x: number; y: number } | null = null
    const onDown = (e: MouseEvent): void => {
      downAt = e.button === 0 ? { x: e.clientX, y: e.clientY } : null
    }
    const onUp = (e: MouseEvent): void => {
      const start = downAt
      downAt = null
      // Left button only. The same host already binds contextmenu to paste, so
      // acting on any button would move the cursor on a right-click paste too.
      if (!start || e.button !== 0) return
      if (!clickToMoveRef.current) return
      if (!isClickNotDrag(start, { x: e.clientX, y: e.clientY })) return
      // A selection is a selection even when the pointer barely moved.
      if (term.getSelection()) return

      const screen = host.querySelector('.xterm-screen') as HTMLElement | null
      if (!screen) return
      const rect = screen.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const cellW = rect.width / term.cols
      const cellH = rect.height / term.rows
      if (!Number.isFinite(cellW) || !Number.isFinite(cellH) || cellW <= 0 || cellH <= 0) return

      const col = Math.floor((e.clientX - rect.left) / cellW)
      const viewRow = Math.floor((e.clientY - rect.top) / cellH)
      if (col < 0 || col >= term.cols || viewRow < 0 || viewRow >= term.rows) return

      const buf = term.buffer.active
      const seq = movementFor({
        click: { row: buf.viewportY + viewRow, col },
        cursor: { row: buf.baseY + buf.cursorY, col: buf.cursorX },
        prompt: promptRef.current,
        cols: term.cols,
        normalScreen: buf.type === 'normal',
        mouseReporting: term.modes.mouseTrackingMode !== 'none',
        applicationCursorKeys: term.modes.applicationCursorKeysMode
      })
      if (!seq) return
      const id = sessionRef.current
      if (id) transport.write(id, seq)
    }
    host.addEventListener('mousedown', onDown)
    host.addEventListener('mouseup', onUp)

    // Resizes reach whichever session is current, or nothing at all while the
    // terminal is sitting dead between sessions.
    const disposeSize = observeSize(fit, host, () => {
      const id = sessionRef.current
      if (id) transport.resize(id, term.cols, term.rows)
    })

    return () => {
      // `term.dispose()` is the step that hands the memory back: the terminal's
      // DOM, its canvas, its WebGL context and up to 10,000 lines of scrollback.
      // Every step before it is a subscription tear-down that can itself throw —
      // the `dimensions` read seen in the field is one of xterm's own render
      // services reaching a service dispose has already let go — and a throw
      // there used to skip `term.dispose()` entirely, leaking the terminal for as
      // long as the pane stayed open. Each step is isolated, and the dispose runs
      // last and always runs.
      teardownStep('observeSize', disposeSize)
      teardownStep('terminalUX', disposeUX)
      teardownStep('osc7', () => oscDisp.dispose())
      teardownStep('osc133', () => promptDisp.dispose())
      host.removeEventListener('mousedown', onDown)
      host.removeEventListener('mouseup', onUp)
      termRef.current = null
      fitRef.current = null
      searchRef.current = null
      teardownStep('terminal', () => term.dispose())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneKey])

  // The session, which can be torn down and rebuilt under the same terminal.
  // Bumping `generation` reconnects.
  useEffect(() => {
    const term = termRef.current
    if (!term) return
    const hintCache = pathCacheRef.current
    // A restored tab waits. `generation` is what lifts it: pressing Reconnect
    // bumps it, which is the same code path as a first connect.
    if (dormant && generation === 0) return
    // crypto.randomUUID rather than Math.random: this id is what incoming
    // events are matched against to decide whether they belong to the live
    // session or a torn-down one, so a collision routes another session's
    // output into this terminal. Math.random makes no promise about
    // collisions across rapid reconnects, and the secure generator costs
    // nothing here.
    const sessionId = `sess-${transport.key}-${crypto.randomUUID()}`
    sessionRef.current = sessionId
    setOnline(false)
    // A reconnect is a different shell: whether its marks ever arrived, and
    // whether this session already heard why none would, both start over.
    sawInputMarkRef.current = false
    hintPrereqSaidRef.current = false
    hintPrereqCharsRef.current = 0
    hintRef.current = hintPrompt(hintRef.current)
    hintCwdRef.current = tabId ? useApp.getState().tabCwd[tabId] ?? null : null
    hintHomeRef.current = null
    hintSftpBlockedRef.current = false
    pathCacheRef.current.clear()
    hideHint()

    if (generation > 0) term.write(RESET_STALE_MODES + '\r\n')
    term.writeln(brandBanner())
    term.writeln(
      t('hooks.terminalSession.connecting', {
        title: `\x1b[1m${transport.title}\x1b[0m`,
        endpoint: transport.endpoint
      })
    )

    /**
     * The remote shell is asked for its marks here, once.
     *
     * Only SSH has a serverId, and only when the setting is on: the line is
     * typed into somebody else's session, so it is a decision rather than a
     * side effect of connecting. `ready` is the closest thing to "the shell is
     * running" this transport reports.
     */
    let askedForMarks = false
    /**
     * The integration line is typed into the shell, so the pty echoes it back.
     * Withhold that echo until the first mark the line itself prints, then
     * clear the prompt line and show the marks onward. Otherwise every SSH
     * connection opens with a wall of shell code above the prompt.
     */
    // eslint-disable-next-line no-control-regex
    const FIRST_MARK = /\x1b\]133;|\x1b\]7;/
    let echoPending: string | null = null
    let echoTimer: ReturnType<typeof setTimeout> | null = null
    const releaseEcho = (): void => {
      if (echoTimer) {
        clearTimeout(echoTimer)
        echoTimer = null
      }
      const pending = echoPending
      echoPending = null
      if (pending === null) return
      const i = FIRST_MARK.exec(pending)?.index ?? -1
      const visible = i >= 0 ? `\r\x1b[2K${pending.slice(i)}` : pending
      term.write(visible, () => transport.ack?.(sessionId, pending.length))
    }
    const offData = transport.onData(sessionId, (d) => {
      // xterm calls back once the chunk has been parsed into the buffer. Main
      // stops reading the pty when too many code units are outstanding, so
      // this is what unblocks it — without the callback the window never
      // reopens and a large `cat` stalls forever after the first burst.
      //
      // `d.length` is UTF-16 code units, which is what main counts on the way
      // out. Never a byte count: the two disagree on every non-ASCII character
      // and the difference is an unrepayable deficit that wedges the session.
      if (echoPending !== null) {
        echoPending += d
        if (!FIRST_MARK.test(echoPending)) return
        releaseEcho()
        return
      }
      term.write(d, () => transport.ack?.(sessionId, d.length))
    })
    const offStatus = transport.onStatus(sessionId, (s) => {
      if (s.phase === 'progress') {
        if (s.line) term.writeln(s.line)
      } else if (s.phase === 'ready') {
        transport.onLifecycle?.('online')
        setOnline(true)
        if (tabId) setTabSession(tabId, sessionId)
        if (!askedForMarks && transport.serverId) {
          askedForMarks = true
          echoPending = ''
          echoTimer = setTimeout(releaseEcho, 2000)
          transport.write(sessionId, REMOTE_INTEGRATION_BOOTSTRAP)
        }
      } else {
        releaseEcho()
        term.writeln(
          `\r\n\x1b[31m${t('hooks.terminalSession.connectionFailedWith', { error: s.message ?? 'unknown error' })}\x1b[0m`
        )
        transport.onLifecycle?.('offline')
        setOnline(false)
        setDead(s.message ?? englishT('hooks.terminalSession.connectionFailed'))
      }
    })
    const offClose = transport.onClose(sessionId, (why) => {
      releaseEcho()
      // Reset here too, or the notice lands on a dead TUI's alternate screen
      // and the reconnect's reset switches it out of sight.
      term.write(RESET_STALE_MODES)
      term.writeln(
        `\r\n\x1b[90m[${why ? t('hooks.terminalSession.closedLineWhy', { why }) : t('hooks.terminalSession.closedLine')}]\x1b[0m`
      )
      term.writeln(`\x1b[90m${t('hooks.terminalSession.pressEnter')}\x1b[0m`)
      transport.onLifecycle?.('offline')
      setOnline(false)
      setDead(why ? englishT('hooks.terminalSession.closedWhy', { why }) : englishT('hooks.terminalSession.closed'))
      // A closed session is not one anything should write to — the Files
      // pane's cd button reads this to know whether a shell is there.
      if (tabId) setTabSession(tabId, null)
    })

    transport.onLifecycle?.('connecting')
    void transport.connect(sessionId, term.cols, term.rows).catch((err) => {
      transport.onLifecycle?.('offline')
      setOnline(false)
      setDead(englishT('hooks.terminalSession.closedWhy', { why: err instanceof Error ? err.message : String(err) }))
    })

    /**
     * Every keystroke is folded into the hint state BEFORE it is sent.
     *
     * Folding first is what keeps the offer honest for the same frame the shell
     * prints it in: the write is asynchronous over IPC, so a hint computed after
     * the fact would describe a line that has already moved on.
     */
    const onInput = term.onData((d) => {
      foldHint(d)
      transport.write(sessionId, d)
    })

    return () => {
      if (echoTimer) clearTimeout(echoTimer)
      echoTimer = null
      echoPending = null
      onInput.dispose()
      offData()
      offStatus()
      offClose()
      if (tabId) setTabSession(tabId, null)
      const hintKey = hintSftpKeyRef.current
      hintSftpKeyRef.current = null
      hintSftpOpeningRef.current = null
      hintSftpBlockedRef.current = false
      hintHomeRef.current = null
      if (hintKey) void window.opsmaxx?.sftp.disconnect(hintKey)
      hideHint()
      hintCache.clear()
      sessionRef.current = null
      transport.close(sessionId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transport.key, generation])

  // Zoom is applied to the live terminal rather than recreating it, which
  // would drop the session. Refit so the new cell size is used, then tell the
  // pty its new dimensions so wrapping stays correct.
  useEffect(() => {
    const term = termRef.current
    const fit = fitRef.current
    const host = hostRef.current
    if (!term || !fit || !host) return
    term.options.fontSize = fontSize
    safeFit(fit, host)
    if (sessionRef.current) transport.resize(sessionRef.current, term.cols, term.rows)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fontSize, hostRef])

  // A family change alters the cell size, so this needs the same refit and
  // pty-resize the zoom effect above does -- setting the option alone leaves
  // the shell wrapping to the old column count. Applied to the live terminal
  // rather than recreating it, so the session and its scrollback survive.
  useEffect(() => {
    const term = termRef.current
    const fit = fitRef.current
    const host = hostRef.current
    if (!term || !fit || !host) return
    term.options.fontFamily = fontFamily || appFontStack()
    safeFit(fit, host)
    if (sessionRef.current) transport.resize(sessionRef.current, term.cols, term.rows)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fontFamily, hostRef])

  useEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.cursorBlink = cursorBlink
  }, [cursorBlink])

  // The palette is read from CSS at creation, so a terminal opened before the
  // theme changed kept the old background and foreground for as long as it
  // lived — switching to light left every existing tab dark while new ones came
  // up light. Re-read on the resolved theme, the same way zoom is applied to
  // the live terminal rather than recreating it and dropping the session.
  useEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.theme = themeFromCss(terminalScheme, customSchemes) as never
  }, [resolvedTheme, terminalScheme, customSchemes])

  /**
   * Dial again, on a connection that is nobody's leftovers.
   *
   * The pool is a ControlMaster, so without the eviction this reuses the very
   * socket the session dropped on. That is right when a channel closed under a
   * healthy connection and wrong in every case worth recovering from — after a
   * reboot the pooled entry is a corpse that TCP has not noticed yet, and
   * handing it to the retry makes a server that is already back look like one
   * that is still down.
   *
   * Every reconnect goes through here, the user's Reconnect button included,
   * rather than only the automatic path: pressing Reconnect on a dead session
   * has exactly the same problem, and one place to fix it beats two.
   */
  const dial = useCallback(() => {
    void evictPooledConnection(transport.serverId).finally(() => {
      setDead(null)
      setGeneration((g) => g + 1)
    })
  }, [transport.serverId])

  const { recovery, cancelRecovery } = useSessionRecovery(dead, online, dial, transport.serverId)

  /**
   * The manual reconnect, which TAKES OVER from the loop rather than racing it.
   *
   * Cancelling here rather than at the button means every caller gets it — the
   * failure card, the vault-unlock button, the restored-tab wake — and none of
   * them has to remember that a countdown might be running underneath.
   */
  const reconnect = useCallback(() => {
    cancelRecovery()
    dial()
  }, [cancelRecovery, dial])

  /**
   * The path is pasted, not typed, so it arrives bracketed: Claude Code treats
   * a pasted image path as the image, and a shell leaves it on the line
   * without running anything. Checked against the session that asked, so a
   * reconnect while uploading does not paste a path that is not on the new one.
   */
  const pasteImage = useCallback(
    async (png: Uint8Array): Promise<void> => {
      const id = sessionRef.current
      if (!id || !transport.pasteImage) return
      try {
        const path = await transport.pasteImage(id, png)
        if (sessionRef.current === id) termRef.current?.paste(path)
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err)
        toast(t('hooks.terminalSession.imageNotPasted', { error }), 'error')
      }
    },
    [transport]
  )

  return {
    termRef,
    searchRef,
    dead,
    reconnect,
    recovery,
    cancelRecovery,
    pasteImage,
    hint,
    acceptHint: (index?: number) => completeHint(index)
  }
}
