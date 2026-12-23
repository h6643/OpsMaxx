import { describe, it, expect } from 'vitest'
import {
  createHintState,
  hintCommand,
  hintKey,
  hintAccept,
  hintPrompt,
  hintDismiss,
  hintMatches,
  pathCandidates,
  pathContext,
  resolveHintDir,
  suggest,
  HINT_HISTORY_CAP
} from '../src/renderer/src/lib/commandHint'

describe('hintCommand', () => {
  it('learns a command the session already ran', () => {
    const s = hintCommand(createHintState(), 'docker ps')
    expect(s.history).toEqual(['docker ps'])
  })

  it('moves a repeated command to the front rather than duplicating it', () => {
    const s = hintCommand(hintCommand(hintCommand(createHintState(), 'git push'), 'ls'), 'git push')
    expect(s.history).toEqual(['ls', 'git push'])
  })

  it('keeps the newest commands when the list outgrows its cap', () => {
    let s = createHintState()
    for (let i = 0; i < HINT_HISTORY_CAP + 50; i++) s = hintCommand(s, `cmd${i}`)
    expect(s.history).toHaveLength(HINT_HISTORY_CAP)
    expect(s.history[s.history.length - 1]).toBe(`cmd${HINT_HISTORY_CAP + 49}`)
    expect(s.history[0]).toBe(`cmd50`)
  })

  it('does not learn a line nobody is going to retype', () => {
    const short = hintCommand(createHintState(), 'l')
    expect(short.history).toEqual([])
    const long = hintCommand(createHintState(), 'a'.repeat(240))
    expect(long.history).toEqual([])
  })

  it('learns nothing from an empty line, so Enter on nothing costs nothing', () => {
    expect(hintCommand(createHintState(), '').history).toEqual([])
  })
})

describe('suggest', () => {
  const withHistory = (...lines: string[]) =>
    lines.reduce((s, l) => hintCommand(s, l), createHintState())
  it('offers nothing below the minimum prefix', () => {
    const s = hintKey(withHistory('git status', 'git push'), 'g')
    expect(suggest(s)).toBeNull()
    expect(s.typed).toBe('g')
  })

  it('offers a longer command that starts with what is typed', () => {
    const s = hintKey(hintKey(hintKey(withHistory('git status'), 'g'), 'i'), 't')
    expect(suggest(s)).toBe('git status')
  })

  it('offers the most recent match first, because that is the one being asked for', () => {
    // Learned in this order, so `git log` is the newest of the three.
    let s = withHistory('git push', 'git diff', 'git log')
    s = hintKey(hintKey(hintKey(s, 'g'), 'i'), 't')
    expect(s.active).toBe('git log')
  })

  it('does not offer the command that is already complete', () => {
    let s = withHistory('git status')
    s = hintKey(s, 'git status')
    expect(suggest(s)).toBeNull()
  })

  it('moves on to the newest remaining one, and does not repeat a dismissal', () => {
    // Learned in this order, so the offers come newest-first as they are declined.
    let s = withHistory('git push', 'git diff', 'git log', 'git tag')
    s = hintKey(hintKey(hintKey(s, 'g'), 'i'), 't')
    expect(s.active).toBe('git tag')
    // A dismissal takes the offer back and hands the next one over at once.
    s = hintDismiss(s)
    expect(s.active).toBe('git log')
    s = hintDismiss(s)
    expect(s.active).toBe('git diff')
    s = hintDismiss(s)
    expect(s.active).toBe('git push')
    s = hintDismiss(s)
    expect(s.active).toBeNull()
  })
})

describe('hintKey', () => {
  const withHistory = (lines: string[]) =>
    lines.reduce((s, l) => hintCommand(s, l), createHintState())

  it('matches a command whatever case was typed', () => {
    let s = withHistory(['git status'])
    s = hintKey(hintKey(s, 'G'), 'I')
    expect(s.typed).toBe('GI')
    expect(s.active).toBe('git status')
  })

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
    let s = hintCommand(createHintState(), 'git status')
    s = hintKey(hintKey(hintKey(s, 'g'), 'i'), 't')
    return s
  }

  it('sends the whole command, so its spelling can replace the typed one', () => {
    const { state, send } = hintAccept(offer())
    expect(send).toBe('git status')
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

describe('the completion menu', () => {
  it('lists every history match newest first', () => {
    let s = hintCommand(createHintState(), 'git status')
    s = hintCommand(s, 'git log')
    s = hintCommand(s, 'git diff')
    s = hintKey(hintKey(s, 'g'), 'i')
    s = hintKey(s, 't')
    expect(hintMatches(s)).toEqual(['git diff', 'git log', 'git status'])
  })

  it('recognizes a path argument after a path-taking command', () => {
    expect(pathContext('cd ')).toEqual({
      before: 'cd ',
      dirPart: '',
      prefix: '',
      dirOnly: true
    })
    expect(pathContext('ls ap')).toEqual({
      before: 'ls ',
      dirPart: '',
      prefix: 'ap',
      dirOnly: false
    })
    expect(pathContext('cat src/ma')).toEqual({
      before: 'cat ',
      dirPart: 'src/',
      prefix: 'ma',
      dirOnly: false
    })
    expect(pathContext('git status')).toBeNull()
    expect(pathContext('ls -la')).toBeNull()
  })

  it('expands ~, absolute and relative directories', () => {
    expect(resolveHintDir(pathContext('cd ~/pr')!, '/srv', '/home/me')).toBe('/home/me')
    expect(resolveHintDir(pathContext('cd /etc/')!, '/srv', '/home/me')).toBe('/etc')
    expect(resolveHintDir(pathContext('ls src/')!, '/srv/app', '/home/me')).toBe('/srv/app/src')
    expect(resolveHintDir(pathContext('ls ')!, null, '/home/me')).toBe('/home/me')
  })

  it('offers directories only for cd, and matching names with trailing slashes', () => {
    const entries = [
      { name: 'app', dir: true },
      { name: 'cache', dir: true },
      { name: 'app.log', dir: false }
    ]
    const ctx = pathContext('cd a')!
    expect(pathCandidates(ctx, entries)).toEqual([
      { value: 'cd app/', label: 'app/', kind: 'dir' }
    ])
    const ls = pathContext('ls a')!
    expect(pathCandidates(ls, entries)).toEqual([
      { value: 'ls app/', label: 'app/', kind: 'dir' },
      { value: 'ls app.log', label: 'app.log', kind: 'file' }
    ])
  })

  it('keeps the typed directory part in the completion value', () => {
    const ctx = pathContext('cat src/ma')!
    expect(pathCandidates(ctx, [{ name: 'main.ts', dir: false }])).toEqual([
      { value: 'cat src/main.ts', label: 'src/main.ts', kind: 'file' }
    ])
  })

  it('offers ./ and ../ for a bare directory argument', () => {
    const ctx = pathContext('cd ')!
    const labels = pathCandidates(ctx, [{ name: 'app', dir: true }]).map((i) => i.label)
    expect(labels).toEqual(['./', '../', 'app/'])
  })
})
