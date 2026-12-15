import type { WorkspaceColor } from '../types'

/**
 * A workspace's colour, as the CSS variable that paints it.
 *
 * It lived beside the title bar's workspace switcher until that was removed;
 * the status bar and the manager still need it, so it lives here rather than in
 * either of them.
 */
export const colorVar: Record<WorkspaceColor, string> = {
  green: 'var(--ws-green)',
  purple: 'var(--ws-purple)',
  blue: 'var(--ws-blue)',
  orange: 'var(--ws-orange)',
  red: 'var(--ws-red)',
  cyan: 'var(--ws-cyan)',
  pink: 'var(--ws-pink)'
}
