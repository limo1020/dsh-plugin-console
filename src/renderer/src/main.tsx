import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import './styles/tokens.css'
import './styles/base.css'
import './styles/components.css'
import './styles/workspace.css'
import './styles/library.css'
import { App } from './App'

const container = document.getElementById('root')
const params = new URLSearchParams(location.search)
const initialTheme = params.get('theme')
const motion = params.get('motion')
if (motion === 'off' || motion === 'reduced') document.documentElement.dataset.motion = motion
if (initialTheme === 'light' || initialTheme === 'dark') document.documentElement.dataset.theme = initialTheme

if (!container) {
  throw new Error('#root 不存在：index.html 被改坏了。')
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
)
