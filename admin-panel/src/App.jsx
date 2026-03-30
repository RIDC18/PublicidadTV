import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import Header from './components/Header';
import ContentList from './components/ContentList';
import Sidebar from './components/Sidebar';
import ProtectedRoute from './auth/ProtectedRoute';
import AdminRoute from './auth/AdminRoute';
import Login from './pages/Login';
import Users from './pages/Users';
import './App.css';

function App() {
  return (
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
  );
}

export default App;
