// The one setup file, and it must stay nearly free for the node suite.
//
// `setupFiles` is global — Vitest has no per-environment setup list — so this
// module is imported once per test file, including the ~200 main-process files
// that will never render anything. It therefore pulls in no DOM dependency
// until it has established that it is running inside one.
//
// A renderer test declares `// @vitest-environment jsdom` at the top of the
// file; that is what makes `window` exist by the time this runs, and that is
// the only signal this file uses.
//
// The one thing it does everywhere is point the source pack at English.
//
// The app ships Simplified Chinese only, so `sourceT()` returns Chinese and
// every assertion written as `toContain('nothing to do')` would be testing a
// sentence the product no longer says. The English fixture keeps the suite
// asserting behaviour rather than one language's wording. It is a fixture, not
// a shipped pack: nothing under src/ can reach it, and the build never sees it.
import { useSourceMessagesForTests } from '../../src/shared/i18n'
import english from '../fixtures/locales/en.json'

useSourceMessagesForTests(english)

if (typeof window !== 'undefined') {
  await import('./renderer')
}

// Top-level `await` is only legal in a module, and a file with no import or
// export is a script. The dynamic import above does not count as one.
export {}
