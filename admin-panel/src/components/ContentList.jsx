import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import UploadModal from './UploadModal'; // Importar el nuevo componente
import UploadStatusPanel from './UploadStatusPanel';
import { SERVER_URL } from '../config'; // Usaremos una constante para la URL del servidor
import { formatBytes, formatDate } from '../utils/formatters';
import { useUploads } from '../uploads/UploadContext';
import './ContentList.css';

/**
 * Renderiza el panel de contenido multimedia y gestiona la subida.
 * @returns {JSX.Element}
 */
function ContentList() {
  const [playlist, setPlaylist] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [isModalOpen, setIsModalOpen] = useState(false); // Estado para el modal
  const [syncing, setSyncing] = useState(false);
  const [storage, setStorage] = useState(null);
  const { startUpload } = useUploads();
  const isMountedRef = useRef(true);

  /**
   * Carga la playlist actual desde el backend.
   * @returns {Promise<void>}
   */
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

  /**
   * Obtiene el resumen de almacenamiento disponible.
   * @returns {Promise<void>}
   */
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

  useEffect(() => {
    const hasProcessing = playlist.some((item) => item.status === 'processing');
    if (!hasProcessing) return undefined;
    const interval = setInterval(() => {
      loadPlaylist();
      loadStorage();
    }, 10000);
    return () => clearInterval(interval);
  }, [playlist, loadPlaylist, loadStorage]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  /**
   * Inicia la subida en lote de archivos seleccionados.
   * @param {File[]|FileList} selectedFiles
   */
  const handleStartUpload = useCallback((selectedFiles) => {
    startUpload(selectedFiles, {
      onSuccess: (items) => {
        if (!isMountedRef.current) return;
        if (items.length) {
          setPlaylist((prev) => [...prev, ...items]);
        }
        loadStorage();
      },
    });
  }, [loadStorage, startUpload]);

  /**
   * Solicita al backend sincronizar pantallas.
   * @returns {Promise<void>}
   */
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

  /**
   * Elimina un ítem de la playlist.
   * @param {string} itemId
   * @returns {Promise<void>}
   */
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

  /**
   * Obtiene un nombre legible desde la URL del archivo.
   * @param {string} url
   * @returns {string}
   */
  const getDisplayName = (url, fallbackName) => {
    if (fallbackName) return fallbackName;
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

  // Safe refactor: usar formateadores compartidos evita duplicación.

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

      <UploadStatusPanel />

      {loading && <p>Cargando contenido...</p>}
      {error && <p className="error-message">Error: {error}</p>}
      
      {!loading && !error && (
        <ul className="media-list">
          {playlist.map((item) => (
            <li key={item.id} className="media-item">
              <div className="media-preview">
                {item.type === 'image' ? (
                  <img src={`${SERVER_URL}${item.url}`} alt={item.url} />
                ) : item.status === 'processing' ? (
                  <div className="media-placeholder">Procesando...</div>
                ) : item.thumbnailUrl ? (
                  <img src={`${SERVER_URL}${item.thumbnailUrl}`} alt={item.originalName || item.url} />
                ) : (
                  <video src={`${SERVER_URL}${item.url}`} muted />
                )}
              </div>
              <div className="media-info">
                <div className="media-meta">
                  <span className={`media-type media-type-${item.type}`}>{item.type}</span>
                  {item.status && item.status !== 'ready' && (
                    <span className={`media-status media-status-${item.status}`}>{item.status}</span>
                  )}
                  <span className="media-duration">
                    {item.type === 'video'
                      ? 'auto'
                      : `${(Number.isFinite(item.duration) ? item.duration : 0) / 1000}s`}
                  </span>
                </div>
                <span className="media-name" title={item.originalName || item.url}>
                  {getDisplayName(item.url, item.originalName)}
                </span>
                <div className="media-submeta">
                  <span>{formatBytes(item.size)}</span>
                  <span>{formatDate(item.createdAt)}</span>
                </div>
                {item.status === 'processing' && (
                  <div className="media-progress">
                    <div className="media-progress-bar">
                      <div style={{ width: `${Math.min(item.progress || 0, 99)}%` }} />
                    </div>
                    <span>{item.progress || 0}%</span>
                  </div>
                )}
                {item.status === 'error' && item.errorMessage && (
                  <div className="media-error">{item.errorMessage}</div>
                )}
                {item.status === 'error' && item.errorDetails && (
                  <details className="media-error-details">
                    <summary>Detalles técnicos</summary>
                    <pre>{String(item.errorDetails)}</pre>
                  </details>
                )}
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
    </div>
  );
}

export default ContentList;
