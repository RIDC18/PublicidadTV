import React, { useCallback, useEffect, useState } from 'react';
import { SERVER_URL } from '../config';
import { useAuth } from '../auth/AuthContext';
import './Users.css';

const ROLE_LABELS = {
  admin: 'Administrador',
  editor: 'Editor',
};

function Users() {
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [form, setForm] = useState({ email: '', fullName: '', password: '', role: 'editor' });
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState({ email: '', fullName: '', password: '', role: 'editor' });
  const [saving, setSaving] = useState(false);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`${SERVER_URL}/api/users`, {
        credentials: 'include',
      });
      if (!response.ok) {
        throw new Error('No se pudieron cargar los usuarios.');
      }
      const data = await response.json();
      setUsers(data.users || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [SERVER_URL]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  const formatDate = (timestamp) => {
    const numeric = Number(timestamp);
    if (!Number.isFinite(numeric)) return '—';
    try {
      return new Date(numeric).toLocaleString();
    } catch (err) {
      return '—';
    }
  };

  const handleCreateChange = (event) => {
    const { name, value } = event.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleCreate = async (event) => {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const response = await fetch(`${SERVER_URL}/api/users`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(form),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.message || 'No se pudo crear el usuario.');
      }
      const data = await response.json();
      setUsers((prev) => [...prev, data.user]);
      setForm({ email: '', fullName: '', password: '', role: 'editor' });
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (user) => {
    setEditingId(user.id);
    setEditForm({
      email: user.email || '',
      fullName: user.fullName || user.username,
      password: '',
      role: user.isMaster ? 'admin' : (user.role || 'editor'),
    });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditForm({ email: '', fullName: '', password: '', role: 'editor' });
  };

  const handleEditChange = (event) => {
    const { name, value } = event.target;
    setEditForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleEditSave = async (user) => {
    setError(null);
    setSaving(true);
    try {
      const payload = {};
      if (editForm.email && editForm.email !== user.email) {
        payload.email = editForm.email;
      }
      if (editForm.fullName && editForm.fullName !== user.fullName) {
        payload.fullName = editForm.fullName;
      }
      if (editForm.password) {
        payload.password = editForm.password;
      }
      const currentRole = user.isMaster ? 'admin' : (user.role || 'editor');
      const canEditRole = !user.isMaster && currentUser?.id !== user.id;
      if (canEditRole && editForm.role && editForm.role !== currentRole) {
        payload.role = editForm.role;
      }

      if (Object.keys(payload).length === 0) {
        setError('No hay cambios para aplicar.');
        setSaving(false);
        return;
      }

      const response = await fetch(`${SERVER_URL}/api/users/${user.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.message || 'No se pudo actualizar el usuario.');
      }
      const data = await response.json();
      setUsers((prev) => prev.map((item) => (item.id === user.id ? data.user : item)));
      cancelEdit();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (user) => {
    if (!window.confirm(`¿Eliminar usuario "${user.username}"?`)) {
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const response = await fetch(`${SERVER_URL}/api/users/${user.id}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.message || 'No se pudo eliminar el usuario.');
      }
      setUsers((prev) => prev.filter((item) => item.id !== user.id));
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="users-page">
      <div className="users-card">
        <div className="users-header">
          <h2>Administrar usuarios</h2>
          <p>Crear, editar o eliminar accesos al panel.</p>
        </div>

        <form className="users-form" onSubmit={handleCreate}>
          <input
            type="email"
            name="email"
            placeholder="Correo"
            value={form.email}
            onChange={handleCreateChange}
            required
          />
          <input
            type="text"
            name="fullName"
            placeholder="Nombre y apellido"
            value={form.fullName}
            onChange={handleCreateChange}
            required
          />
          <input
            type="password"
            name="password"
            placeholder="Contraseña"
            value={form.password}
            onChange={handleCreateChange}
            required
          />
          <select name="role" value={form.role} onChange={handleCreateChange}>
            <option value="editor">Editor</option>
            <option value="admin">Administrador</option>
          </select>
          <button type="submit" disabled={saving}>Crear</button>
        </form>

        {error && <div className="error-message">{error}</div>}

        {loading ? (
          <p>Cargando usuarios...</p>
        ) : (
          <div className="users-list">
            {users.map((user) => {
              const isEditing = editingId === user.id;
              const isSelf = currentUser?.id === user.id;
              const roleLabel = ROLE_LABELS[user.role] || (user.isMaster ? ROLE_LABELS.admin : ROLE_LABELS.editor);
              const isAdminRole = user.role === 'admin' || user.isMaster;
              const displayName = user.fullName || user.username;
              return (
                <div key={user.id} className={`users-row ${user.isMaster ? 'is-master' : ''}`}>
                  <div className="users-main">
                    {isEditing ? (
                      <div className="users-edit-fields">
                        <input
                          type="email"
                          name="email"
                          value={editForm.email}
                          onChange={handleEditChange}
                          placeholder="Correo"
                        />
                        <input
                          type="text"
                          name="fullName"
                          value={editForm.fullName}
                          onChange={handleEditChange}
                          placeholder="Nombre y apellido"
                        />
                        <input
                          type="password"
                          name="password"
                          value={editForm.password}
                          onChange={handleEditChange}
                          placeholder="Nueva contraseña"
                        />
                        <select
                          name="role"
                          value={editForm.role}
                          onChange={handleEditChange}
                          disabled={user.isMaster || isSelf}
                        >
                          <option value="editor">Editor</option>
                          <option value="admin">Administrador</option>
                        </select>
                      </div>
                    ) : (
                      <>
                        <div className="users-name">
                          {displayName}
                          {user.isMaster && <span className="pill">Maestro</span>}
                          <span className={`pill role-pill ${isAdminRole ? 'role-admin' : 'role-editor'}`}>
                            {roleLabel}
                          </span>
                          {isSelf && <span className="pill">Tú</span>}
                        </div>
                        <div className="users-identity">
                          <span>Correo: {user.email || 'Sin correo'}</span>
                          <span>Usuario: {user.username}</span>
                        </div>
                        <div className="users-date">Creado: {formatDate(user.createdAt)}</div>
                      </>
                    )}
                  </div>
                  <div className="users-actions">
                    {isEditing ? (
                      <>
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={cancelEdit}
                          disabled={saving}
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          onClick={() => handleEditSave(user)}
                          disabled={saving}
                        >
                          Guardar
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => startEdit(user)}
                          disabled={saving}
                        >
                          Editar
                        </button>
                        <button
                          type="button"
                          className="btn-danger"
                          onClick={() => handleDelete(user)}
                          disabled={saving || user.isMaster || isSelf}
                        >
                          Eliminar
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export default Users;
