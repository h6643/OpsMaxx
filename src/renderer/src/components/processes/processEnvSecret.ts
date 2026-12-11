/**
 * Write one typed environment value into the OS credential store, and hand back
 * the id that names it.
 *
 * This is its own file rather than a line in `ProcessesPanel.tsx`, and the
 * reason is a rule rather than a taste: `secrets` is on
 * `MODULE_FORBIDDEN_BRIDGE`, and `ProcessesPanel.tsx` is one of the files
 * `MODULE_FILES` walks for it. A module component importing the keychain would
 * let a module hold a credential value, which is the thing the rule is there
 * to stop — `services/processes.ts` refuses to import `services/secrets` for
 * the same reason, and `MODULE_FORBIDDEN_BRIDGE` is the renderer's half.
 *
 * What this costs is worth naming. A file beside the module that the walker
 * does not walk is the same gap `EnvValueWrite.tsx` is, and the guard says as
 * much: it is covered by review rather than by the test. So the value goes in
 * here and nowhere else, the id comes back out, and this file has no second
 * caller to drift.
 */

export type ProcessEnvSecretWrite = { ok: true; secretId: string } | { ok: false }

/**
 * Store one value and hand back the reference that names it.
 *
 * Answers `{ ok: false }` rather than throwing: `secrets.set` answers `false`
 * when the OS store refuses (which on a machine with no keyring is the
 * expected answer, not an error), and the caller has to report that and keep
 * the form open rather than catch — otherwise it is left holding a draft row
 * with neither a value nor a reference.
 *
 * The empty-value case is the caller's, not this one: it has a different
 * message (`secretRequired` versus `secretNotStored`), and checking it twice
 * would be a rule kept in two places.
 */
export async function storeProcessEnvSecret(
  value: string
): Promise<ProcessEnvSecretWrite> {
  const secretId = `proc-env:${crypto.randomUUID()}`
  const stored = await window.opsmaxx?.secrets.set(secretId, value)
  return stored === false ? { ok: false } : { ok: true, secretId }
}