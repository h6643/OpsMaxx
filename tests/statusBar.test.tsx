// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { stubBridge } from './setup/renderer'
import { StatusBar } from '../src/renderer/src/components/layout/StatusBar'
import { ActivityBar } from '../src/renderer/src/components/layout/ActivityBar'
import { useApp } from '../src/renderer/src/store/app'
import { useNav } from '../src/renderer/src/store/nav'

// The status bar, rendered — the third component in this suite and the one that
// is here to show the harness is not shaped around DockerPanel.
//
// It is also where a real defect lived. The alert chip's tooltip used to build
// its label with a ternary over two kinds; when `disk` became a third
// AlertKind, every disk alert arrived in the status bar labelled "Memory". The
// fix was `LABEL[a.kind]` — a Record, so a fourth kind is a type error rather
// than a mislabelled alarm — and the comment in StatusBar.tsx says so. Nothing
// tested it: the tooltip is a string built during render, which is exactly what
// a readFileSync-and-regex test cannot evaluate.

describe('StatusBar', () => {

  it('renders the active workspace and the session count', () => {
    stubBridge({})
    useApp.setState({ tabs: [] })

    render(<StatusBar />)

    expect(document.body.textContent).toContain('Personal')
    expect(document.body.textContent).toContain('0 sessions')
  })

  // The sampler warning is the other thing this bar is responsible for saying,
  // and it is the one an operator most needs: an alert count of zero means
  // nothing when the thing that counts them has stopped.
  // there: `setActivity('settings')` opens Settings on whichever page was last
  // shown, so pressing "Backup out of date" while Appearance was the last page
  // landed on Appearance. A pointer that opens the wrong page teaches the user
  // the button is broken.
  it('lands on Backup & Restore, not on whatever Settings page was last open', () => {
    stubBridge({})
    useNav.setState({ settingsSection: 'appearance' })
    useApp.getState().setSettings({ backupDirty: true })

    render(<StatusBar />)
    fireEvent.click(screen.getByRole('button', { name: /Backup out of date/ }))

    expect(useApp.getState().activity).toBe('settings')
    expect(useNav.getState().settingsSection).toBe('backup')
  })

  // These three used to be static: "local ok", "Online" and a Bell, drawn with
  // no data behind them and no handler. A chip that always says "ok" cannot
  // tell you anything by saying it.
  it('draws no chip that has no data behind it', () => {
    stubBridge({})

    render(<StatusBar />)

    expect(document.body.textContent).not.toMatch(/\blocal\b/)
    expect(document.body.textContent).not.toMatch(/\bok\b/)
  })

  it('reads the network state from the OS and follows it', () => {
    stubBridge({})
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)

    render(<StatusBar />)
    expect(document.body.textContent).toContain('Online')

    onLine.mockReturnValue(false)
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(document.body.textContent).toContain('Offline')
    expect(document.body.textContent).not.toContain('Online')
    expect(document.querySelector('.statusbar .state-dot.is-alarm')).not.toBeNull()

    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    expect(document.body.textContent).toContain('Online')
    onLine.mockRestore()
  })

})
