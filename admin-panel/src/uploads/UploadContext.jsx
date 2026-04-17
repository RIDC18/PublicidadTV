import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { SERVER_URL } from '../config';

const UploadContext = createContext(null);

/**
 * @typedef {Object} UploadItem
 * @property {string} id
 * @property {string} label
 * @property {number} progress
 * @property {'uploading' | 'done' | 'error'} status
 * @property {string} message
 */

/**
 * @typedef {Object} UploadCallbacks
 * @property {(items: Array<object>) => void} [onSuccess]
 * @property {(message: string) => void} [onError]
 */

/**
 * Proveedor global para gestionar subidas en segundo plano.
 * @param {{ children: React.ReactNode }} props
 * @returns {JSX.Element}
 */
export function UploadProvider({ children }) {
  const [uploads, setUploads] = useState([]);
  const [spaceAlert, setSpaceAlert] = useState(null);

  /**
   * Actualiza un ítem de subida existente.
   * @param {string} id
   * @param {Partial<UploadItem>} patch
   */
  const updateUpload = useCallback((id, patch) => {
    setUploads((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  /**
   * Elimina un ítem de subida del estado global.
   * @param {string} id
   */
  const removeUpload = useCallback((id) => {
    setUploads((prev) => prev.filter((item) => item.id !== id));
  }, []);

  /**
   * Inicia la subida de archivos y reporta progreso.
   * @param {File[]|FileList} selectedFiles
   * @param {UploadCallbacks} [callbacks]
   * @returns {string | null}
   */
  const startUpload = useCallback((selectedFiles, callbacks = {}) => {
    const files = Array.from(selectedFiles || []).slice(0, 5);
    if (!files.length) return null;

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
        updateUpload(uploadId, { progress: 100, status: 'done', message: 'Subida completada.' });
        callbacks.onSuccess?.(items);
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
      callbacks.onError?.(message);
      if (message.toLowerCase().includes('espacio insuficiente')) {
        setSpaceAlert('Espacio insuficiente. Elimina contenido ya no utilizado para liberar espacio.');
      }
    };

    xhr.onerror = () => {
      const message = 'Error de red al subir archivos.';
      updateUpload(uploadId, { status: 'error', message });
      callbacks.onError?.(message);
    };

    xhr.send(formData);
    return uploadId;
  }, [SERVER_URL, removeUpload, updateUpload]);

  /**
   * Cierra el aviso de espacio insuficiente.
   */
  const clearSpaceAlert = useCallback(() => {
    setSpaceAlert(null);
  }, []);

  const value = useMemo(() => ({
    uploads,
    spaceAlert,
    startUpload,
    clearSpaceAlert,
  }), [uploads, spaceAlert, startUpload, clearSpaceAlert]);

  return (
    <UploadContext.Provider value={value}>
      {children}
    </UploadContext.Provider>
  );
}

/**
 * Hook para acceder al estado global de subidas.
 * @returns {{ uploads: UploadItem[], spaceAlert: string | null, startUpload: (files: File[]|FileList, callbacks?: UploadCallbacks) => (string | null), clearSpaceAlert: () => void }}
 */
export function useUploads() {
  const context = useContext(UploadContext);
  if (!context) {
    throw new Error('useUploads debe usarse dentro de UploadProvider.');
  }
  return context;
}
