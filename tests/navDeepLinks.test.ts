import { beforeEach, describe, expect, it } from 'vitest'
import { useApp } from '../src/renderer/src/store/app'
import { openSettings, useNav } from '../src/renderer/src/store/nav'

// A button on an error message is only worth having if it lands on the page
// that resolves the error. Both panels used to hold their current page in local
// state, so "Open AI settings" could switch to AI & MCP and still show
// Overview, and "Review saved keys" could open Settings on Appearance — one
// page short, which is the same dead end the message was trying to remove.

beforeEach(() => {
  useApp.setState({ activity: 'connections' })
  useNav.setState({ settingsSection: 'appearance' })
})

describe('openSettings', () => {
  it('opens Settings on the page asked for, not on whatever was last shown', () => {
    useNav.setState({ settingsSection: 'terminal' })
    openSettings('security')
    expect(useApp.getState().activity).toBe('settings')
    expect(useNav.getState().settingsSection).toBe('security')
  })
})
