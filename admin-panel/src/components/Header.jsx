import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import './Header.css';

/**
 * Encabezado principal del panel.
 * @returns {JSX.Element|null}
 */
function Header() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);

  /**
   * Cierra la sesión actual.
   * @returns {Promise<void>}
   */
  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  useEffect(() => {
    if (!menuOpen) return;
    const handleClick = (event) => {
      if (menuRef.current && !menuRef.current.contains(event.target)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [menuOpen]);

  if (!user) {
    return null;
  }

  const roleLabel = user.role === 'admin' || user.isMaster ? 'Administrador' : 'Editor';
  const displayName = user.fullName || user.username;
  const logoUrl = `${import.meta.env.BASE_URL}Logouaa.png`;

  return (
    <header className="app-header">
      <div className="app-header-inner">
        <div className="app-header-left">
          <div className="logo-wrap">
            <img src={logoUrl} alt="Logo UAA" className="app-logo" />
          </div>
          <div className="app-title">
            <h1>Panel de Control de Cartelería Digital</h1>
            <span>Universidad Autónoma de Asunción</span>
          </div>
        </div>
        <div className="app-header-right">
          <div className="user-menu" ref={menuRef}>
            <button
              type="button"
              className="user-button"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
            >
              <span className="user-button-name">{displayName}</span>
              <span className="user-button-role">{roleLabel}</span>
              <span className="user-chevron">▾</span>
            </button>
            {menuOpen && (
              <div className="user-dropdown" role="menu">
                <button type="button" onClick={handleLogout}>
                  Cerrar sesión
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}

export default Header;
