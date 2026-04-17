/**
 * Convierte bytes a una representación legible.
 * @param {number} bytes
 * @returns {string}
 */
export const formatBytes = (bytes) => {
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

/**
 * Convierte un timestamp a texto legible.
 * @param {number} timestamp
 * @returns {string}
 */
export const formatDate = (timestamp) => {
  const numeric = Number(timestamp);
  if (!Number.isFinite(numeric)) return '—';
  try {
    return new Date(numeric).toLocaleString();
  } catch (err) {
    return '—';
  }
};
