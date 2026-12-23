// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { stubBridge } from './setup/renderer'
import { Settings, searchSettings } from '../src/renderer/src/components/settings/Settings'
import { SETTINGS_SECTIONS, useNav } from '../src/renderer/src/store/nav'

// Settings used to have no search, and rows were grouped across long sections
// with no way to find one without already knowing which page owned it. These
// tests cover the vocabulary people actually type and the jump from a result
// back to the exact row it names.

beforeEach(() => {
  stubBridge({
    autoStart: { get: () => Promise.resolve({ supported: false, reason: 'not here' }) },
    updates: { state: () => Promise.resolve(null), onState: () => () => undefined }
  })
})

const TOGGLE = 'Alert threshold'

describe('the words people actually type reach the setting', () => {
  it.each(['threshold', 'alert threshold', 'cpu threshold', 'cpu limit', 'percent limit'])(
    '“%s” finds the alert threshold row',
    (query) => {
      const titles = searchSettings(query).map((e) => e.title)
      expect(titles).toContain(TOGGLE)
    }
  )

  it('sends it to the section that owns it', () => {
    const hit = searchSettings('cpu limit').find((e) => e.title === TOGGLE)
    expect(hit?.section).toBe('monitoring')
  })

  // Anti-vacuity: a matcher that returned everything would pass every test
  // above and be useless in the product.
  it('does not return the whole list for any of them', () => {
    const all = searchSettings('e').length
    expect(searchSettings('cpu limit').length).toBeLessThan(all)
    expect(searchSettings('zzzz')).toEqual([])
  })

  // Every word has to appear somewhere: two terms narrow rather than widen.
  it('narrows as words are added rather than accumulating matches', () => {
    expect(searchSettings('webhook recovers').map((e) => e.title)).toEqual([
      'Also send when it recovers'
    ])
  })

  // The index doubles as the jump target: a result finds its row again by
  // matching its title against the rendered `.s-title`. A title invented here
  // navigates to the right page and then silently highlights nothing. Index and
  // row share one key, so the key appears at least twice: once in the index and
  // once where the row renders it.
  it('indexes the label the row actually renders', () => {
    const src = readSettingsSource()
    for (const entry of searchSettings('cpu limit')) {
      const uses = src.split(`'${entry.titleKey}'`).length - 1
      expect(uses, entry.titleKey).toBeGreaterThan(1)
    }
  })
})

function readSettingsSource(): string {
  return readFileSync(join(__dirname, '../src/renderer/src/components/settings/Settings.tsx'), 'utf8')
}

describe('the settings screen can be searched', () => {
  it('offers a search box', () => {
    render(<Settings />)
    expect(screen.getByLabelText('Search settings')).not.toBeNull()
  })

  // Settings opens on Appearance, and it used to be the one section the nav did
  // not list: the page showed on arrival while the sidebar claimed you were
  // nowhere, and there was no way back to it after visiting another section.
  // Every declared section is a page, so every declared section needs an entry.
  it('lists every section, appearance included and first', () => {
    render(<Settings />)
    const items = [...document.querySelectorAll('.settings-nav .nav-item')].map((b) =>
      (b.textContent ?? '').trim()
    )
    expect(items).toHaveLength(SETTINGS_SECTIONS.length)
    expect(items[0]).toBe('Appearance')
    expect(SETTINGS_SECTIONS).not.toContain('notifications')
  })

  it('lists the alert threshold row, with the page it is on', async () => {
    render(<Settings />)
    await userEvent.type(screen.getByLabelText('Search settings'), 'cpu limit')

    const hit = screen.getByRole('option', { name: /Alert threshold/ })
    // Which page it will take you to, before you press it.
    expect(hit.textContent).toContain('Monitoring')
  })

  it('takes you to the section and marks the row it sent you to', async () => {
    render(<Settings />)
    await userEvent.type(screen.getByLabelText('Search settings'), 'cpu limit')
    await userEvent.click(screen.getByRole('option', { name: /Alert threshold/ }))

    expect(useNav.getState().settingsSection).toBe('monitoring')
    // The row, not just the page: Monitoring is long enough that arriving at
    // the top of it is arriving somewhere else.
    const marked = document.querySelector('.setting-row.setting-hit')
    expect(marked?.textContent).toContain(TOGGLE)
    // The result list gives the section list back rather than standing over
    // the page it just jumped to.
    expect(document.querySelector('.settings-results')).toBeNull()
  })

  it('says so when nothing matches instead of showing an empty box', async () => {
    render(<Settings />)
    await userEvent.type(screen.getByLabelText('Search settings'), 'qqqqzz')
    expect(document.querySelector('.settings-results')?.textContent).toContain('No setting matches')
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(0)
  })
})
