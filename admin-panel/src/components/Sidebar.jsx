import React from 'react';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import './Sidebar.css';

/**
 * Barra lateral de navegación.
 * @returns {JSX.Element|null}
 */
function Sidebar() {
  const { user } = useAuth();

  if (!user) {
    return null;
  }

  return (
    <aside className="app-sidebar">
      <div className="sidebar-title">Navegación</div>
      <nav className="sidebar-nav">
        <NavLink to="/" end className={({ isActive }) => (isActive ? 'active' : '')}>
          Contenido
        </NavLink>
        {(user.role === 'admin' || user.isMaster) && (
          <NavLink to="/users" className={({ isActive }) => (isActive ? 'active' : '')}>
            Usuarios
          </NavLink>
        )}
      </nav>
    </aside>
  );
}

export default Sidebar;
