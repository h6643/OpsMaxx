// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { SftpView } from '../src/renderer/src/components/panel/SftpView'
import type { SftpEntry } from '../src/shared/ssh'

/**
 * The listing is a snapshot, and refreshing it is the user's call.
 *
 * It used to re-list whenever the pointer came back to the pane, to heal a
 * file deleted in the TERMINAL. But this pane sits beside the terminal in the
 * same window, so simply crossing the window re-listed the directory — a
 * spinner and a round trip for every pass. The rule now: only the Refresh
 * button (and in-pane actions) list again; the pointer never does.
 */

const entry = (name: string, dir = false): SftpEntry => ({
  name,
  dir,
  link: false,
  size: dir ? 0 : 42,
  mtime: 0,
  perms: ''
})

function sftpStub(initial: SftpEntry[]) {
  // The pane reads a live array: a "terminal" deleting a file mutates what
  // the server answers, not what the pane already drew.
  const data: SftpEntry[] = initial
  const list = vi.fn(async () => ({ ok: true, data: [...data] }))
  const remove = vi.fn(async (_key: string, p: string) => {
    const i = data.findIndex((e) => e.name === p.split('/').pop())
    if (i >= 0) data.splice(i, 1)
    return { ok: true }
  })
  return {
    data,
    list,
    remove,
    sftp: {
      connect: vi.fn(async () => ({ ok: true, data: { home: '/home/ops' } })),
      list,
      remove,
      onExternalSaved: vi.fn(() => () => {})
    }
  }
}

const fileRow = (name: string): HTMLElement =>
  screen.getByText(name).closest('.file-row') as HTMLElement

/** The pointer leaves the terminal and comes to the files pane: the pane's
 *  root is what sees the arrival. */
const arrive = (container: HTMLElement): void => {
  fireEvent.mouseEnter(container.querySelector('.content') as HTMLElement)
}

describe('the listing refreshes only when asked', () => {
  it('does not re-list when the pointer returns to the pane', async () => {
    const { data, list, sftp } = sftpStub([entry('notes.txt')])
    stubBridge({ sftp })
    const view = render(<SftpView tabId='tab-1' />)
    await waitFor(() => expect(screen.getByText('notes.txt')).toBeTruthy())
    expect(list).toHaveBeenCalledTimes(1)

    // The directory changed without the pane, but the pointer is not a request.
    data.length = 0
    arrive(view.container)
    arrive(view.container)
    await new Promise((r) => setTimeout(r, 20))

    expect(list).toHaveBeenCalledTimes(1)
    expect(screen.getByText('notes.txt')).toBeTruthy()
    view.unmount()
  })

  it('re-lists from the Refresh button', async () => {
    const { data, list, sftp } = sftpStub([entry('notes.txt')])
    stubBridge({ sftp })
    const view = render(<SftpView tabId='tab-1' />)
    await waitFor(() => expect(screen.getByText('notes.txt')).toBeTruthy())
    expect(list).toHaveBeenCalledTimes(1)

    data.length = 0
    fireEvent.click(screen.getByTitle('Refresh'))

    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    expect(screen.queryByText('notes.txt')).toBeNull()
    view.unmount()
  })
})

describe('an in-pane delete still re-lists its directory', () => {
  it('removes through the channel and refreshes the listing', async () => {
    const { list, remove, sftp } = sftpStub([entry('notes.txt')])
    stubBridge({ sftp })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)

    render(<SftpView tabId='tab-1' />)
    await waitFor(() => expect(screen.getByText('notes.txt')).toBeTruthy())

    fireEvent.contextMenu(fileRow('notes.txt'))
    fireEvent.click(screen.getByText('Delete'))

    await waitFor(() => expect(remove).toHaveBeenCalledWith('local', '/home/ops/notes.txt', false))
    // The same directory, listed again: the row cannot outlive the delete.
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    expect(screen.queryByText('notes.txt')).toBeNull()
    confirm.mockRestore()
  })
})
