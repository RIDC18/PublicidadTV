// player.js

const container = document.getElementById('player-container');
const BASE_PATH = window.location.pathname.startsWith('/publicidadtv') ? '/publicidadtv' : '';
const DEFAULT_IMAGE_DURATION = 15000; // ms
const POLL_INTERVAL_MS = 60000;
const WAKELOCK_RETRY_INTERVAL_MS = 15000;
const WAKELOCK_FALLBACK_VIDEO_SRC = `${BASE_PATH}/keepalive.mp4`;
const WAKELOCK_GESTURE_EVENTS = ['pointerdown', 'touchstart', 'click', 'keydown'];
const FULLSCREEN_PROMPT_TIMEOUT_MS = 4000;
const USER_AGENT = navigator.userAgent || '';
const IS_LG_WEBOS = /web0s|webos|netcast|lgtv|lg browser|smart-tv|smarttv/i.test(USER_AGENT);

// --- Configuración de sincronización y drift ---
const RESYNC_INTERVAL_MS = 5 * 60 * 1000; // Resincronizar offset cada 5 minutos
const RESYNC_SAMPLES = 5; // Muestras para recalcular offset
const OFFSET_INTERPOLATION_DURATION_MS = 3000; // Tiempo para transición suave del offset

// Umbrales de drift para corrección
const DRIFT_SOFT_MIN_MS = 150; // Drift mínimo para iniciar corrección suave
const DRIFT_SOFT_MAX_MS = 1000; // Drift máximo para corrección con playbackRate
const DRIFT_HARD_THRESHOLD_MS = 1500; // Por encima de esto: hard seek
const SEEK_COOLDOWN_MS = 2000; // Cooldown después de un seek duro

// Velocidades de corrección de playbackRate
const PLAYBACK_RATE_FAST = 1.05; // Para recuperar cuando vamos atrasados
const PLAYBACK_RATE_SLOW = 0.95; // Para frenar cuando vamos adelantados
const PLAYBACK_RATE_NORMAL = 1.0;

let mediaElements = []; // Almacenara los elementos <img> y <video>
let playlistItems = []; // La lista de reproduccion del servidor
let playlistTotalDuration = 0; // Duracion total de la playlist en milisegundos
let playlistUpdatedAt = null;
let reloadTimer = null;
let errorBanner = null;
let pollTimer = null;
let wakeLock = null;
let fallbackWakeLockVideo = null;
let wakeLockRetryTimer = null;
let wakeLockGestureListenersAttached = false;
let showingPrimaryVideo = false;

// --- Estado de sincronización ---
let currentClockOffset = 0; // Offset actual aplicado
let targetClockOffset = 0; // Offset objetivo (para interpolación)
let offsetInterpolationStart = 0; // Timestamp de inicio de interpolación
let isInterpolatingOffset = false;
let resyncTimer = null;
let lastSeekTime = 0; // Para cooldown de seeks

/**
 * Muestra un aviso de error persistente en el reproductor.
 * @param {string} message
 */
function showPlayerError(message) {
  if (!errorBanner) {
    errorBanner = document.createElement('div');
    errorBanner.id = 'player-error-banner';
    errorBanner.style.position = 'fixed';
    errorBanner.style.bottom = '20px';
    errorBanner.style.left = '50%';
    errorBanner.style.transform = 'translateX(-50%)';
    errorBanner.style.background = 'rgba(0, 0, 0, 0.8)';
    errorBanner.style.color = '#fff';
    errorBanner.style.padding = '12px 18px';
    errorBanner.style.borderRadius = '999px';
    errorBanner.style.fontSize = '14px';
    errorBanner.style.zIndex = '10000';
    errorBanner.style.boxShadow = '0 6px 18px rgba(0,0,0,0.35)';
    document.body.appendChild(errorBanner);
  }
  errorBanner.textContent = message;
}

/**
 * Programa un recargo controlado para intentar recuperarse.
 * @param {number} delay
 */
function scheduleReload(delay = 5000) {
  if (reloadTimer) return;
  reloadTimer = setTimeout(() => location.reload(), delay);
}

/**
 * Obtiene la mediana de un arreglo numerico.
 * @param {number[]} values
 * @returns {number}
 */
function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[middle - 1] + sorted[middle]) / 2;
  }
  return sorted[middle];
}

/**
 * Filtra outliers usando IQR (Interquartile Range).
 * @param {number[]} values
 * @returns {number[]}
 */
function filterOutliers(values) {
  if (values.length < 4) return values;
  const sorted = [...values].sort((a, b) => a - b);
  const q1Index = Math.floor(sorted.length * 0.25);
  const q3Index = Math.floor(sorted.length * 0.75);
  const q1 = sorted[q1Index];
  const q3 = sorted[q3Index];
  const iqr = q3 - q1;
  const lowerBound = q1 - 1.5 * iqr;
  const upperBound = q3 + 1.5 * iqr;
  return values.filter(v => v >= lowerBound && v <= upperBound);
}

/**
 * Calcula el offset efectivo considerando interpolación suave.
 * @returns {number}
 */
function getEffectiveClockOffset() {
  if (!isInterpolatingOffset) {
    return currentClockOffset;
  }

  const elapsed = Date.now() - offsetInterpolationStart;
  if (elapsed >= OFFSET_INTERPOLATION_DURATION_MS) {
    // Interpolación completada
    currentClockOffset = targetClockOffset;
    isInterpolatingOffset = false;
    return currentClockOffset;
  }

  // Interpolación lineal suave
  const progress = elapsed / OFFSET_INTERPOLATION_DURATION_MS;
  // Usar easeInOutQuad para suavizar
  const eased = progress < 0.5
    ? 2 * progress * progress
    : 1 - Math.pow(-2 * progress + 2, 2) / 2;

  return currentClockOffset + (targetClockOffset - currentClockOffset) * eased;
}

/**
 * Inicia la transición suave hacia un nuevo offset.
 * @param {number} newOffset
 */
function smoothTransitionToOffset(newOffset) {
  const diff = Math.abs(newOffset - currentClockOffset);

  // Si la diferencia es muy pequeña, aplicar directamente
  if (diff < 50) {
    currentClockOffset = newOffset;
    targetClockOffset = newOffset;
    isInterpolatingOffset = false;
    return;
  }

  // Iniciar interpolación suave
  targetClockOffset = newOffset;
  offsetInterpolationStart = Date.now();
  isInterpolatingOffset = true;
  console.log(`[Sync] Iniciando transición de offset: ${currentClockOffset.toFixed(0)}ms → ${newOffset.toFixed(0)}ms (diff: ${diff.toFixed(0)}ms)`);
}

/**
 * Realiza una resincronización del clockOffset en segundo plano.
 * No interrumpe la reproducción actual.
 */
async function resyncClockOffset() {
  try {
    const samples = [];
    for (let i = 0; i < RESYNC_SAMPLES; i++) {
      const sample = await fetchPlaylistSample();
      samples.push(sample);
      // Pequeña pausa entre muestras para diversificar
      if (i < RESYNC_SAMPLES - 1) {
        await new Promise(r => setTimeout(r, 200));
      }
    }

    // Filtrar outliers de RTT para mejor precisión
    const rtts = samples.map(s => s.rtt);
    const validRtts = filterOutliers(rtts);
    const validSamples = samples.filter(s => validRtts.includes(s.rtt));

    if (validSamples.length < 2) {
      console.warn('[Resync] Pocas muestras válidas, usando todas');
      validSamples.push(...samples);
    }

    // Usar mediana de offsets de muestras válidas
    const offsets = validSamples.map(s => s.offset);
    const newOffset = median(offsets);

    // Aplicar transición suave
    smoothTransitionToOffset(newOffset);

    // Verificar si playlist cambió (por si acaso)
    const bestSample = validSamples.reduce((best, curr) =>
      curr.rtt < best.rtt ? curr : best, validSamples[0]
    );
    const newUpdatedAt = bestSample.data?.playlist?.updatedAt;
    if (newUpdatedAt && playlistUpdatedAt && newUpdatedAt !== playlistUpdatedAt) {
      console.log('[Resync] Playlist actualizada detectada, recargando...');
      location.reload();
    }
  } catch (err) {
    console.error('[Resync] Error al resincronizar:', err);
  }
}

/**
 * Inicia el timer de resincronización periódica.
 */
function startResyncTimer() {
  if (resyncTimer) return;
  resyncTimer = setInterval(() => {
    resyncClockOffset();
  }, RESYNC_INTERVAL_MS);
  console.log(`[Sync] Resincronización periódica activada cada ${RESYNC_INTERVAL_MS / 1000}s`);
}

/**
 * Detiene el timer de resincronización.
 */
function stopResyncTimer() {
  if (resyncTimer) {
    clearInterval(resyncTimer);
    resyncTimer = null;
  }
}

/**
 * Aplica corrección de drift suave usando playbackRate.
 * @param {HTMLVideoElement} video
 * @param {number} driftMs - Positivo = video adelantado, Negativo = video atrasado
 * @returns {boolean} true si se aplicó corrección
 */
function applySoftDriftCorrection(video, driftMs) {
  const absDrift = Math.abs(driftMs);

  // Drift muy pequeño: velocidad normal
  if (absDrift < DRIFT_SOFT_MIN_MS) {
    if (video.playbackRate !== PLAYBACK_RATE_NORMAL) {
      video.playbackRate = PLAYBACK_RATE_NORMAL;
    }
    return false;
  }

  // Drift aceptable para corrección suave
  if (absDrift <= DRIFT_SOFT_MAX_MS) {
    if (driftMs > 0) {
      // Video está adelantado: frenar
      if (video.playbackRate !== PLAYBACK_RATE_SLOW) {
        video.playbackRate = PLAYBACK_RATE_SLOW;
      }
    } else {
      // Video está atrasado: acelerar
      if (video.playbackRate !== PLAYBACK_RATE_FAST) {
        video.playbackRate = PLAYBACK_RATE_FAST;
      }
    }
    return true;
  }

  // Drift demasiado grande para corrección suave
  return false;
}

/**
 * Verifica y aplica corrección de drift según umbrales.
 * @param {HTMLVideoElement} video
 * @param {number} desiredTimeSeconds
 * @returns {boolean} true si se hizo hard seek
 */
function handleDriftCorrection(video, desiredTimeSeconds) {
  const currentTimeMs = video.currentTime * 1000;
  const desiredTimeMs = desiredTimeSeconds * 1000;
  const driftMs = currentTimeMs - desiredTimeMs; // Positivo = adelantado
  const absDriftMs = Math.abs(driftMs);

  // Verificar cooldown de seek
  const now = Date.now();
  const inCooldown = (now - lastSeekTime) < SEEK_COOLDOWN_MS;

  // Si drift es crítico y no estamos en cooldown: hard seek
  if (absDriftMs > DRIFT_HARD_THRESHOLD_MS && !inCooldown) {
    console.log(`[Drift] Hard seek: drift=${driftMs.toFixed(0)}ms → seeking to ${desiredTimeSeconds.toFixed(2)}s`);
    if (!trySetVideoCurrentTime(video, desiredTimeSeconds)) {
      return false;
    }
    video.playbackRate = PLAYBACK_RATE_NORMAL;
    lastSeekTime = now;
    return true;
  }

  // Si drift está en rango de corrección suave
  if (absDriftMs >= DRIFT_SOFT_MIN_MS && absDriftMs <= DRIFT_SOFT_MAX_MS) {
    applySoftDriftCorrection(video, driftMs);
    return false;
  }

  // Drift entre SOFT_MAX y HARD: si no estamos en cooldown, corregir
  if (absDriftMs > DRIFT_SOFT_MAX_MS && absDriftMs <= DRIFT_HARD_THRESHOLD_MS && !inCooldown) {
    console.log(`[Drift] Moderate seek: drift=${driftMs.toFixed(0)}ms`);
    if (!trySetVideoCurrentTime(video, desiredTimeSeconds)) {
      return false;
    }
    video.playbackRate = PLAYBACK_RATE_NORMAL;
    lastSeekTime = now;
    return true;
  }

  // Drift pequeño o en cooldown: asegurar velocidad normal
  if (absDriftMs < DRIFT_SOFT_MIN_MS && video.playbackRate !== PLAYBACK_RATE_NORMAL) {
    video.playbackRate = PLAYBACK_RATE_NORMAL;
  }

  return false;
}

/**
 * Limita el tiempo objetivo según duración conocida del video.
 * @param {HTMLVideoElement} video
 * @param {number} desiredTimeSeconds
 * @returns {number}
 */
function clampVideoTime(video, desiredTimeSeconds) {
  const safeDesired = Math.max(0, desiredTimeSeconds);
  if (!Number.isFinite(video.duration) || video.duration <= 0) {
    return safeDesired;
  }
  return Math.min(safeDesired, Math.max(0, video.duration - 0.05));
}

/**
 * Intenta mover el playhead del video de forma segura.
 * @param {HTMLVideoElement} video
 * @param {number} desiredTimeSeconds
 * @returns {boolean}
 */
function trySetVideoCurrentTime(video, desiredTimeSeconds) {
  try {
    video.currentTime = clampVideoTime(video, desiredTimeSeconds);
    return true;
  } catch (err) {
    console.warn('[Video] Seek omitido (metadata no lista o navegador no permite seek aún).', err?.message || err);
    return false;
  }
}

/**
 * Muestra e inicia video sin romper en TVs lentas (metadata tardía).
 * @param {HTMLVideoElement} video
 * @param {number} desiredTimeSeconds
 */
function startVisibleVideo(video, desiredTimeSeconds) {
  const start = () => {
    trySetVideoCurrentTime(video, desiredTimeSeconds);
    video.playbackRate = PLAYBACK_RATE_NORMAL;
    lastSeekTime = Date.now();
    video.play().catch((err) => {
      console.error('Error al reproducir video:', err);
    });
  };

  if (video.readyState >= 1) {
    start();
    return;
  }

  video._pendingStartTime = desiredTimeSeconds;
  if (!video._pendingStartListenerAttached) {
    video._pendingStartListenerAttached = true;
    video.addEventListener('loadedmetadata', () => {
      video._pendingStartListenerAttached = false;
      const pendingTime = Number.isFinite(video._pendingStartTime) ? video._pendingStartTime : 0;
      video._pendingStartTime = null;
      startVisibleVideo(video, pendingTime);
    }, { once: true });
  }
}

/**
 * Solicita playlist y calcula un offset tipo NTP.
 * @returns {Promise<{ data: any, offset: number, rtt: number }>}
 */
async function fetchPlaylistSample() {
  const t0 = Date.now();
  const response = await fetch(`${BASE_PATH}/api/playlist/default`, { cache: 'no-store' });
  const t1 = Date.now();
  if (!response.ok) throw new Error('No se pudo obtener la playlist');
  const data = await response.json();
  const offset = data.serverTimestamp - (t0 + t1) / 2;
  return { data, offset, rtt: t1 - t0 };
}

/**
 * Inicia el polling si el socket falla.
 */
function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    try {
      const response = await fetch(`${BASE_PATH}/api/playlist/default`, { cache: 'no-store' });
      if (!response.ok) return;
      const data = await response.json();
      const updatedAt = data?.playlist?.updatedAt || null;
      if (updatedAt && playlistUpdatedAt && updatedAt !== playlistUpdatedAt) {
        location.reload();
      }
    } catch (err) {
      // ignore polling errors
    }
  }, POLL_INTERVAL_MS);
}

/**
 * Detiene el polling si el socket vuelve.
 */
function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

/**
 * Pregunta al usuario si desea pantalla completa.
 * @returns {Promise<void>}
 */
async function maybeRequestFullscreen() {
  if (sessionStorage.getItem('fullscreenPrompted') === '1') {
    return;
  }
  if (!document.fullscreenEnabled || document.fullscreenElement || !document.documentElement.requestFullscreen) {
    return;
  }

  return new Promise((resolve) => {
    let settled = false;
    let autoContinueTimer = null;

    const prompt = document.createElement('div');
    prompt.id = 'fullscreen-prompt';
    prompt.innerHTML = `
      <div class="fullscreen-card">
        <p>Quieres poner el reproductor en pantalla completa?</p>
        <div class="fullscreen-actions">
          <button id="fullscreen-yes">Pantalla completa</button>
          <button id="fullscreen-no">Continuar</button>
        </div>
      </div>
    `;
    document.body.appendChild(prompt);

    const cleanup = () => {
      document.removeEventListener('keydown', handleKeydown);
      if (autoContinueTimer) {
        clearTimeout(autoContinueTimer);
        autoContinueTimer = null;
      }
      prompt.remove();
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const markPrompted = () => {
      sessionStorage.setItem('fullscreenPrompted', '1');
    };

    const handleYes = async () => {
      markPrompted();
      finish();
      try {
        await document.documentElement.requestFullscreen();
      } catch (err) {
        console.warn('No se pudo activar pantalla completa:', err);
      }
    };

    const handleNo = () => {
      markPrompted();
      finish();
    };

    const handleKeydown = (event) => {
      if (event.key === 'Enter') {
        handleYes();
      } else if (event.key === 'Escape' || event.key === 'Backspace') {
        handleNo();
      }
    };

    autoContinueTimer = setTimeout(() => {
      console.warn('[Fullscreen] Sin interacción, continuando sin bloquear reproducción.');
      markPrompted();
      finish();
    }, FULLSCREEN_PROMPT_TIMEOUT_MS);

    document.addEventListener('keydown', handleKeydown);
    prompt.querySelector('#fullscreen-yes').addEventListener('click', handleYes);
    prompt.querySelector('#fullscreen-no').addEventListener('click', handleNo);
  });
}

function detachWakeLockGestureListeners() {
  if (!wakeLockGestureListenersAttached) return;
  WAKELOCK_GESTURE_EVENTS.forEach((eventName) => {
    document.removeEventListener(eventName, handleWakeLockGesture);
  });
  wakeLockGestureListenersAttached = false;
}

function attachWakeLockGestureListeners() {
  if (wakeLockGestureListenersAttached) return;
  WAKELOCK_GESTURE_EVENTS.forEach((eventName) => {
    document.addEventListener(eventName, handleWakeLockGesture);
  });
  wakeLockGestureListenersAttached = true;
  console.warn('[Wake Lock] Se requiere interacción del usuario para activar anti-inactividad.');
}

async function handleWakeLockGesture() {
  const enabled = await requestWakeLock();
  if (enabled) {
    detachWakeLockGestureListeners();
  }
}

/**
 * Crea y reproduce un video mínimo en bucle para mantener actividad en TVs donde no funciona Wake Lock API.
 * @returns {Promise<boolean>}
 */
async function enableFallbackWakeLock() {
  if (!fallbackWakeLockVideo) {
    console.log('[Wake Lock] Activando fallback con video keepalive.');
    fallbackWakeLockVideo = document.createElement('video');
    fallbackWakeLockVideo.setAttribute('playsinline', '');
    fallbackWakeLockVideo.setAttribute('webkit-playsinline', '');
    fallbackWakeLockVideo.setAttribute('muted', '');
    fallbackWakeLockVideo.muted = true;
    fallbackWakeLockVideo.loop = true;
    fallbackWakeLockVideo.preload = 'auto';
    fallbackWakeLockVideo.src = WAKELOCK_FALLBACK_VIDEO_SRC;
    fallbackWakeLockVideo.style.position = 'fixed';
    fallbackWakeLockVideo.style.width = '1px';
    fallbackWakeLockVideo.style.height = '1px';
    fallbackWakeLockVideo.style.top = '0';
    fallbackWakeLockVideo.style.left = '0';
    fallbackWakeLockVideo.style.opacity = '0';
    fallbackWakeLockVideo.style.pointerEvents = 'none';
    fallbackWakeLockVideo.style.zIndex = '-1';
    fallbackWakeLockVideo.addEventListener('pause', () => {
      if (document.visibilityState === 'visible' && !showingPrimaryVideo) {
        fallbackWakeLockVideo.play().catch(() => {});
      }
    });
    fallbackWakeLockVideo.addEventListener('ended', () => {
      if (document.visibilityState === 'visible' && !showingPrimaryVideo) {
        fallbackWakeLockVideo.play().catch(() => {});
      }
    });
    fallbackWakeLockVideo.addEventListener('error', () => {
      console.error('[Wake Lock Fallback] Falló la carga de keepalive.mp4');
    });
    document.body.appendChild(fallbackWakeLockVideo);
  }

  return true;
}

async function setFallbackWakeLockPlayback(shouldPlay) {
  if (!fallbackWakeLockVideo) return;

  if (shouldPlay) {
    if (fallbackWakeLockVideo.paused) {
      try {
        await fallbackWakeLockVideo.play();
        if (!fallbackWakeLockVideo.paused) {
          console.log('[Wake Lock Fallback] Keepalive activo.');
        }
      } catch (err) {
        console.warn('[Wake Lock Fallback] Autoplay bloqueado o no soportado:', err?.message || err);
        attachWakeLockGestureListeners();
      }
    }
    return;
  }

  if (!fallbackWakeLockVideo.paused) {
    fallbackWakeLockVideo.pause();
  }
}

/**
 * Solicita un bloqueo de pantalla para evitar que la TV entre en inactividad.
 * @returns {Promise<boolean>}
 */
async function requestWakeLock() {
  if (wakeLock && !wakeLock.released) {
    return true;
  }

  if ('wakeLock' in navigator && window.isSecureContext) {
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      console.log('[Wake Lock] API nativa activada.');
      wakeLock.addEventListener('release', () => {
        console.warn('[Wake Lock] El sistema liberó el lock nativo.');
      });
      detachWakeLockGestureListeners();
      return true;
    } catch (err) {
      console.warn('[Wake Lock] No se pudo activar API nativa:', err?.message || err);
    }
  }

  const fallbackAvailable = await enableFallbackWakeLock();
  if (fallbackAvailable) {
    detachWakeLockGestureListeners();
    await setFallbackWakeLockPlayback(!showingPrimaryVideo && document.visibilityState === 'visible');
  }
  if (!fallbackAvailable) {
    attachWakeLockGestureListeners();
  }
  return fallbackAvailable;
}

function startWakeLockMonitor() {
  if (wakeLockRetryTimer) return;
  wakeLockRetryTimer = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    requestWakeLock().catch(() => {});
  }, WAKELOCK_RETRY_INTERVAL_MS);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    requestWakeLock().catch(() => {});
    return;
  }

  if (wakeLock && !wakeLock.released) {
    wakeLock.release().catch(() => {});
  }
  setFallbackWakeLockPlayback(false).catch(() => {});
});

/**
 * Inicializa playlist, precarga y ciclo de reproducción.
 * @returns {Promise<void>}
 */
async function initializePlayer() {
  try {
    // 1. Pedir al servidor la playlist y calcular offset con mediana (usando más muestras)
    const samples = [];
    for (let i = 0; i < RESYNC_SAMPLES; i++) {
      // eslint-disable-next-line no-await-in-loop
      samples.push(await fetchPlaylistSample());
      // Pequeña pausa entre muestras
      if (i < RESYNC_SAMPLES - 1) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise(r => setTimeout(r, 100));
      }
    }

    // Filtrar outliers para mejor precisión inicial
    const rtts = samples.map(s => s.rtt);
    const validRtts = filterOutliers(rtts);
    const validSamples = samples.filter(s => validRtts.includes(s.rtt));
    const samplesToUse = validSamples.length >= 2 ? validSamples : samples;

    const offsets = samplesToUse.map((sample) => sample.offset);
    const clockOffset = median(offsets);

    // Inicializar estado de offset
    currentClockOffset = clockOffset;
    targetClockOffset = clockOffset;
    isInterpolatingOffset = false;

    const bestSample = samplesToUse.reduce((best, current) => (
      current.rtt < best.rtt ? current : best
    ), samplesToUse[0]);

    console.log(`[Sync] Offset inicial: ${clockOffset.toFixed(0)}ms (${samplesToUse.length} muestras válidas, mejor RTT: ${bestSample.rtt}ms)`);

    const { playlist } = bestSample.data;
    playlistUpdatedAt = playlist?.updatedAt || null;
    playlistItems = Array.isArray(playlist?.items) ? playlist.items : [];
    playlistItems = playlistItems.filter((item) => !item.status || item.status === 'ready');

    if (playlistItems.length === 0) {
      if (Array.isArray(playlist?.items) && playlist.items.length > 0) {
        container.innerHTML = '<p style="color: #fff;">Contenido en proceso. Esperando...</p>';
      } else {
        container.innerHTML = '<p style="color: #fff;">No hay contenido disponible.</p>';
      }
      return;
    }

    // 2. Pre-cargar el contenido (y calcular duraciones reales de video)
    await preloadMedia(playlistItems);

    if (!Number.isFinite(playlistTotalDuration) || playlistTotalDuration <= 0) {
      throw new Error('Duracion total invalida de la playlist');
    }

    // 3. Iniciar resincronización periódica
    startResyncTimer();

    // 4. Iniciar el ciclo de reproduccion
    // Usamos el offset para simular la hora del servidor localmente
    requestAnimationFrame(() => playbackLoop());
  } catch (error) {
    console.error('Error al inicializar el reproductor:', error);
    container.innerHTML = `<p style="color: red;">Error: ${error.message}</p>`;
    showPlayerError('Error al cargar contenido. Reintentando...');
    // Reintentar para recuperar sincronizacion si hubo fallo de carga
    scheduleReload(5000);
  }
}

/**
 * Precarga imágenes y videos, y calcula duración total.
 * @param {Array} items
 * @returns {Promise<void[]>}
 */
function preloadMedia(items) {
  playlistTotalDuration = 0;
  mediaElements = [];
  container.innerHTML = '';

  const promises = items.map((item, index) => {
    return new Promise((resolve, reject) => {
      let elem;

      if (item.type === 'image') {
        elem = document.createElement('img');
        elem.onload = () => {
          const duration = Number.isFinite(item.duration) && item.duration > 0
            ? item.duration
            : DEFAULT_IMAGE_DURATION;
          item.duration = duration;
          playlistTotalDuration += duration;
          resolve();
        };
        elem.onerror = () => reject(new Error(`Error cargando imagen: ${item.url}`));
      } else if (item.type === 'video') {
        elem = document.createElement('video');
        elem.preload = 'auto';
        elem.muted = true; // Autoplay suele requerir que el video este silenciado
        elem.loop = false;
        elem.playsInline = true;

        const hasDuration = Number.isFinite(item.duration) && item.duration > 0;
        if (hasDuration) {
          playlistTotalDuration += item.duration;
          setTimeout(resolve, 50);
        } else {
          elem.addEventListener('loadedmetadata', () => {
            const durationMs = Math.round(elem.duration * 1000);
            if (!Number.isFinite(durationMs) || durationMs <= 0) {
              reject(new Error(`Duracion invalida para video: ${item.hlsUrl || item.url}`));
              return;
            }
            item.duration = durationMs;
            playlistTotalDuration += durationMs;
            resolve();
          }, { once: true });
        }

        elem.onerror = () => reject(new Error(`Error cargando video: ${item.hlsUrl || item.url}`));
      } else {
        reject(new Error(`Tipo de media no soportado: ${item.type}`));
        return;
      }

      elem.id = `media-${index}`;
      if (item.type === 'video') {
        const hlsUrl = item.hlsUrl ? `${BASE_PATH}${item.hlsUrl}` : null;
        const hasFallback = item.url && (!item.hlsUrl || item.url !== item.hlsUrl);
        const fallbackUrl = hasFallback ? `${BASE_PATH}${item.url}` : null;
        const canUseNativeHls = Boolean(elem.canPlayType('application/vnd.apple.mpegurl'));
        const canUseHlsJs = Boolean(window.Hls && window.Hls.isSupported && window.Hls.isSupported());
        const preferNativeHls = IS_LG_WEBOS && canUseNativeHls;

        if (hlsUrl && preferNativeHls) {
          console.log('[Video] webOS detectado: forzando HLS nativo.');
          elem.src = hlsUrl;
        } else if (hlsUrl && canUseHlsJs) {
          const hls = new window.Hls({ maxBufferLength: 30, maxMaxBufferLength: 60 });
          if (window.Hls.Events && window.Hls.Events.ERROR) {
            hls.on(window.Hls.Events.ERROR, (_, data) => {
              if (!data?.fatal) return;
              console.warn('[Video] HLS.js fatal error, intentando fallback.', data.type, data.details);
              hls.destroy();
              elem._hls = null;
              if (canUseNativeHls) {
                elem.src = hlsUrl;
                elem.load();
              } else if (fallbackUrl) {
                elem.src = fallbackUrl;
                elem.load();
              }
            });
          }
          hls.loadSource(hlsUrl);
          hls.attachMedia(elem);
          elem._hls = hls;
        } else if (hlsUrl && canUseNativeHls) {
          elem.src = hlsUrl;
        } else if (fallbackUrl) {
          elem.src = fallbackUrl;
        } else {
          reject(new Error('No hay fuente válida para el video.'));
          return;
        }
      } else {
        elem.src = `${BASE_PATH}${item.url}`;
      }
      elem.style.display = 'none'; // Oculto hasta que le toque mostrarse
      container.appendChild(elem);
      mediaElements.push(elem);
    });
  });

  // Se resuelve cuando todo el contenido esta listo (o ha fallado)
  return Promise.all(promises);
}

/**
 * Bucle principal de reproducción sincronizada.
 * Usa offset interpolado para transiciones suaves.
 */
function playbackLoop() {
  // 1. Obtener la hora "correcta" (la del servidor, simulada localmente)
  // Usar offset interpolado para transiciones suaves
  const effectiveOffset = getEffectiveClockOffset();
  const now = Date.now() + effectiveOffset;

  // 2. Calcular en que punto del tiempo de la playlist nos encontramos
  // El operador de modulo (%) hace que la reproduccion sea un bucle infinito
  const timeInPlaylist = now % playlistTotalDuration;

  // 3. Determinar que item deberia mostrarse en este momento
  let cumulativeDuration = 0;
  let currentItemIndex = -1;

  for (let i = 0; i < playlistItems.length; i++) {
    cumulativeDuration += playlistItems[i].duration;
    if (timeInPlaylist < cumulativeDuration) {
      currentItemIndex = i;
      break;
    }
  }

  // 4. Mostrar el item correcto y ocultar los demas
  if (currentItemIndex !== -1) {
    showingPrimaryVideo = playlistItems[currentItemIndex]?.type === 'video';
    setFallbackWakeLockPlayback(!showingPrimaryVideo && document.visibilityState === 'visible').catch(() => {});

    mediaElements.forEach((elem, index) => {
      if (index === currentItemIndex) {
        const item = playlistItems[index];
        const itemStart = cumulativeDuration - item.duration;
        const timeIntoItem = Math.max(0, timeInPlaylist - itemStart);

        if (elem.style.display === 'none') {
          elem.style.display = 'block';
          // Si es un video, nos aseguramos de que empiece en el punto exacto
          if (elem.tagName === 'VIDEO') {
            const initialTime = Math.max(0, timeIntoItem / 1000);
            startVisibleVideo(elem, initialTime);
          }
        }
        // Aplicar corrección de drift para videos visibles
        if (elem.tagName === 'VIDEO' && elem.readyState >= 1) {
          const desiredTime = timeIntoItem / 1000;
          handleDriftCorrection(elem, desiredTime);
        }
      } else if (elem.style.display !== 'none') {
        elem.style.display = 'none';
        // Si es un video, lo pausamos y reseteamos playbackRate al ocultarlo
        if (elem.tagName === 'VIDEO') {
          elem.pause();
          elem.playbackRate = PLAYBACK_RATE_NORMAL;
        }
      }
    });
  }

  // 5. Repetir el ciclo en el siguiente frame de animacion
  requestAnimationFrame(() => playbackLoop());
}

/**
 * Arranca el reproductor.
 * @returns {Promise<void>}
 */
async function startPlayer() {
  await maybeRequestFullscreen();
  startWakeLockMonitor();
  await requestWakeLock();
  await initializePlayer();
}

// Iniciar todo el proceso
startPlayer();

// --- Conexion con Socket.IO ---
const socket = io({ path: `${BASE_PATH}/socket.io` });

socket.on('connect', () => {
  console.log('Conectado al servidor de Socket.IO con id:', socket.id);
  stopPolling();
});

socket.on('playlist-updated', () => {
  console.log('Evento [playlist-updated] recibido. Recargando el reproductor...');
  // La forma mas simple y robusta de actualizar es recargar la pagina.
  // Esto asegura que se obtiene la nueva playlist y el estado se reinicia limpiamente.
  location.reload();
});

socket.on('connect_error', () => {
  console.warn('Socket.IO no disponible, activando polling.');
  startPolling();
  // Nota: mantenemos resync activo aunque socket falle
});

socket.on('disconnect', () => {
  console.log('Desconectado del servidor de Socket.IO.');
  startPolling();
  // Nota: mantenemos resync activo para mantener sincronización
});

// --- Manejo global de errores del reproductor ---
window.addEventListener('error', (event) => {
  console.error('Error global en reproductor:', event.error || event.message);
  showPlayerError('Ocurrió un error inesperado. Reintentando...');
  scheduleReload(5000);
});

window.addEventListener('unhandledrejection', (event) => {
  console.error('Promesa rechazada en reproductor:', event.reason);
  showPlayerError('Ocurrió un error inesperado. Reintentando...');
  scheduleReload(5000);
});
