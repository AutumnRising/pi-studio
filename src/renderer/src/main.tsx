import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { useApp } from './store/useApp'
import './styles/tokens.css'
import './styles/base.css'
import './styles/shell.css'
import './styles/workbench.css'
import './styles/pages.css'
import './styles/contextmenu.css'
import './styles/extra.css'

const container = document.getElementById('root')
if (!container) throw new Error('root container missing')

// 调试句柄：便于在开发者工具中检查状态（不参与业务逻辑）
;(window as unknown as { __piStudio: unknown }).__piStudio = { store: useApp }

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
)
