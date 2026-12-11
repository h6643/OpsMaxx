import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The ngrok dialog has to let somebody supply an authtoken directly. The token
 * goes to main, is sealed by the OS credential store, and the profile keeps
 * only a reference.
 *
 * It also must not draw two Cancel buttons: `Modal` renders its own, and
 * `footer` is for EXTRA controls beside it, so a hand-rolled Cancel/Save pair
 * in there duplicates one and puts the commit in the wrong place.
 */

const SRC = readFileSync(
  join(__dirname, '..', 'src/renderer/src/components/vpn/NgrokSetup.tsx'),
  'utf8'
)
const EN: Record<string, string> = JSON.parse(
  readFileSync(join(__dirname, '..', 'tests/fixtures/locales/en.json'), 'utf8')
)

describe('the footer', () => {
  it('uses the modal’s own commit and cancel', () => {
    expect(SRC).toMatch(/confirm=\{\{\s*label: saving \? t\('common\.saving'\) : t\('common\.save'\)/)
    expect(EN['common.save']).toBe('Save')
  })

  it('does not hand-roll a second Cancel', () => {
    // One Cancel remains — the inline add's own — and it is inside the token
    // form rather than the footer, so this counts footers, not the word.
    expect(SRC).not.toMatch(/footer=\{[\s\S]*?(Cancel|common\.cancel)[\s\S]*?\}\s*\n\s*>/)
  })
})

describe('the authtoken field', () => {
  it('offers a field to add one rather than describing the task', () => {
    expect(SRC).toContain("t('vpn.ngrok.authtoken')")
    expect(SRC).toMatch(/type="password"/)
  })

  it('sends the token to main and uses the reference it returns', () => {
    expect(SRC).toContain('window.opsmaxx?.vpn.ngrokToken')
    expect(SRC).toMatch(/authtokenRef = stored\.tokenRef/)
  })

  it('reports a credential store that refused the write', () => {
    expect(SRC).toMatch(/if \(!stored\?\.ok \|\| !stored\.tokenRef\)/)
    expect(SRC).toContain("toast(stored?.error ?? t('vpn.ngrok.storeRefused'), 'error')")
  })

  it('says where an ngrok token comes from', () => {
    expect(SRC).toContain('https://dashboard.ngrok.com/get-started/your-authtoken')
  })

  it('still keeps the token out of the profile', () => {
    // A token typed into a profile would have to live somewhere; the profile
    // keeps only a reference to the OS-keychain record.
    expect(SRC).toMatch(/kind: 'ngrok',\s*authtokenRef,/)
    expect(SRC).not.toMatch(/authtoken:\s*token/)
  })
})

describe('the endpoints', () => {
  // Somebody opening this dialog often wants only the agent and its authtoken
  // saved. A pre-filled `web -> 3000` row with an unticked exposure box made
  // that impossible: Save stayed disabled until they published a port they
  // did not mean to.
  it('start empty for a new profile', () => {
    expect(SRC).toMatch(/useState<NgrokTunnel\[\]>\(existing\?\.spec\.tunnels \?\? \[\]\)/)
  })

  it('are folded into a disclosure, open only when editing one that has some', () => {
    expect(SRC).toMatch(/<details className="disclosure"[^>]*open=\{endpointsOpen\}/)
    expect(SRC).toMatch(/existing\?\.spec\.tunnels\.length \?\? 0\) > 0/)
  })

  it('do not hold Save back when there are none', () => {
    expect(SRC).not.toMatch(/tunnels\.length > 0 &&\s*\n\s*tunnels\.every/)
  })

  it('still need the exposure box ticked for every one that is added', () => {
    expect(SRC).toMatch(/tunnels\.every\([\s\S]*?tn\.acknowledgedExposure\s*\)/)
  })
})
