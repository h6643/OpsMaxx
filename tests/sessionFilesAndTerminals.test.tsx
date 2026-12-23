// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { WorkspacePanel } from '../src/renderer/src/components/panel/WorkspacePanel'
import { useApp } from '../src/renderer/src/store/app'
import type { Server } from '../src/renderer/src/types'

/**
 * A file opened from the Files pane belongs to the SESSION, and the session's
 * terminals outlive the file.
 *
 * Two reported bugs with one root: the editor tab was bound to the terminal
 * that opened the file, so clicking a sibling terminal made the file vanish;
 * and an active editor REPLACED the terminal in the body, unmounting it. The
 * unmount ran useTerminalSession's cleanup, which closes the pty/ssh session
 * — the running command died with the file click, and "switch back to the
 * terminal" re-dialled a fresh shell.
 *
 * TerminalView is stubbed: xterm cannot run in jsdom, and what is under test
 * is the mount decision in WorkspacePanel, not the terminal itself. The stub
 * is the right seam because the session dies exactly when the component
 * unmounts — "the same node is still mounted" is the assertion that the
 * session lived.
 */
vi.mock('../src/renderer/src/components/terminal/TerminalView', () => ({
  TerminalView: (props: { tabId?: string }) => <div data-term-pane={props.tabId} />
}))

const SERVER: Server = {
  id: 'srv-a',
  workspaceId: 'ws-default',
  folderId: null,
  name: 'alpha',
  host: 'alpha.example.internal',
  port: 22,
  username: 'ops',
  auth: 'key',
  status: 'online',
  tags: [],
  favorite: false,
  os: 'linux',
  route: [],
  vpnProfileId: null,
  demo: false
}

const OTHER: Server = { ...SERVER, id: 'srv-b', name: 'beta', host: 'beta.example.internal' }

let write: ReturnType<typeof vi.fn>

function sftpStub(): Record<string, unknown> {
  return {
    connect: vi.fn(async () => ({ ok: true, data: { home: '/home/ops' } })),
    list: vi.fn(async () => ({ ok: true, data: [] })),
    write,
    onExternalSaved: vi.fn(() => () => {})
  }
}

beforeEach(() => {
  write = vi.fn(async () => ({ ok: true }))
  stubBridge({
    sftp: sftpStub(),
    // The monitor column polls a server that is not reachable from a test; an
    // undefined sample is the honest answer, and the panel says "unavailable".
    // The namespace itself must exist: the poll only guards `window.opsmaxx`.
    metrics: { sample: vi.fn(async () => undefined) }
  })
  act(() => {
    useApp.setState({ servers: [SERVER, OTHER] })
    useApp.getState().openServer('srv-a')
    // A second shell on the same server: the other terminal in the report.
    useApp.getState().newSession('srv-a')
  })
})

const paneOf = (tabId: string): string => useApp.getState().panes[tabId].panes[0].id

/** The stubbed terminal of a tab, or null when it is not mounted. */
const tabNode = (tabId: string): Element | null =>
  document.querySelector(`[data-term-pane="${paneOf(tabId)}"]`)

const terminalTabs = (): HTMLButtonElement[] => [
  ...document.querySelectorAll<HTMLButtonElement>('.terminal-tabs .terminal-tab')
]

const editorTabs = (): HTMLButtonElement[] => [
  ...document.querySelectorAll<HTMLButtonElement>('.editor-tab')
]

const editorArea = (): HTMLTextAreaElement =>
  document.querySelector<HTMLTextAreaElement>('.editor-area') as HTMLTextAreaElement

/** Settle the SftpView/MonitorView effects so their updates land in act. */
const settle = async (): Promise<void> => {
  await new Promise((r) => setTimeout(r, 0))
  await act(async () => {})
}

describe('a file in front does not kill the terminal behind it', () => {
  it('keeps the same terminal mounted for the whole round trip', async () => {
    const { unmount } = render(<WorkspacePanel />)
    await settle()

    const s = useApp.getState()
    const [t1, t2] = s.tabs
    // Every tab stays mounted, hidden or not: the two sessions are up.
    const node1 = tabNode(t1.id)
    const node2 = tabNode(t2.id)
    expect(node1).not.toBeNull()
    expect(node2).not.toBeNull()

    // Open a file from the Files pane while terminal 2 is in front.
    act(() => {
      useApp.getState().openEditorTab(t2.id, 'srv-a', '/home/ops/a.txt', 'a.txt', 'one\n')
    })
    await settle()
    expect(editorArea().value).toBe('one\n')
    // The shell the file opened over is still mounted: nothing closed it, so
    // nothing has to be re-dialled.
    expect(tabNode(t2.id)).toBe(node2)

    // Switch to terminal 1, back through the file, and out again.
    act(() => terminalTabs()[0].click())
    await settle()
    expect(tabNode(t1.id)).toBe(node1)
    expect(tabNode(t2.id)).toBe(node2)
    act(() => editorTabs()[0].click())
    await settle()
    expect(tabNode(t1.id)).toBe(node1)
    expect(tabNode(t2.id)).toBe(node2)
    act(() => terminalTabs()[0].click())
    await settle()

    // Coming back found the same terminal, and none of it minted a new one.
    expect(tabNode(t1.id)).toBe(node1)
    expect(tabNode(t2.id)).toBe(node2)
    expect(useApp.getState().tabs.map((t) => t.id)).toEqual([t1.id, t2.id])
    unmount()
  })
})

describe('the session\'s files, not one terminal\'s', () => {
  it('offers a file opened from one terminal on a sibling terminal', async () => {
    const { unmount } = render(<WorkspacePanel />)
    await settle()

    const [, t2] = useApp.getState().tabs
    act(() => {
      useApp.getState().openEditorTab(t2.id, 'srv-a', '/home/ops/a.txt', 'a.txt', 'one\n')
    })
    await settle()
    expect(editorTabs()).toHaveLength(1)

    // Terminal 1 is the same session: the file is still offered there, and
    // can be brought to the front from it.
    act(() => terminalTabs()[0].click())
    await settle()
    const strip = editorTabs()
    expect(strip).toHaveLength(1)
    expect(strip[0].title).toBe('/home/ops/a.txt')
    act(() => strip[0].click())
    await settle()
    expect(editorArea().value).toBe('one\n')

    // The same buffer must not follow the user to another server.
    act(() => useApp.getState().openServer('srv-b'))
    await settle()
    expect(editorTabs()).toHaveLength(0)
    unmount()
  })

  it('still shows each file on the tab whose documents kept it', async () => {
    // A shell closed with files open keeps the tab as its documents tab; the
    // files must keep showing on the session's live terminal as well.
    const { unmount } = render(<WorkspacePanel />)
    await settle()

    const [t1] = useApp.getState().tabs
    act(() => {
      useApp.getState().openEditorTab(t1.id, 'srv-a', '/home/ops/a.txt', 'a.txt', 'one\n')
    })
    await settle()
    act(() => useApp.getState().closeTab(t1.id))
    await settle()

    expect(useApp.getState().closedShells[t1.id]).toBe(true)
    // t1 no longer has a terminal button, but its file is on the strip — and
    // still in the body, where the documents-only tab is kept for it.
    expect(terminalTabs()).toHaveLength(1)
    expect(editorTabs()).toHaveLength(1)
    expect(editorArea().value).toBe('one\n')
    unmount()
  })
})

describe('the file editor', () => {
  it('numbers every line in a gutter beside the text', async () => {
    const { unmount } = render(<WorkspacePanel />)
    await settle()

    const [t1] = useApp.getState().tabs
    act(() => {
      useApp.getState().openEditorTab(t1.id, 'srv-a', '/home/ops/a.txt', 'a.txt', 'one\ntwo\n')
    })
    await settle()

    const numbers = [...document.querySelectorAll('.editor-gutter div')].map((n) => n.textContent)
    expect(numbers).toEqual(['1', '2', '3'])
    unmount()
  })

  it('asks whether to save before closing a file with unsaved changes', async () => {
    const { unmount } = render(<WorkspacePanel />)
    await settle()

    const [t1] = useApp.getState().tabs
    act(() => {
      useApp.getState().openEditorTab(t1.id, 'srv-a', '/home/ops/a.txt', 'a.txt', 'one\n')
    })
    await settle()

    fireEvent.change(editorArea(), { target: { value: 'changed\n' } })
    await act(async () => {
      ;(document.querySelector('.editor-tab .close') as HTMLElement).click()
    })
    expect(screen.getByText('Save changes?')).toBeTruthy()
    expect(editorTabs()).toHaveLength(1)

    // Cancel keeps the buffer and the changes.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(useApp.getState().editorClosePrompt).toBeNull()
    expect(editorTabs()).toHaveLength(1)
    expect(editorArea().value).toBe('changed\n')

    // Don't save closes without writing.
    await act(async () => {
      ;(document.querySelector('.editor-tab .close') as HTMLElement).click()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Don’t save' }))
    expect(editorTabs()).toHaveLength(0)
    expect(write).not.toHaveBeenCalled()
    unmount()
  })

  it('saves the buffer when Save is chosen on close', async () => {
    const { unmount } = render(<WorkspacePanel />)
    await settle()

    const [t1] = useApp.getState().tabs
    act(() => {
      useApp.getState().openEditorTab(t1.id, 'srv-a', '/home/ops/a.txt', 'a.txt', 'one\n')
    })
    await settle()

    fireEvent.change(editorArea(), { target: { value: 'changed\n' } })
    await act(async () => {
      ;(document.querySelector('.editor-tab .close') as HTMLElement).click()
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    })
    expect(write).toHaveBeenCalledWith('srv-a', '/home/ops/a.txt', 'changed\n')
    expect(editorTabs()).toHaveLength(0)
    unmount()
  })
})
