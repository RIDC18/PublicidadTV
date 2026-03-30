import React, { useCallback, useEffect, useMemo, useState } from 'react';
import UploadModal from './UploadModal'; // Importar el nuevo componente
import { SERVER_URL } from '../config'; // Usaremos una constante para la URL del servidor
import './ContentList.css';

function ContentList() {
  const [playlist, setPlaylist] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [isModalOpen, setIsModalOpen] = useState(false); // Estado para el modal
  const [syncing, setSyncing] = useState(false);
  const [storage, setStorage] = useState(null);
  const [uploads, setUploads] = useState([]);
  const [spaceAlert, setSpaceAlert] = useState(null);

  const loadPlaylist = useCallback(() => {
    const apiUrl = `${SERVER_URL}/api/playlist/default`;
    return fetch(apiUrl, { credentials: 'include' })
      .then(response => {
        if (!response.ok) throw new Error('La respuesta de la red no fue correcta');
        return response.json();
      })
      .then(data => {
        setPlaylist(data.playlist.items);
      });
  }, [SERVER_URL]);

  const loadStorage = useCallback(async () => {
    try {
      const response = await fetch(`${SERVER_URL}/api/storage`, { credentials: 'include' });
      if (!response.ok) throw new Error('No se pudo obtener el almacenamiento.');
      const data = await response.json();
      setStorage(data);
    } catch (err) {
      // ignore storage error, keep UI usable
    }
  }, [SERVER_URL]);

  useEffect(() => {
    setLoading(true);
    setError(null);
    Promise.all([loadPlaylist(), loadStorage()])
      .catch(error => {
        setError(error.message);
      })
      .finally(() => {
        setLoading(false);
      });
  }, [loadPlaylist, loadStorage]);

  const updateUpload = useCallback((id, patch) => {
    setUploads((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  const removeUpload = useCallback((id) => {
    setUploads((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleStartUpload = useCallback((selectedFiles) => {
    const files = Array.from(selectedFiles || []).slice(0, 5);
    if (!files.length) return;

    const uploadId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const label = files.length === 1 ? files[0].name : `${files.length} archivos`;
    setUploads((prev) => [
      ...prev,
      { id: uploadId, label, progress: 0, status: 'uploading', message: '' },
    ]);

    const formData = new FormData();
    files.forEach((file) => formData.append('media', file));

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${SERVER_URL}/api/upload`);
    xhr.withCredentials = true;

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        const percent = Math.round((event.loaded / event.total) * 100);
        updateUpload(uploadId, { progress: percent });
      }
    };

    xhr.onload = () => {
      const success = xhr.status >= 200 && xhr.status < 300;
      if (success) {
        let payload = null;
        try {
          payload = JSON.parse(xhr.responseText);
        } catch (err) {
          // ignore parse error
        }
        const items = payload?.items || [];
        if (items.length) {
          setPlaylist((prev) => [...prev, ...items]);
        }
        updateUpload(uploadId, { progress: 100, status: 'done', message: 'Subida completada.' });
        loadStorage();
        setTimeout(() => removeUpload(uploadId), 5000);
        return;
      }

      let message = 'Falló la subida del archivo.';
      try {
        const data = JSON.parse(xhr.responseText);
        if (data?.message) message = data.message;
      } catch (err) {
        // ignore parse error
      }
      updateUpload(uploadId, { status: 'error', message });
      if (message.toLowerCase().includes('espacio insuficiente')) {
        setSpaceAlert('Espacio insuficiente. Elimina contenido ya no utilizado para liberar espacio.');
      }
    };

    xhr.onerror = () => {
      updateUpload(uploadId, { status: 'error', message: 'Error de red al subir archivos.' });
    };

    xhr.send(formData);
  }, [SERVER_URL, loadStorage, removeUpload, updateUpload]);

  const handleForceRefresh = async () => {
    setSyncing(true);
    try {
      const response = await fetch(`${SERVER_URL}/api/force-refresh`, {
        method: 'POST',
        credentials: 'include',
      });
      if (!response.ok) {
        throw new Error('No se pudo sincronizar las pantallas.');
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setSyncing(false);
    }
  };

  const handleDelete = async (itemId) => {
    if (!window.confirm('¿Estás seguro de que quieres eliminar este elemento?')) {
      return;
    }

    try {
      const response = await fetch(`${SERVER_URL}/api/playlist/items/${itemId}`, {
        method: 'DELETE',
        credentials: 'include',
      });

      if (!response.ok) {
        throw new Error('Error al eliminar el elemento.');
      }

      // Actualiza la UI inmediatamente para dar feedback al usuario
      setPlaylist(currentPlaylist => currentPlaylist.filter(item => item.id !== itemId));
      loadStorage();
    } catch (err) {
      setError(err.message);
    }
  };

  const getDisplayName = (url) => {
    if (!url) return 'sin-nombre';
    try {
      if (url.startsWith('http')) {
        const parsed = new URL(url);
        const parts = parsed.pathname.split('/').filter(Boolean);
        const last = parts[parts.length - 1];
        if (!last || !last.includes('.')) {
          return parsed.hostname;
        }
        return last;
      }
    } catch (err) {
      // fallback to raw parsing
    }
    const parts = url.split('/').filter(Boolean);
    return parts[parts.length - 1] || url;
  };

  const formatBytes = (bytes) => {
    if (!Number.isFinite(bytes) || bytes <= 0) return '—';
    const units = ['B', 'KB', 'MB', 'GB'];
    let value = bytes;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
      value /= 1024;
      unitIndex += 1;
    }
    const precision = value >= 100 ? 0 : value >= 10 ? 1 : 2;
    return `${value.toFixed(precision)} ${units[unitIndex]}`;
  };

  const formatDate = (timestamp) => {
    const numeric = Number(timestamp);
    if (!Number.isFinite(numeric)) return '—';
    try {
      return new Date(numeric).toLocaleString();
    } catch (err) {
      return '—';
    }
  };

  const storageDisplay = useMemo(() => {
    if (!storage) return null;
    const used = formatBytes(storage.usedBytes);
    const remaining = formatBytes(storage.remainingBytes);
    const max = formatBytes(storage.maxBytes);
    const percent = storage.maxBytes ? Math.min(100, Math.round((storage.usedBytes / storage.maxBytes) * 100)) : 0;
    return { used, remaining, max, percent };
  }, [storage]);

  return (
    <div className="content-list-container">
      {isModalOpen && (
        <UploadModal 
          onStartUpload={handleStartUpload}
          onClose={() => setIsModalOpen(false)} 
        />
      )}

      <div className="list-header">
        <div className="list-title">
          <h2>Contenido Multimedia</h2>
          {storageDisplay && (
            <div className="storage-info">
              <div className="storage-text">
                <span>Uso: {storageDisplay.used} / {storageDisplay.max}</span>
                <span>Restante: {storageDisplay.remaining}</span>
              </div>
              <div className="storage-bar">
                <div style={{ width: `${storageDisplay.percent}%` }} />
              </div>
            </div>
          )}
        </div>
        <div className="list-actions">
          <button
            type="button"
            className="sync-button"
            onClick={handleForceRefresh}
            disabled={syncing}
          >
            {syncing ? 'Sincronizando...' : 'Sincronizar Pantallas'}
          </button>
          <button
            type="button"
            className="primary-button"
            onClick={() => setIsModalOpen(true)}
          >
            Subir Nuevo Contenido
          </button>
        </div>
      </div>

      {loading && <p>Cargando contenido...</p>}
      {error && <p className="error-message">Error: {error}</p>}
      
      {uploads.length > 0 && (
        <div className="upload-status-panel">
          <h3>Subidas en progreso</h3>
          {uploads.map((upload) => (
            <div key={upload.id} className={`upload-row ${upload.status}`}>
              <div className="upload-row-header">
                <span>{upload.label}</span>
                <span>{upload.progress}%</span>
              </div>
              <div className="upload-bar">
                <div style={{ width: `${upload.progress}%` }} />
              </div>
              {upload.message && <div className="upload-message">{upload.message}</div>}
            </div>
          ))}
        </div>
      )}

      {!loading && !error && (
        <ul className="media-list">
          {playlist.map((item) => (
            <li key={item.id} className="media-item">
              <div className="media-preview">
                {item.type === 'image' ? (
                  <img src={`${SERVER_URL}${item.url}`} alt={item.url} />
                ) : (
                  <video src={`${SERVER_URL}${item.url}`} muted />
                )}
              </div>
              <div className="media-info">
                <div className="media-meta">
                  <span className={`media-type media-type-${item.type}`}>{item.type}</span>
                  <span className="media-duration">
                    {item.type === 'video'
                      ? 'auto'
                      : `${(Number.isFinite(item.duration) ? item.duration : 0) / 1000}s`}
                  </span>
                </div>
                <span className="media-name" title={item.url}>{getDisplayName(item.url)}</span>
                <div className="media-submeta">
                  <span>{formatBytes(item.size)}</span>
                  <span>{formatDate(item.createdAt)}</span>
                </div>
              </div>
              <div className="media-actions">
                <button onClick={() => handleDelete(item.id)} className="delete-button">
                  Eliminar
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {spaceAlert && (
        <div className="storage-modal-overlay">
          <div className="storage-modal">
            <h3>Espacio insuficiente</h3>
            <p>{spaceAlert}</p>
            <button type="button" onClick={() => setSpaceAlert(null)}>
              Aceptar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default ContentList;
