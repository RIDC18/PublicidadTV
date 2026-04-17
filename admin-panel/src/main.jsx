import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import './index.css'
import App from './App.jsx'
import { AuthProvider } from './auth/AuthContext'

// Manejo global de errores para diagnóstico.
window.addEventListener('error', (event) => {
  console.error('Error global capturado:', event.error || event.message);
});

window.addEventListener('unhandledrejection', (event) => {
  console.error('Promesa rechazada sin manejar:', event.reason);
});

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter basename="/publicidadtv/admin">
      <AuthProvider>
        <App />
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
)
