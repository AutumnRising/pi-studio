/** pi 的思考等级：7 档，顺序固定；界面标签与探测顺序都以这里为准 */
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

export const THINKING_LABEL: Record<string, string> = {
  off: '关闭思考',
  minimal: '极简',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最大'
}

/**
 * 需要靠 thinkingLevelMap 才能出现的档位（pi 的 getSupportedThinkingLevels 规则：
 * reasoning 模型默认只给 off ~ high，xhigh / max 必须显式配了值）。
 */
export const MAPPED_LEVELS = ['xhigh', 'max'] as const

/** 可以被探测/标记的档位：off 是「不发 reasoning_effort」，不参与探测 */
export const PROBE_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
