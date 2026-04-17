export const SERVER_URL = import.meta.env.DEV
  ? (import.meta.env.VITE_SERVER_URL || 'http://localhost:4000')
  : '/publicidadtv';
