/**
 * A failed on-demand read.
 *
 * Deliberately NOT a general error prettifier: a read that failed because sudo
 * was refused, a credential is missing or a binary is absent keeps saying so.
 * A component that started rewording those would be hiding the diagnosis this
 * app spends its effort on.
 */
export function PanelError({
  error
}: {
  /** The failure as it arrived. Null renders nothing. */
  error: string | null
}): React.JSX.Element | null {
  if (error === null || error === '') return null
  return <div className="panel-note is-alarm">{error}</div>
}
