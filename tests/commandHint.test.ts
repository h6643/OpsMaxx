import { describe, it, expect } from 'vitest'
import {
  createHintState,
  hintLine,
  hintKey,
  hintAccept,
  hintPrompt,
  hintDismiss,
  suggest,
  typedAt,
  HINT_HISTORY_CAP
} from '../src/renderer/src/lib/commandHint'

describe('typedAt', () => {
  it('takes everything after the prompt marker', () => {
    expect(typedAt('$ ls -la')).toBe('ls -la')
    expect(typedAt('user@box:/srv$ git status')).toBe('git status')
    expect(typedAt('➜ ~ ❯ npm test')).toBe('npm test')
  })

  it('uses the LAST marker, because an earlier one may be part of the command', () => {
    expect(typedAt('$ ls /tmp/a $HOME/bin')).toBe('ls /tmp/a $HOME/bin')
  })

  it('reads output as output, so it is never offered as a command', () => {
    expect(typedAt('total 40')).toBe('')
    expect(typedAt('drwxr-xr-x 2 root root 4096 Jan 1 00:00 .')).toBe('')
    expect(typedAt('')).toBe('')
  })

  it('does not mistake a marker at the very end of the row for one', () => {
    expect(typedAt('ran $')).toBe('')
  })
})

describe('hintLine', () => {
  it('learns a command the session already ran', () => {
    const s = hintLine(createHintState(), '$ docker ps')
    expect(s.history).toEqual(['docker ps'])
  })

  it('ignores output rows, so the screen does not become the candidate list', () => {
    const s = hintLine(hintLine(createHintState(), 'Image   Size'), '$ docker ps')
    expect(s.history).toEqual(['docker ps'])
  })

  it('moves a repeated command to the front rather than duplicating it', () => {
    const s = hintLine(hintLine(hintLine(createHintState(), '$ git push'), '$ ls'), '$ git push')
    expect(s.history).toEqual(['ls', 'git push'])
  })

  it('keeps the newest commands when the list outgrows its cap', () => {
    let s = createHintState()
    for (let i = 0; i < HINT_HISTORY_CAP + 50; i++) s = hintLine(s, `$ cmd${i}`)
    expect(s.history).toHaveLength(HINT_HISTORY_CAP)
    expect(s.history[s.history.length - 1]).toBe(`cmd${HINT_HISTORY_CAP + 49}`)
    expect(s.history[0]).toBe(`cmd50`)
  })

  it('does not learn a line nobody is going to retype', () => {
    const short = hintLine(createHintState(), '$ l')
    expect(short.history).toEqual([])
    const long = hintLine(createHintState(), `$ ${'a'.repeat(240)}`)
    expect(long.history).toEqual([])
  })
})

describe('suggest', () => {
  const withHistory = (...lines: string[]) =>
    lines.reduce((s, l) => hintLine(s, `$ ${l}`), createHintState())
  it('offers nothing below the minimum prefix', () => {
    const s = hintKey(withHistory('git status', 'git push'), 'g')
    expect(suggest(s)).toBeNull()
    expect(s.typed).toBe('g')
  })

  it('offers the first longer command that starts with what is typed', () => {
    const s = hintKey(hintKey(hintKey(withHistory('git status'), 'g'), 'i'), 't')
    expect(suggest(s)).toBe('git status')
  })

  it('does not offer the command that is already complete', () => {
    let s = withHistory('git status')
    s = hintKey(s, 'git status')
    expect(suggest(s)).toBeNull()
  })

  it('moves on to the next one, and does not repeat a dismissal', () => {
    // Learned in this order, so `git push` is the first one that starts with
    // what is typed, and the rest come after it as that one is declined.
    let s = withHistory('git push', 'git diff', 'git log', 'git tag')
    s = hintKey(hintKey(hintKey(s, 'g'), 'i'), 't')
    expect(s.active).toBe('git push')
    // A dismissal takes the offer back and hands the next one over at once.
    s = hintDismiss(s)
    expect(s.active).toBe('git diff')
    s = hintDismiss(s)
    expect(s.active).toBe('git log')
    s = hintDismiss(s)
    expect(s.active).toBe('git tag')
    s = hintDismiss(s)
    expect(s.active).toBeNull()
  })
})

describe('hintKey', () => {
  const withHistory = (lines: string[]) =>
    lines.reduce((s, l) => hintLine(s, `$ ${l}`), createHintState())

  it('keeps the guess when readline only moved the cursor', () => {
    let s = withHistory(['git status'])
    s = hintKey(hintKey(s, 'gi'), 't')
    expect(s.active).toBe('git status')
    // A left arrow: the words are still what the guess completes.
    s = hintKey(s, '\x1b[D')
    expect(s.active).toBe('git status')
    expect(s.typed).toBe('git')
  })

  it('drops the guess when the line itself is edited', () => {
    let s = withHistory(['git status'])
    s = hintKey(hintKey(s, 'gi'), 't')
    expect(s.active).toBe('git status')
    // A word was removed somewhere in the middle: the guess no longer completes it.
    s = hintKey(hintKey(s, '\x7f'), 'x')
    expect(s.active).toBeNull()
  })

  it('gives back a character on backspace and re-asks', () => {
    let s = withHistory(['git status'])
    s = hintKey(hintKey(s, 'gi'), 't')
    expect(s.active).toBe('git status')
    // A completed command is the line already, so there is nothing left to say.
    s = hintKey(s, ' status')
    expect(s.active).toBeNull()
    s = hintKey(s, '\x7f')
    expect(s.typed).toBe('git statu')
    expect(s.active).toBe('git status')
  })
})

describe('accepting and dismissing', () => {
  const offer = () => {
    let s = hintLine(createHintState(), '$ git status')
    s = hintKey(hintKey(hintKey(s, 'g'), 'i'), 't')
    return s
  }

  it('sends only the rest of the line, which is what the prompt lacks', () => {
    const { state, send } = hintAccept(offer())
    expect(send).toBe(' status')
    expect(state.typed).toBe('')
    expect(state.active).toBeNull()
  })

  it('sends nothing when there was no offer, so the caller sends the line itself', () => {
    const s = hintKey(hintKey(createHintState(), 'g'), 'i')
    expect(hintAccept(s).send).toBeNull()
  })

  it('forgets a dismissal at the next prompt', () => {
    let s = hintDismiss(offer())
    s = hintPrompt(s)
    expect(s.suppressed).toEqual([])
    s = hintKey(hintKey(s, 'g'), 'i')
    expect(suggest(hintKey(s, 't'))).toBe('git status')
  })
})
