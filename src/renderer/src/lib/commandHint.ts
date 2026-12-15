/**
 * Command hints for a shell we can see into.
 *
 * Pure, and deliberately knowing nothing about xterm — the same split clickToMove
 * makes, and the same reason: nothing in the test suite mounts a terminal, and
 * jsdom has neither the observers a live terminal needs nor a canvas to measure.
 * The hook reads the buffer, decides when to ask, and sends whatever this returns.
 *
 * The candidates are the commands this session has already run, read off the
 * screen when the shell prints its next prompt. Nothing is written to a host and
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

const PROMPT_CHARS = '$#>%❯'

export function createHintState(): CommandHintState {
  return { history: [], typed: '', active: null, suppressed: [] }
}

/**
 * Fold one buffer row into the candidates.
 *
 * Only a row between two prompts is a finished command line, and only those are
 * looked at: anything else on the screen is output, and output is exactly what
 * must never be offered as something to type again. A shell prints its prompt,
 * then the command, then the output, so the caller reads the rows in that order.
 */
export function hintLine(state: CommandHintState, text: string): CommandHintState {
  const command = typedAt(text)
  if (command.length < HINT_MIN_PREFIX || command.length > HINT_MAX_LINE) return state
  if (state.history[state.history.length - 1] === command) return state
  const history = state.history.filter((c) => c !== command)
  history.push(command)
  if (history.length > HINT_HISTORY_CAP) history.splice(0, history.length - HINT_HISTORY_CAP)
  return { ...state, history }
}

/**
 * The command a finished line holds, or ''.
 *
 * Everything from the last prompt marker onward. A marker is one of `$#>%❯`
 * followed by a space, and it has to be the LAST one: `ls /tmp/a $HOME/b` has a
 * `$` that is part of the command, and taking that one would offer `HOME/b`.
 *
 * No marker at all means the row is output, not a command, and '' is the answer
 * — the caller then learns nothing, which is right.
 */
export function typedAt(line: string): string {
  let from = -1
  for (let i = 0; i < line.length - 1; i++) {
    if (PROMPT_CHARS.includes(line[i]) && line[i + 1] === ' ') from = i + 2
  }
  return from < 0 ? '' : line.slice(from).trim()
}

/** The suggestion for what is being typed, or null when there is nothing to say. */
export function suggest(state: CommandHintState): string | null {
  const typed = state.typed
  if (typed.length < HINT_MIN_PREFIX) return null
  // A prefix that already is a whole command has nothing left to complete.
  if (state.history.includes(typed)) return null
  const matches = state.history.filter((c) => c.startsWith(typed) && c !== typed)
  if (matches.length === 0) return null
  return matches.find((c) => !state.suppressed.includes(c)) ?? null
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
  const match = state.history.find((c) => c !== typed && c.startsWith(typed) && !state.suppressed.includes(c))
  return match ?? null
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
 * Enter, or Right/End: the rest of the suggestion, ready to be typed into the
 * line the user already has, or null when there was nothing to send.
 *
 * The remainder, not the whole command: the prefix is already on the line, and
 * pasting the whole thing after it produced `git stag it status` — the exact
 * accident the bar version had.
 */
export function hintAccept(state: CommandHintState): { state: CommandHintState; send: string | null } {
  if (!state.active) return { state, send: null }
  const send = state.active.slice(state.typed.length)
  return { state: { ...state, typed: '', active: null }, send: send.length > 0 ? send : null }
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
