/**
 * A failed on-demand read, shown as-is.
 *
 * The vault-specific unlock banner went away with the vault: there is no
 * locked state left to offer a remedy for. Every other failure (sudo refused,
 * binary missing, host unreachable) is passed through untouched so the
 * diagnosis is not hidden.
 */
export function PanelError({
  error,
  onRetry
}: {
  error: string | null
  /** Kept at the call sites while they migrate; no longer used. */
  reason?: string
  onRetry?: () => void
}): React.JSX.Element | null {
  if (error === null || error === '') return null
  return (
    <div className="panel-note is-alarm">
      <span className="grow">{error}</span>
      {onRetry && (
        <button className="btn secondary size-24" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  )
}
