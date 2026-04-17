import React from 'react';
import { useUploads } from '../uploads/UploadContext';

/**
 * Panel global para mostrar subidas activas y alertas de espacio.
 * @returns {JSX.Element | null}
 */
function UploadStatusPanel() {
  const { uploads, spaceAlert, clearSpaceAlert } = useUploads();

  if (!uploads.length && !spaceAlert) return null;

  return (
    <>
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

      {spaceAlert && (
        <div className="storage-modal-overlay">
          <div className="storage-modal">
            <h3>Espacio insuficiente</h3>
            <p>{spaceAlert}</p>
            <button type="button" onClick={clearSpaceAlert}>
              Aceptar
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export default UploadStatusPanel;
