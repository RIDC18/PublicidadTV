import React, { useState } from 'react';
import './UploadModal.css';

/**
 * Modal para seleccionar archivos a subir.
 * @param {{ onStartUpload: (files: File[]) => void, onClose: () => void }} props
 * @returns {JSX.Element}
 */
function UploadModal({ onStartUpload, onClose }) {
  const [files, setFiles] = useState([]);
  const [error, setError] = useState(null);

  /**
   * Maneja la selección de archivos.
   * @param {React.ChangeEvent<HTMLInputElement>} event
   */
  const handleFileChange = (event) => {
    const selected = Array.from(event.target.files || []);
    if (selected.length > 5) {
      setError('Puedes subir máximo 5 archivos por vez.');
      setFiles(selected.slice(0, 5));
      return;
    }
    setError(null);
    setFiles(selected);
  };

  /**
   * Envía la selección al padre para iniciar la subida.
   * @param {React.FormEvent<HTMLFormElement>} event
   */
  const handleSubmit = (event) => {
    event.preventDefault();
    if (!files.length) {
      setError('Por favor, selecciona al menos un archivo.');
      return;
    }
    setError(null);
    onStartUpload(files);
    onClose();
  };

  return (
    <div className="modal-overlay">
      <div className="modal-content">
        <h2>Subir Nuevo Contenido</h2>
        <form onSubmit={handleSubmit}>
          <input type="file" onChange={handleFileChange} accept="image/*,video/*" multiple />
          <p className="upload-hint">Máximo 5 archivos por subida.</p>
          <div className="modal-actions">
            <button type="button" onClick={onClose}>Cancelar</button>
            <button type="submit">Subir</button>
          </div>
        </form>
        {error && <p className="error-message">{error}</p>}
      </div>
    </div>
  );
}

export default UploadModal;
