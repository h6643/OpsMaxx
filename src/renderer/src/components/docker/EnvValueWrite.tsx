import { useState } from 'react'
import { AlertTriangle, Check, KeyRound, Loader2 } from 'lucide-react'

import type { ComposeEnvWriteResult } from '../../../../shared/compose'
import { bridgeHas } from '../../lib/bridge'
import { useT } from '../../lib/i18n'
import { Trans } from '../../lib/Trans'

// Setting one `.env` variable from the OS credential store.
//
// The value is typed here, written straight to the OS keychain, and referred
// to by id. `writeEnvValue` on the preload has no `value` parameter at all,
// which is enforced by `ComposePreloadBridge` rather than by this file
// remembering.
//
// AND IT CANNOT TELL YOU WHETHER THE VALUE IS ALREADY THE SAME. Knowing that
// would mean reading the existing one to compare, which is the read the whole
// compose module is arranged to avoid. `ENV_WRITE_DISCLOSURE` says so on
// screen, because an operator who expects a no-op and gets a write should have
// been told, and because a limitation nobody states reads as a bug.

export interface EnvValueWriteProps {
  cfg: unknown
  serverId: string
  path: string
  name: string
  sudo?: boolean
  /** Re-read the env summary. The panel owns that read; this only asks. */
  onWritten: () => void
}

export function EnvValueWrite({
  cfg,
  serverId,
  path,
  name,
  sudo,
  onWritten
}: EnvValueWriteProps): React.JSX.Element | null {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [secretValue, setSecretValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ComposeEnvWriteResult | null>(null)

  const bridge = window.opsmaxx?.compose as Record<string, unknown> | undefined
  // An older preload has no such method, and a button that cannot do anything
  // is worse than no button.
  if (!bridgeHas(bridge, 'writeEnvValue')) return null

  const openForm = (): void => {
    setOpen(true)
  }

  if (!open) {
    return (
      <button
        className="btn quiet"
        style={{ fontSize: 11 }}
        onClick={openForm}
        aria-label={t('docker.envWrite.openLabel', { name })}
      >
        <KeyRound size={11} /> {t('docker.envWrite.open')}
      </button>
    )
  }

  const ready = secretValue.trim() !== ''

  const run = async (): Promise<void> => {
    setBusy(true)
    setResult(null)
    try {
      const secretId = `env-secret:${crypto.randomUUID()}`
      const stored = await window.opsmaxx?.secrets.set(secretId, secretValue)
      if (stored === false) {
        setResult({ ok: false, reason: t('docker.envWrite.couldNotStore') })
        return
      }
      const r = (await (
        window.opsmaxx?.compose as unknown as {
          writeEnvValue: (
            c: unknown,
            req: { path: string; name: string; serverId: string },
            ref: { secretId: string; slot: string; fieldKey?: string },
            opts?: { sudo?: boolean }
          ) => Promise<ComposeEnvWriteResult>
        }
      ).writeEnvValue(
        cfg,
        { path, name, serverId },
        { secretId, slot: 'password' },
        { sudo }
      )) as ComposeEnvWriteResult
      setResult(r)
      if (r.ok) onWritten()
    } catch {
      setResult({ ok: false, reason: t('docker.envWrite.couldNotRun') })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="col" style={{ gap: 6, marginTop: 4 }}>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <span className="mono" style={{ fontSize: 11 }}>
          {name}
        </span>
        <input
          className="input"
          style={{ fontSize: 11 }}
          type="password"
          aria-label={t('docker.envWrite.secretLabel')}
          placeholder={t('docker.envWrite.secretPlaceholder')}
          value={secretValue}
          onChange={(e) => setSecretValue(e.target.value)}
          disabled={busy}
        />
        <button className="btn" style={{ fontSize: 11 }} onClick={() => void run()} disabled={busy || !ready}>
          {busy ? <Loader2 size={11} className="spin" /> : null}
          {busy ? t('docker.envWrite.writing') : t('docker.envWrite.write')}
        </button>
        <button className="btn quiet" style={{ fontSize: 11 }} onClick={() => setOpen(false)} disabled={busy}>
          {t('common.cancel')}
        </button>
      </div>

      <span className="faint" style={{ fontSize: 11 }}>
        {t('shared.envWrite.disclosure')}
      </span>

      {result !== null && result.ok && (
        <div className="row" style={{ gap: 6, fontSize: 11, color: 'var(--ok)' }}>
          <Check size={11} />
          {/* Which line, never what is on it. */}
          <span>
            {result.action === 'append'
              ? t('docker.envWrite.appended', { name: result.name, path })
              : t('docker.envWrite.replaced', { name: result.name, line: String(result.line), path })}{' '}
            <Trans
              i18nKey="docker.envWrite.backup"
              values={{ backup: result.backup }}
              components={{ mono: <span className="mono" /> }}
            />
          </span>
        </div>
      )}
      {result !== null && !result.ok && (
        <div className="row" style={{ gap: 6, fontSize: 11, color: 'var(--danger)' }}>
          <AlertTriangle size={11} />
          <span>{result.reason}</span>
        </div>
      )}
    </div>
  )
}
