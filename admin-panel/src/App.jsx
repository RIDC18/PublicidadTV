import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import Header from './components/Header';
import ContentList from './components/ContentList';
import Sidebar from './components/Sidebar';
import ErrorBoundary from './components/ErrorBoundary';
import ProtectedRoute from './auth/ProtectedRoute';
import AdminRoute from './auth/AdminRoute';
import Login from './pages/Login';
import Users from './pages/Users';
import { UploadProvider } from './uploads/UploadContext';
import './App.css';

/**
 * Componente raíz de la aplicación.
 * @returns {JSX.Element}
 */
function App() {
  return (
    <ErrorBoundary>
      <UploadProvider>
        <div className="App">
          <Header />
          <div className="app-shell">
            <Sidebar />
            <main>
              <Routes>
                <Route path="/login" element={<Login />} />
                <Route
                  path="/"
                  element={(
                    <ProtectedRoute>
                      <ContentList />
                    </ProtectedRoute>
                  )}
                />
                <Route
                  path="/users"
                  element={(
                    <AdminRoute>
                      <Users />
                    </AdminRoute>
                  )}
                />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </main>
          </div>
        </div>
      </UploadProvider>
    </ErrorBoundary>
  );
}

export default App;
