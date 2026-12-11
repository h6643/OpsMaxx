// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { headline } from '../src/renderer/src/components/vpn/useVpnProfiles'
import { t } from '../src/renderer/src/lib/i18n'
import { useSourceMessagesForTests, type Messages } from '../src/shared/i18n'
import english from './fixtures/locales/en.json'
import { describeVpnError } from '../src/main/services/vpn/errors'

describe('the toast says something', () => {
  it('keeps the first sentence for a failure that has one', () => {
    expect(headline('The server rejected these credentials. Check the username.')).toBe(
      'The server rejected these credentials.'
    )
  })

  it('promotes the detail when the first sentence is the internal non-message', () => {
    // What OpenVPN actually produced: a toast with no fact in it, in front of
    // the one detail that explained the failure.
    expect(
      headline(
        'Something went wrong inside OpsMaxx. The management socket path is 123 bytes, which is too long: /Users/x/Library/Application Support/OpsMaxx/vpn-run/vpn-abc/mgmt/m.sock'
      )
    ).toBe('The management socket path is 123 bytes, which is too long: /Users/x/Library/Application Support/OpsMaxx/vpn-run/vpn-abc/mgmt/m.sock')
  })

  it('falls back to the generic sentence when there is genuinely nothing else', () => {
    expect(headline('Something went wrong inside OpsMaxx.')).toBe(
      'Something went wrong inside OpsMaxx.'
    )
  })

  it('leads with the versions for an engine that is too old, not with "too old"', () => {
    const detail =
      'frpc 0.61.0 is too old; OpsMaxx needs 0.62.0 or newer. Found /usr/bin/frpc (0.61.0).'
    expect(headline(describeVpnError('binary-outdated', detail), 'binary-outdated')).toBe(
      'frpc 0.61.0 is too old; OpsMaxx needs 0.62.0 or newer.'
    )
    // The row passes no code; the answer must not depend on it.
    expect(headline(describeVpnError('binary-outdated', detail))).toBe(
      'frpc 0.61.0 is too old; OpsMaxx needs 0.62.0 or newer.'
    )
  })

  it('handles a message with no sentence break', () => {
    expect(headline('  No response from the server  ')).toBe('No response from the server')
  })

  it('says the sentence from the catalog, matched by its code rather than its words', async () => {
    // Main composes the text in English, because an agent reads the same
    // result; the screen says it again from the catalog. The catalog is a
    // transformed pack here, so "came from the catalog" and "is what main
    // would have said" cannot be the same string by accident.
    const real = english as Messages
    useSourceMessagesForTests(
      Object.fromEntries(Object.entries(real).map(([k, v]) => [k, `~${v}~`])) as Messages
    )
    try {
      const said = t('main.vpn.error.port-in-use', { detail: '' })
      expect(said).not.toBe('The local port is already in use.')
      expect(said).toBe('~The local port is already in use.~')
      expect(headline(describeVpnError('port-in-use', 'Port 1080 on 127.0.0.1.'), 'port-in-use')).toBe(said)
      // The internal non-message is still recognised, and still gives way.
      expect(headline(describeVpnError('internal', 'The socket path is too long.'), 'internal')).toBe(
        'The socket path is too long.'
      )
      // What main sends for an internal failure is the catalog string itself,
      // so the match is against the same words the screen will show.
      const internal = t('main.vpn.error.internal', { detail: '' })
      expect(headline(internal, 'internal')).toBe(internal)
    } finally {
      useSourceMessagesForTests(real)
    }
  })
})

