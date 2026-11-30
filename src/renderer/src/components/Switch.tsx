import { cn } from '../lib/utils'

interface SwitchProps {
  checked: boolean
  onChange?: (next: boolean) => void
  disabled?: boolean
  title?: string
  label?: string
  /** sm 用于侧栏等紧凑场景 */
  size?: 'sm' | 'md'
}

/**
 * 统一的开关按钮。
 * 总开关关闭时，子开关通过 disabled 变成不可操作，但 checked 仍取自身状态，
 * 这样“关闭总开关不改变子开关状态”的语义在视觉与数据上都成立。
 */
export function Switch({
  checked,
  onChange,
  disabled = false,
  title,
  label,
  size = 'md'
}: SwitchProps): React.JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-disabled={disabled || undefined}
      disabled={disabled}
      title={title}
      className={cn('switch', size === 'sm' && 'sm', checked && 'on')}
      onClick={(event) => {
        event.stopPropagation()
        if (disabled) return
        onChange?.(!checked)
      }}
    >
      <span />
    </button>
  )
}
