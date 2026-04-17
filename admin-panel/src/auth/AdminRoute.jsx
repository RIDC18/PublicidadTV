import React from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from './AuthContext';

/**
 * Protege rutas de administración.
 * @param {{ children: React.ReactNode }} props
 * @returns {JSX.Element}
 */
function AdminRoute({ children }) {
  const { user, loading } = useAuth();

  if (loading) {
    return <div className="page-loading">Cargando...</div>;
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (user.role !== 'admin' && !user.isMaster) {
    return <Navigate to="/" replace />;
  }

  return children;
}

export default AdminRoute;
