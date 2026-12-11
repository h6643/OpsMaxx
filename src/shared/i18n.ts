import zh from './locales/zh-CN.json'

// Translation for main and the renderer alike: one flat JSON object, `{{name}}`
// placeholders, and plural forms as `key_one` / `key_other` (whatever
// `Intl.PluralRules` names for the language). Written here rather than
// installed because it is this much code, it needs nothing a test has to mock,
// and the same function serves a process with no React in it.
//
// Simplified Chinese is the only language this product ships, so it is also the
// source of every key: there is no second pack to fall back to, and a key that
// is missing shows as the key itself. `_one` forms are absent by design —
// Chinese has a single plural category, so `Intl.PluralRules` never selects
// `one` and every message is written as `_other`.

export const LOCALES = ['zh-CN'] as const
export type Locale = (typeof LOCALES)[number]
export type LanguagePref = 'system' | Locale

/** Each language named in itself. One entry today; the table stays so the
 *  setting's shape does not change if another pack is ever added. */
export const LOCALE_NAMES: Record<Locale, string> = {
  'zh-CN': '简体中文'
}

export type Messages = Record<string, string>
type PluralSuffix = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other'
type BaseKey<K> = K extends `${infer B}_${PluralSuffix}` ? B : K
/** Every key the pack has, with plural forms folded to their base key. */
export type MessageKey = BaseKey<keyof typeof zh>
export type Vars = Record<string, string | number>
export type Translate = (key: MessageKey, vars?: Vars) => string

// Narrowed rather than trusted: it arrives from a data file on disk.
export function parseLanguagePref(v: unknown): LanguagePref {
  return (LOCALES as readonly unknown[]).includes(v) ? (v as Locale) : 'system'
}

/** The pack to use for a preference. There is one UI language, so this is
 *  constant — kept as a function so callers and tests read the same way. */
export function resolveLocale(pref: LanguagePref): Locale {
  return pref !== 'system' && pref === 'zh-CN' ? pref : 'zh-CN'
}

function lookup(messages: Messages, key: string, vars?: Vars): string | undefined {
  if (typeof vars?.count === 'number') {
    // Chinese has one plural form, so the shipped pack carries no `_one` and
    // this branch never fires in the app. The suite's English fixture does
    // carry them, and "1 proxies" is a bug the tests should still be able to
    // see.
    if (vars.count === 1 && messages[`${key}_one`]) return messages[`${key}_one`]
    const form = new Intl.PluralRules('zh-CN').select(vars.count)
    return messages[`${key}_${form}`] ?? messages[`${key}_other`] ?? messages[key]
  }
  return messages[key]
}

export function translate(messages: Messages, key: MessageKey, vars?: Vars): string {
  const msg = lookup(messages, key, vars) ?? key
  if (!vars) return msg
  return msg.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole
  )
}

/** The one pack, already imported. There is nothing to fetch: a second language
 *  would mean a second file, and that is the change that adds the `glob` back.
 *  Kept `async` so callers do not have to change when it does. */
export async function loadMessages(locale: Locale): Promise<Messages> {
  if (locale !== 'zh-CN') throw new Error(`No language pack for ${locale}`)
  return sourceMessages
}

export async function loadTranslator(locale: Locale): Promise<Translate> {
  // One pack means a translator and the source translator are the same
  // function; returning `sourceT` rather than a closure over the messages keeps
  // every route out of a module — `t()`, `useT()`, a module-level `const tr =
  // st` — reading the same strings, which is what a second language would have
  // needed a closure for.
  await loadMessages(locale)
  return sourceT
}

/** The strings every key is defined in. `zh` in the app; the suite swaps in the
 *  English fixture (tests/setup/global.ts) so its assertions keep reading
 *  behaviour rather than one language's wording. */
let sourceMessages: Messages = zh

/** The suite's way in. Nothing under src/ may call this. */
export function useSourceMessagesForTests(messages: Messages): void {
  sourceMessages = messages
}

/** The translator for code that runs before a pack is loaded, and for text a
 *  module fixes at import time. Same strings as the loaded pack — the pack IS
 *  the source — but read synchronously from the bundled import.
 *
 *  Text that leaves the machine (a log line, an agent's answer, a webhook
 *  body) uses this, not `st()`, so it does not depend on a load having
 *  finished. */
export const sourceT: Translate = (key, vars) => translate(sourceMessages, key, vars)

// The translator shared code speaks through. A shared function runs in both
// processes: in the renderer it is drawing a screen, in main it is answering an
// agent, writing a log line or filling a webhook.
let shared: Translate = sourceT

export const st: Translate = (key, vars) => shared(key, vars)

export function setSharedTranslator(t: Translate): void {
  shared = t
}

/**
 * A lookup table whose values are read through st() each time, for a table
 * built at import, where calling st() would pin the strings too early. Callers
 * keep indexing it as before (`TABLE[id]`) and get the loaded pack.
 */
export function translatedTable<K extends string>(keys: Record<K, MessageKey>): Record<K, string> {
  return Object.defineProperties(
    {} as Record<K, string>,
    Object.fromEntries(
      Object.entries<MessageKey>(keys).map(([k, key]) => [k, { get: () => st(key), enumerable: true }])
    )
  )
}

/**
 * A failure main can tell the user about in their own language.
 *
 * `message` is the source string, because that is what logs, agents and
 * webhooks read before anything is loaded. Electron hands a renderer only the
 * message of an error a handler threw, so main's IPC wrapper (`handle` in
 * src/main/index.ts) rebuilds it from the key and values carried here. Do not
 * use it for text the renderer matches on; match on a code instead.
 */
export class LocalizedError extends Error {
  constructor(
    readonly key: MessageKey,
    readonly vars?: Vars
  ) {
    super(sourceT(key, vars))
  }
}
