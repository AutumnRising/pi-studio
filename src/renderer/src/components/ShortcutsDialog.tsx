import { X } from 'lucide-react'
import { useApp } from '../store/useApp'

const GROUPS: { title: string; rows: { label: string; keys: string[] }[] }[] = [
  {
    title: '会话',
    rows: [
      { label: '新建对话', keys: ['Ctrl', 'N'] },
      { label: '关闭当前对话', keys: ['Ctrl', 'W'] },
      { label: '发送消息', keys: ['Enter'] },
      { label: '换行', keys: ['Shift', 'Enter'] },
      { label: '停止生成', keys: ['Esc'] },
      { label: '压缩上下文', keys: ['Ctrl', 'Shift', 'C'] }
    ]
  },
  {
    title: '导航',
    rows: [
      { label: '首页', keys: ['Ctrl', '1'] },
      { label: '工作台', keys: ['Ctrl', '2'] },
      { label: '会话历史', keys: ['Ctrl', '3'] },
      { label: '能力中心', keys: ['Ctrl', '4'] },
      { label: '模型配置', keys: ['Ctrl', '5'] },
      { label: '设置', keys: ['Ctrl', ','] }
    ]
  },
  {
    title: '视图',
    rows: [
      { label: '命令面板', keys: ['Ctrl', 'K'] },
      { label: '切换右侧面板', keys: ['Ctrl', 'B'] },
      { label: '切换侧边栏', keys: ['Ctrl', 'Shift', 'B'] },
      { label: '切换底部终端', keys: ['Ctrl', 'J'] },
      { label: '切换主题', keys: ['Ctrl', 'Shift', 'L'] },
      { label: '刷新项目与技能', keys: ['Ctrl', 'R'] },
      { label: '快捷键说明', keys: ['Ctrl', '/'] }
    ]
  },
  {
    title: '项目与文件',
    rows: [
      { label: '添加项目目录', keys: ['Ctrl', 'O'] },
      { label: '在文件中搜索', keys: ['Ctrl', 'Shift', 'F'] },
      { label: '保存文件', keys: ['Ctrl', 'S'] },
      { label: '关闭文件预览', keys: ['Esc'] }
    ]
  }
]

export function ShortcutsDialog(): React.JSX.Element | null {
  const open = useApp((s) => s.shortcutsOpen)
  const setOpen = useApp((s) => s.setShortcutsOpen)
  if (!open) return null

  return (
    <div className="overlay center" onMouseDown={() => setOpen(false)}>
      <div className="modal" style={{ width: 720 }} onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-head">
          <span className="modal-title">键盘快捷键</span>
          <span style={{ flex: 1 }} />
          <button className="icon-button tiny" onClick={() => setOpen(false)}>
            <X size={14} />
          </button>
        </div>
        <div className="modal-body">
          <div className="shortcut-list">
            {GROUPS.map((group) => (
              <div key={group.title} className="shortcut-group">
                <div className="g-title">{group.title}</div>
                {group.rows.map((row) => (
                  <div key={row.label} className="shortcut-row">
                    <span>{row.label}</span>
                    <span className="k">
                      {row.keys.map((key) => (
                        <span key={key} className="kbd">
                          {key}
                        </span>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn primary sm" onClick={() => setOpen(false)}>
            知道了
          </button>
        </div>
      </div>
    </div>
  )
}
