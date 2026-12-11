// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { stubBridge } from './setup/renderer'
import { EnvValueWrite } from '../src/renderer/src/components/docker/EnvValueWrite'

function mount(
  writeEnvValue: (...a: unknown[]) => Promise<unknown>,
  setSecret: (id: string, value: string) => Promise<boolean> = async () => true
): { onWritten: ReturnType<typeof vi.fn> } {
  stubBridge({ compose: { writeEnvValue }, secrets: { set: setSecret } })
  const onWritten = vi.fn()
  render(
    <EnvValueWrite
      cfg={{ host: 'h' }}
      serverId="srv-1"
      path="/srv/app/.env"
      name="REDIS_PASSWORD"
      onWritten={onWritten}
    />
  )
  return { onWritten }
}

const open = async (): Promise<void> => {
  await userEvent.click(screen.getByRole('button', { name: /set redis_password from the keychain/i }))
}

describe('EnvValueWrite', () => {
  it('stores the typed value in the keychain and sends only its id', async () => {
    const setSecret = vi.fn(async (_id: string, _value: string) => true)
    const spy = vi.fn(async () => ({
      ok: true,
      name: 'REDIS_PASSWORD',
      line: 3,
      action: 'replace',
      backup: '/srv/app/.env.opsmaxx-bak'
    }))
    mount(spy, setSecret)
    await open()
    await userEvent.type(screen.getByLabelText('Secret value'), 'hunter2')
    await userEvent.click(screen.getByRole('button', { name: /^write$/i }))
    await waitFor(() => expect(spy).toHaveBeenCalled())

    expect(setSecret).toHaveBeenCalledTimes(1)
    expect(setSecret.mock.calls[0][1]).toBe('hunter2')

    const [, req, ref] = spy.mock.calls[0] as unknown[]
    expect(req).toEqual({ path: '/srv/app/.env', name: 'REDIS_PASSWORD', serverId: 'srv-1' })
    expect(ref).toMatchObject({ slot: 'password' })
    expect(Object.keys(ref as Record<string, unknown>)).toEqual(['secretId', 'slot'])
    expect(JSON.stringify(spy.mock.calls[0])).not.toContain('hunter2')
  })

  it('will not write an empty value', async () => {
    mount(async () => ({ ok: true, name: 'X', line: 1, action: 'replace', backup: 'b' }))
    await open()
    expect(screen.getByRole('button', { name: /^write$/i }).hasAttribute('disabled')).toBe(true)
  })

  it('reports a refused keychain store without calling the write', async () => {
    const spy = vi.fn()
    mount(spy, async () => false)
    await open()
    await userEvent.type(screen.getByLabelText('Secret value'), 'hunter2')
    await userEvent.click(screen.getByRole('button', { name: /^write$/i }))
    await screen.findByText(/would not store the value/i)
    expect(spy).not.toHaveBeenCalled()
  })
})
