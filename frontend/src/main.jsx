import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import { RouterProvider } from './router.jsx'
import { AuthProvider } from './context/AuthContext.jsx'
import { ViewPreferencesProvider } from './context/ViewPreferencesContext.jsx'
import { applyTheme, savedTheme } from './themes'
import './styles/themes.css'
import './styles/global.css'
import './styles/player.css'
import './styles/playlists.css'
import './styles/montage.css'
import './styles/storage.css'
import './styles/newvideos.css'
import './styles/polish.css'
import './styles/filters.css'
import './styles/dash.css'
import { followPointer } from './fx'
import Toaster from './components/Toaster'

applyTheme(savedTheme())
followPointer()

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <RouterProvider>
      <AuthProvider>
        <ViewPreferencesProvider>
          <App />
          <Toaster />
        </ViewPreferencesProvider>
      </AuthProvider>
    </RouterProvider>
  </StrictMode>,
)
