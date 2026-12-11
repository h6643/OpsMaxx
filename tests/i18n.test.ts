import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import {
  LOCALES,
  loadMessages,
  parseLanguagePref,
  resolveLocale,
  translate,
  type Locale,
  type MessageKey,
  type Messages
} from '../src/shared/i18n'

const pack = (l: string): Messages => JSON.parse(readFileSync(`src/shared/locales/${l}.json`, 'utf8'))
const zh = pack('zh-CN')
const PLURAL = /_(zero|one|two|few|many|other)$/
const base = (k: string): string => k.replace(PLURAL, '')

describe('the language pack', () => {
  // Simplified Chinese is the only shipped language, so there is no second pack
  // to compare against. What can still be wrong without anyone reading it is the
  // pack itself, and these are the ways.
  it('ships exactly one pack', () => {
    expect([...LOCALES]).toEqual(['zh-CN'])
  })

  it('has no empty strings', () => {
    expect(Object.entries(zh).filter(([, v]) => typeof v !== 'string' || !v.trim())).toEqual([])
  })

  it('gives every plural key an _other form, which is the only form Chinese asks for', () => {
    // Chinese selects `other` for every count, so a key with `_one` and no
    // `_other` would fall back to the bare key and print nothing but its name.
    const plurals = new Set(Object.keys(zh).filter((k) => PLURAL.test(k)).map(base))
    expect([...plurals].filter((b) => !(`${b}_other` in zh))).toEqual([])
  })

  it('uses no _one forms, which Chinese never selects', () => {
    expect(Object.keys(zh).filter((k) => k.endsWith('_one'))).toEqual([])
  })

  it('names every placeholder it carries a value for in the same shape', () => {
    const malformed = Object.entries(zh).filter(([, v]) => {
      const opened = (v.match(/\{\{/g) ?? []).length
      const closed = (v.match(/\}\}/g) ?? []).length
      return opened !== closed
    })
    expect(malformed.map(([k]) => k)).toEqual([])
  })

  it.each<Locale>([...LOCALES])('%s loads through the same path the app uses', async (l) => {
    expect(Object.keys(await loadMessages(l)).length).toBeGreaterThan(0)
  })
})

describe('translate', () => {
  const key = 'menu.edit' as MessageKey

  it('prints the key rather than a blank when the pack lacks one', () => {
    expect(translate({}, key)).toBe('menu.edit')
  })

  it('picks the plural form the language asks for, then _other', () => {
    const m = { 'x_other': '{{count}} 个文件' }
    const k = 'x' as MessageKey
    // Chinese selects `other` for 1 as well, so one form covers both.
    expect(translate(m, k, { count: 1 })).toBe('1 个文件')
    expect(translate(m, k, { count: 3 })).toBe('3 个文件')
  })

  it('leaves a placeholder it has no value for, rather than printing "undefined"', () => {
    expect(translate({ k: 'Hi {{name}} {{other}}' }, 'k' as MessageKey, { name: 'Ana' })).toBe('Hi Ana {{other}}')
  })
})

describe('resolveLocale', () => {
  it('gives a system preference Simplified Chinese', () => {
    expect(resolveLocale('system')).toBe('zh-CN')
  })

  it('lets an explicit choice through', () => {
    expect(resolveLocale('zh-CN')).toBe('zh-CN')
  })

  it('treats anything unrecognised on disk as "system"', () => {
    expect(parseLanguagePref('klingon')).toBe('system')
    expect(parseLanguagePref(undefined)).toBe('system')
    // Languages that are no longer offered degrade to the OS preference, which
    // is Simplified Chinese.
    expect(parseLanguagePref('fr')).toBe('system')
    expect(parseLanguagePref('en')).toBe('system')
    expect(parseLanguagePref('en-XA')).toBe('system')
    expect(parseLanguagePref('zh-CN')).toBe('zh-CN')
  })
})

describe('the shared translator', () => {
  it('speaks the source pack from the first frame, with nothing to load', async () => {
    const { st, sourceT } = await import('../src/shared/i18n')
    const key = 'menu.edit' as MessageKey
    // The suite is aliased to the English fixture — see vitest.config.ts.
    expect(st(key)).toBe('Edit')
    expect(sourceT(key)).toBe('Edit')
  })

  it('reads the same words whether or not the pack has loaded', async () => {
    const { st, setSharedTranslator, sourceT, loadTranslator } = await import('../src/shared/i18n')
    const key = 'menu.edit' as MessageKey
    try {
      setSharedTranslator(await loadTranslator('zh-CN'))
      expect(st(key)).toBe('Edit')
      expect(sourceT(key)).toBe('Edit')
    } finally {
      setSharedTranslator(sourceT)
    }
  })

  it('keeps names that are stored with a grant on the source strings', async () => {
    const { setSharedTranslator, sourceT, loadTranslator } = await import('../src/shared/i18n')
    const { resolveDefaultSessionGroup, sessionModeLabel } = await import('../src/shared/mcp')
    try {
      setSharedTranslator(await loadTranslator('zh-CN'))
      expect(resolveDefaultSessionGroup(null, []).name).toBe('No AI Access')
      expect(sessionModeLabel('auto', undefined, sourceT)).toBe('Auto')
    } finally {
      setSharedTranslator(sourceT)
    }
  })

  it('is never pointed anywhere by main', () => {
    let hits = ''
    try {
      hits = execFileSync('git', ['grep', '-l', 'setSharedTranslator', '--', 'src/main', 'src/preload'], {
        encoding: 'utf8'
      })
    } catch (e) {
      // Exit 1 is git grep finding nothing, which is the point.
      if ((e as { status?: number }).status !== 1) throw e
    }
    expect(hits).toBe('')
  })
})
