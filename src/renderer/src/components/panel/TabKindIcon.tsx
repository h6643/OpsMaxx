import { Box, HardDrive, Monitor as MonitorIcon, Terminal as TerminalIcon } from 'lucide-react'
import type { Tab } from '../../types'

/**
 * What KIND of thing a session is talking to.
 *
 * With shells on this machine, servers and desktops sharing one strip, the
 * title stops being enough to tell them apart — "web" could be any of them.
 * A glyph answers it without switching to find out.
 *
 * Its own module because two strips draw it now: the title bar's entry per
 * server, and the terminal column's list of that server's sessions.
 */
export function TabKindIcon({ tab, size = 13 }: { tab: Tab; size?: number }): React.JSX.Element {
  if (tab.kind === 'rdp') return <MonitorIcon size={size} className="tab-kind" />
  if (tab.kind === 'local') return <HardDrive size={size} className="tab-kind" />
  // A shell inside a container is still an SSH tab, but it is not a shell on
  // the host and the strip is the only place that difference is visible.
  if (tab.containerRef) return <Box size={size} className="tab-kind" />
  return <TerminalIcon size={size} className="tab-kind" />
}
