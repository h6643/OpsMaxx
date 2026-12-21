/**
 * Command hints for a shell we can see into.
 *
 * Pure, and deliberately knowing nothing about xterm — the same split clickToMove
 * makes, and the same reason: nothing in the test suite mounts a terminal, and
 * jsdom has neither the observers a live terminal needs nor a canvas to measure.
 * The hook reads the buffer, decides when to ask, and sends whatever this returns.
 *
 * The candidates are the commands this session has already run. The hook reads
 * each one off the screen from the OSC 133 input mark — the exact column the
 * shell's typing starts at — so the prompt itself may be anything: a `$`, a
 * `#`, a coloured line, starship, p10k. Nothing is written to a host and
 * nothing is sent to it to learn: the history is what the terminal already shows.
 */

export interface CommandHintState {
  /** What a finished command line looked like. Most recent last. */
  history: string[]
  /** What the user is typing at the prompt right now. */
  typed: string
  /** The suggestion currently on offer, or null. */
  active: string | null
  /**
   * A suggestion the user stepped away from.
   *
   * Left in the box and then edited off, and it would come back on the next
   * keystroke unless it is remembered as declined.
   */
  suppressed: string[]
}

/** Shorter than this and a hint is a word the user was not asking for. */
export const HINT_MIN_PREFIX = 2
export const HINT_HISTORY_CAP = 400
const HINT_MAX_LINE = 200

export function createHintState(): CommandHintState {
  return { history: [], typed: '', active: null, suppressed: [] }
}

/**
 * Fold one finished command line into the candidates.
 *
 * The text is what the input mark says the line starts with — the prompt has
 * already been cut away — so an empty line (Enter on nothing) and a line
 * nobody is going to retype fall out on their own.
 */
export function hintCommand(state: CommandHintState, command: string): CommandHintState {
  if (command.length < HINT_MIN_PREFIX || command.length > HINT_MAX_LINE) return state
  if (state.history[state.history.length - 1] === command) return state
  const history = state.history.filter((c) => c !== command)
  history.push(command)
  if (history.length > HINT_HISTORY_CAP) history.splice(0, history.length - HINT_HISTORY_CAP)
  return { ...state, history }
}

/**
 * The suggestion for what is being typed, or null when there is nothing to say.
 *
 * Walked NEWEST-first: history is oldest-first, and of the commands that start
 * with what is typed, the one run most recently is the one being asked for.
 */
export function suggest(state: CommandHintState): string | null {
  const typed = state.typed
  if (typed.length < HINT_MIN_PREFIX) return null
  // A prefix that already is a whole command has nothing left to complete.
  // Compared exactly: a case-only difference IS worth offering, because the
  // history's spelling is the one that ran before.
  if (state.history.includes(typed)) return null
  const lower = typed.toLowerCase()
  for (let i = state.history.length - 1; i >= 0; i--) {
    const c = state.history[i]
    if (c !== typed && !state.suppressed.includes(c) && c.toLowerCase().startsWith(lower)) return c
  }
  return null
}

/**
 * What to offer after a keystroke, keeping an offer that is still true.
 *
 * A completion stops being one when the text it completes is gone — but a left
 * arrow leaves the words alone, and backspacing off the end of a completed
 * command takes it back to `git status` being the thing worth accepting. Both
 * keep the offer, and that is the difference between a hint and a nuisance.
 */
function offer(state: CommandHintState, typed: string): string | null {
  const fresh = suggest({ ...state, typed })
  if (fresh) return fresh
  const lower = typed.toLowerCase()
  for (let i = state.history.length - 1; i >= 0; i--) {
    const c = state.history[i]
    if (c !== typed && c.toLowerCase().startsWith(lower) && !state.suppressed.includes(c)) return c
  }
  return null
}

/** A keystroke, folded into the typed text. */
export function hintKey(state: CommandHintState, data: string): CommandHintState {
  // DEL and BS: readline takes one character off the end, and nothing else can
  // be said about it from here.
  if (data.charCodeAt(0) === 127 || data.charCodeAt(0) === 8) {
    const typed = state.typed.slice(0, -1)
    return { ...state, typed, active: offer(state, typed) }
  }
  // Anything but a printable run is the shell editing the line somewhere: an
  // arrow, a Ctrl+W, a completion. The guess survives only if it still
  // completes the text — readline can move the cursor away from it and leave
  // the words alone.
  if (!/^[\x20-\x7e]+$/.test(data)) {
    return state.active === null ? state : { ...state, active: offer(state, state.typed) }
  }
  const typed = state.typed + data
  if (typed.length > HINT_MAX_LINE) return { ...state, typed, active: null }
  return { ...state, typed, active: offer(state, typed) }
}

/**
 * Right or End: **the whole suggested command**, or null when there was
 * nothing to send.
 *
 * Enter is deliberately NOT an accept key: it runs exactly what is on the line,
 * and a completion must never be able to swap a different command in under it.
 *
 * The whole command, not the remainder, because matching is case-insensitive:
 * typing `GIT STA` can offer `git status`, and appending only `tus` would leave
 * `GIT STATUS` — a different command on a case-sensitive shell. The caller
 * erases the typed characters and puts this on the line instead, so the line
 * ends up exactly as the history ran it.
 */
export function hintAccept(state: CommandHintState): { state: CommandHintState; send: string | null } {
  if (!state.active) return { state, send: null }
  return { state: { ...state, typed: '', active: null }, send: state.active }
}

/**
 * A new prompt: whatever was typed is gone, and a declined suggestion is
 * forgotten too, because a new prompt is a new question.
 */
export function hintPrompt(state: CommandHintState): CommandHintState {
  return { ...state, typed: '', active: null, suppressed: [] }
}

/** Esc: take the offer back, and do not repeat it. */
export function hintDismiss(state: CommandHintState): CommandHintState {
  if (!state.active) return state
  const next = { ...state, active: null, suppressed: [...state.suppressed, state.active] }
  // A dismissal often makes the NEXT one the answer, so ask now rather than
  // waiting for the user to type another character to find out.
  return { ...next, active: offer(next, next.typed) }
}
