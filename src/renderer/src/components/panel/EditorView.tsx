import { useEffect, useRef } from 'react'
import { useApp } from '../../store/app'
import type { EditorTab } from '../../store/app'
import { toast } from '../../store/toast'
import { useT } from '../../lib/i18n'

/**
 * An SFTP file opened as a tab in the terminal column, in place of the shell.
 * The buffer lives in the store (see EditorTab) so it survives the Files pane
 * being folded away; this component only renders it and owns the write-back.
 */
export function EditorView({ editor }: { editor: EditorTab }): React.JSX.Element {
  const t = useT()
  const setEditorContent = useApp((s) => s.setEditorContent)
  const markEditorSaved = useApp((s) => s.markEditorSaved)
  const closeEditorTab = useApp((s) => s.closeEditorTab)
  const area = useRef<HTMLTextAreaElement>(null)

  // Focus the buffer when the tab first mounts. Splitting/folding remounts the
  // view, and putting the cursor in the shell instead would be surprising.
  useEffect(() => {
    area.current?.focus()
  }, [editor.id])

  const dirty = editor.content !== editor.saved

  const save = async (): Promise<void> => {
    const res = await window.opsmaxx?.sftp.write(editor.key, editor.path, editor.content)
    if (res?.ok) {
      markEditorSaved(editor.id)
      toast(t('panel.files.saved', { name: editor.name }), 'ok')
    } else {
      // The buffer stays open with the text on screen, so a retry writes
      // exactly what the user is looking at rather than a stale copy.
      toast(
        res?.error
          ? t('panel.files.fail.failedDetail.save', { what: editor.name, error: res.error })
          : t('panel.files.fail.failed.save', { what: editor.name }),
        'error',
        { label: t('panel.files.tryAgain'), run: () => void save() }
      )
    }
  }

  // Ctrl/Cmd+S writes the buffer, matching the editor convention rather than
  // letting the browser's Save Page dialog take over.
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      if (dirty) void save()
    }
  }

  return (
    <div className="editor-view">
      <div className="editor-view-bar">
        <span className="editor-path mono" title={editor.path}>
          {editor.path}
        </span>
        <span className="spacer" />
        <span className="faint mono" style={{ fontSize: 11 }}>
          {t('panel.files.editor.bytes', { count: editor.content.length })}
          {dirty ? ` · ${t('panel.files.editor.modified')}` : ''}
        </span>
        <button className="btn small" onClick={() => closeEditorTab(editor.id)}>
          {t('common.close')}
        </button>
        <button className="btn primary small" disabled={!dirty} onClick={() => void save()}>
          {t('common.save')}
        </button>
      </div>
      <textarea
        ref={area}
        className="editor-area mono"
        value={editor.content}
        spellCheck={false}
        onChange={(e) => setEditorContent(editor.id, e.target.value)}
        onKeyDown={onKeyDown}
      />
    </div>
  )
}
