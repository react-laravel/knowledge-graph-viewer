import { useEffect, useRef } from 'react'

const shortcuts = [
  ['显示/关闭快捷键', <><kbd>?</kbd> / <kbd>/</kbd></>],
  ['移动视角', '拖拽画布'],
  ['拖拽节点', <><kbd>Space</kbd> + 拖拽</>],
  ['选择节点/连线', '单击'],
  ['切换中心', '选择节点后点“设为中心”'],
  ['渐进展开', '选择该模式后单击节点'],
  ['移动已有节点', '选中后点“移动到…”'],
  ['关联节点', <><kbd>Shift</kbd>+点击 / <kbd>L</kbd></>],
  ['编辑节点/连线', <><kbd>Enter</kbd> / <kbd>F2</kbd> / 双击</>],
  ['创建子节点', <kbd>Tab</kbd>],
  ['编辑中创建同级', <kbd>Enter</kbd>],
  ['删除所选', <kbd>Del</kbd>],
  ['撤销', <kbd>⌘Z</kbd>],
]

const textEntrySelector = [
  'textarea',
  'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="button"])',
].join(', ')

function isTextEntry(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.isContentEditable || target.matches(textEntrySelector))
}

function isHelpKey(event: KeyboardEvent) {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return false
  // 中文输入法下 Shift+/ 可能产生全角问号。
  return event.key === '?' || event.key === '/' || event.key === '？'
}

export function ShortcutsDialog() {
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const dialog = dialogRef.current
      if (!dialog) return

      if (dialog.open) {
        // 打开期间不让画布和菜单处理按键；Esc、Tab 仍由浏览器原生处理。
        event.stopPropagation()
      } else if (isTextEntry(event.target) || document.body.classList.contains('auth-pending')) {
        return
      }

      if (!isHelpKey(event)) return
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      if (dialog.open) dialog.close()
      else dialog.showModal()
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  return (
    <dialog
      ref={dialogRef}
      id="shortcuts-dialog"
      className="shortcuts-dialog"
      aria-labelledby="shortcuts-heading"
      onClick={(event) => {
        // 内容铺满对话框，直接点到 dialog 自身即为点击遮罩。
        if (event.target === event.currentTarget) event.currentTarget.close()
      }}
    >
      <div className="shortcuts-dialog-body">
        <div className="shortcuts-dialog-header">
          <h2 id="shortcuts-heading">快捷键</h2>
          <button type="button" className="btn btn-icon" aria-label="关闭快捷键" onClick={() => dialogRef.current?.close()}>×</button>
        </div>
        <ul className="shortcut-list">
          {shortcuts.map(([description, keys]) => (
            <li key={description as string}>
              <span className="shortcut-desc">{description}</span>
              <span className="shortcut-keys">{keys}</span>
            </li>
          ))}
        </ul>
      </div>
    </dialog>
  )
}
