import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The ngrok dialog, which asked for a credential and gave nobody a way to
 * supply one.
 *
 * The Authtoken field rendered a picker only when the vault already held a
 * usable entry. With an empty vault it rendered a SENTENCE — "add your ngrok
 * authtoken to the vault first, then pick it here" — beside a Save button that
 * could never enable, and no control anywhere to act on it. The user had to
 * leave, find the vault, work out which entry shape a token wants, come back
 * and reopen the dialog.
 *
 * The vault has since gone, so the offer is the one that is left: an inline add
 * in this dialog, which records the token and selects it.
 *
 * It also drew two Cancel buttons: `Modal` renders its own, and `footer` is
 * for EXTRA controls beside it, so a hand-rolled Cancel/Save pair in there
 * duplicates one and puts the commit in the wrong place.
 */

const SRC = readFileSync(
  join(__dirname, '..', 'src/renderer/src/components/vpn/NgrokSetup.tsx'),
  'utf8'
)
const EN: Record<string, string> = JSON.parse(
  readFileSync(join(__dirname, '..', 'src/shared/locales/en.json'), 'utf8')
)

describe('the footer', () => {
  it('uses the modal’s own commit and cancel', () => {
    expect(SRC).toMatch(/confirm=\{\{\s*label: t\('common\.save'\)/)
    expect(EN['common.save']).toBe('Save')
  })

  it('does not hand-roll a second Cancel', () => {
    // One Cancel remains — the inline add's own — and it is inside the token
    // form rather than the footer, so this counts footers, not the word.
    expect(SRC).not.toMatch(/footer=\{[\s\S]*?(Cancel|common\.cancel)[\s\S]*?\}\s*\n\s*>/)
  })
})

describe('the authtoken field', () => {
  it('offers to add one rather than describing the task', () => {
    expect(SRC).toContain("t('vpn.ngrok.addAuthtoken')")
    expect(EN['vpn.ngrok.addAuthtoken']).toBe('Add an authtoken')
    // The offer is a form in this dialog, not a call into a store: the add is
    // `addToken`, reached from a button that opens it.
    expect(SRC).toMatch(/const addToken = \(\): void => \{/)
    expect(SRC).toMatch(/onClick=\{\(\) => setAdding\(true\)\}/)
  })

  it('selects what it just wrote, so Save can enable', () => {
    // Recording the token and leaving the field empty would swap one dead end
    // for another.
    expect(SRC).toMatch(/setEntryId\(newToken\.trim\(\)\)/)
  })

  it('refuses to record a token that is empty', () => {
    // `addToken` answers nothing on a blank token. Silence there would leave a
    // profile whose authtoken ref points at a value that was never written.
    expect(SRC).toMatch(/if \(!newToken\.trim\(\)\) return/)
  })

  it('says where an ngrok token comes from', () => {
    expect(SRC).toContain('https://dashboard.ngrok.com/get-started/your-authtoken')
  })

  it('says nothing about a locked vault, because there is no vault', () => {
    // The rule the rest of the app follows used to be "never say the vault is
    // locked without offering to unlock it". The vault is gone, so the whole
    // branch is: the token is recorded here, not read out of a store.
    expect(SRC).not.toMatch(/UnlockVaultButton|vaultLocked|vault-locked/)
  })

  it('still keeps the token out of the profile', () => {
    // What has NOT changed, and must not: a token typed into a profile would
    // have to live somewhere, and the only place it belongs is the vault.
    expect(SRC).toMatch(/authtokenRef: \{ vaultEntryId/)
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
