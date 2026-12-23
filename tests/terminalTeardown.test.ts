// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { teardownStep } from '../src/renderer/src/hooks/useTerminalSession'

// A terminal that cannot be thrown away is a terminal the user keeps paying for.
//
// `useTerminalSession` tears a pane down across a dozen steps — subscriptions,
// observers, listeners, and finally `term.dispose()`, the one step that gives
// back the DOM, the canvas, the WebGL context and up to 10,000 lines of
// scrollback. They ran in a bare sequence, so a throw in any of the earlier
// steps skipped the dispose and the terminal stayed live in the heap for as
// long as the pane did.
//
// The throw is not hypothetical: `@xterm/addon-fit`'s `fit()` calls
// `terminal._core._renderService.clear()` from inside `terminal.resize()`,
// which `dispose()` calls on its way out. With the render service already gone
// that is the "Cannot read properties of undefined (reading 'dimensions')"
// that has shown up in the field logs.
//
// Only the helper is exercised here; xterm itself cannot run in jsdom. The
// source assertion below keeps it wired into the teardown that needs it, the
// same seam tests/osc52.test.ts already uses for this file.
const SRC = readFileSync(
  join(__dirname, '..', 'src/renderer/src/hooks/useTerminalSession.ts'),
  'utf8'
)

describe('teardownStep', () => {
  it('runs the step', () => {
    const step = vi.fn()
    teardownStep('a step', step)
    expect(step).toHaveBeenCalledTimes(1)
  })

  it('swallows a throw instead of propagating it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    teardownStep('a step', () => {
      throw new TypeError("Cannot read properties of undefined (reading 'dimensions')")
    })
    expect(warn).toHaveBeenCalledOnce()
    expect(String(warn.mock.calls[0]?.[0])).toContain('a step')
    warn.mockRestore()
  })

  it('names the step that failed, so the log says which one', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    teardownStep('osc133', () => {
      throw new Error('boom')
    })
    expect(String(warn.mock.calls[0]?.[0])).toContain('osc133')
    warn.mockRestore()
  })

  it('runs the steps after the one that threw, which is the point', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ran: string[] = []
    teardownStep('early', () => {
      throw new Error('boom')
    })
    teardownStep('dispose', () => {
      ran.push('dispose')
    })
    // Without the guard, the first line would abort here and nothing runs.
    expect(ran).toEqual(['dispose'])
    warn.mockRestore()
  })
})

describe('the pane teardown', () => {
  // The pane's effect, and the cleanup it returns.
  const start = SRC.indexOf('export function useTerminalSession(')
  const end = SRC.indexOf('// eslint-disable-next-line react-hooks/exhaustive-deps\n  }, [paneKey])', start)
  const pane = SRC.slice(start, end)

  it('isolates every step so one cannot abandon the rest', () => {
    for (const what of ['observeSize', 'terminalUX', 'osc7', 'osc133']) {
      expect(pane).toContain(`teardownStep('${what}'`)
    }
  })

  it('still disposes the terminal, which is the step that frees its memory', () => {
    expect(pane).toContain("teardownStep('terminal', () => term.dispose())")
  })

  it('disposes the terminal LAST, after the refs are cleared', () => {
    // Clearing the refs before disposing is what lets the font and family
    // effects above skip a dead terminal rather than fitting it.
    const clearRefs = pane.indexOf('termRef.current = null')
    const dispose = pane.indexOf("teardownStep('terminal'")
    expect(clearRefs).toBeGreaterThan(0)
    expect(dispose).toBeGreaterThan(clearRefs)
  })
})
