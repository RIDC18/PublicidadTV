import React from 'react';

/**
 * Captura errores de renderizado y muestra una salida segura.
 */
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
    this.handleReload = this.handleReload.bind(this);
  }

  /**
   * Actualiza el estado cuando ocurre un error de render.
   * @param {Error} error
   * @returns {{ hasError: boolean, error: Error }}
   */
  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  /**
   * Registra errores para diagnóstico.
   * @param {Error} error
   * @param {React.ErrorInfo} info
   */
  componentDidCatch(error, info) {
    console.error('ErrorBoundary capturó un error:', error, info);
  }

  /**
   * Recarga la aplicación para recuperar el estado.
   */
  handleReload() {
    window.location.reload();
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="error-boundary">
          <div className="error-boundary-card">
            <h2>Ocurrió un error inesperado</h2>
            <p>La interfaz encontró un problema. Puedes recargar para continuar.</p>
            <button type="button" onClick={this.handleReload}>
              Recargar
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
