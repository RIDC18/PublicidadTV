import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import multer from 'multer';
import { Low } from 'lowdb';
import fs from 'fs/promises';
import { JSONFile } from 'lowdb/node';
import { nanoid } from 'nanoid';
import { createServer } from 'http';
import { spawn } from 'child_process';
import { Server } from 'socket.io';
import session from 'express-session';
import bcrypt from 'bcryptjs';

// --- Setup para ES Modules ---
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// --- Mutex/Cola de escritura para LowDB ---
// Serializa todas las operaciones de escritura para evitar race conditions
class DbMutex {
  constructor() {
    this._queue = [];
    this._locked = false;
  }

  /**
   * Adquiere el lock y ejecuta la operación de forma exclusiva.
   * @template T
   * @param {() => Promise<T>} fn - Función async a ejecutar con el lock
   * @returns {Promise<T>}
   */
  async runExclusive(fn) {
    return new Promise((resolve, reject) => {
      const execute = async () => {
        this._locked = true;
        try {
          const result = await fn();
          resolve(result);
        } catch (err) {
          reject(err);
        } finally {
          this._locked = false;
          this._processNext();
        }
      };

      if (this._locked) {
        this._queue.push(execute);
      } else {
        execute();
      }
    });
  }

  _processNext() {
    if (this._queue.length > 0 && !this._locked) {
      const next = this._queue.shift();
      next();
    }
  }
}

const dbMutex = new DbMutex();

/**
 * Ejecuta una operación de lectura/escritura en la DB de forma serializada.
 * Garantiza que no haya writes concurrentes que pisen datos.
 * @template T
 * @param {(db: Low) => Promise<T>} operation - Función que recibe db y realiza operaciones
 * @returns {Promise<T>}
 */
const withDbLock = (operation) => dbMutex.runExclusive(() => operation(db));

// --- Configuración de la Base de Datos ---
const file = path.join(__dirname, 'db.json');
const adapter = new JSONFile(file);
// Datos por defecto si el archivo no existe o está vacío
const defaultData = { playlist: { id: 'default', items: [], updatedAt: Date.now() }, users: [] };
const db = new Low(adapter, defaultData);
await db.read(); // Cargar la base de datos en memoria
db.data ||= { ...defaultData };
db.data.playlist ||= { id: 'default', items: [], updatedAt: Date.now() };
db.data.playlist.updatedAt ||= Date.now();
db.data.users ||= [];

const MASTER_USERNAME = 'Admin';
const ROLE_ADMIN = 'admin';
const ROLE_EDITOR = 'editor';
const MAX_STORAGE_BYTES = 15 * 1024 * 1024 * 1024; // 15 GB
const HLS_VARIANTS = [
  { name: '1080', width: 1920, height: 1080, bitrateKbps: 4500, maxrateKbps: 5000, bufsizeKbps: 9000, level: '4.0' },
  { name: '720', width: 1280, height: 720, bitrateKbps: 2500, maxrateKbps: 3000, bufsizeKbps: 5000, level: '3.1' },
];
const HLS_AUDIO_BITRATE_KBPS = 128;
const HLS_SEGMENT_SECONDS = 4;
const HLS_OVERHEAD_FACTOR = 1.12;

/**
 * Normaliza un nombre de usuario.
 * @param {string} value
 * @returns {string}
 */
const normalizeUsername = (value) => String(value || '').trim();
/**
 * Normaliza un correo.
 * @param {string} value
 * @returns {string}
 */
const normalizeEmail = (value) => String(value || '').trim().toLowerCase();
/**
 * Normaliza nombre completo.
 * @param {string} value
 * @returns {string}
 */
const normalizeFullName = (value) => String(value || '').trim();
/**
 * Normaliza rol de usuario.
 * @param {string} value
 * @returns {string}
 */
const normalizeRole = (value) => (String(value || '').toLowerCase() === ROLE_ADMIN ? ROLE_ADMIN : ROLE_EDITOR);
/**
 * Busca un usuario por username.
 * @param {Array} users
 * @param {string} username
 * @returns {Object|undefined}
 */
const findUserByUsername = (users, username) => {
  const target = normalizeUsername(username).toLowerCase();
  return users.find((user) => normalizeUsername(user.username).toLowerCase() === target);
};
// SUGGESTION: Possible redundancy, review later.
/**
 * Busca un usuario por email.
 * @param {Array} users
 * @param {string} email
 * @returns {Object|undefined}
 */
const findUserByEmail = (users, email) => {
  const target = normalizeEmail(email);
  return users.find((user) => normalizeEmail(user.email) === target);
};
/**
 * Busca un usuario por username o email.
 * @param {Array} users
 * @param {string} identifier
 * @returns {Object|undefined}
 */
const findUserByIdentifier = (users, identifier) => {
  const targetUsername = normalizeUsername(identifier).toLowerCase();
  const targetEmail = normalizeEmail(identifier);
  return users.find((user) => (
    normalizeUsername(user.username).toLowerCase() === targetUsername
    || normalizeEmail(user.email) === targetEmail
  ));
};
/**
 * Sanitiza el objeto usuario para responder al cliente.
 * @param {Object} user
 * @returns {Object}
 */
const sanitizeUser = (user) => ({
  id: user.id,
  username: user.username,
  email: user.email || '',
  fullName: user.fullName || user.username,
  createdAt: user.createdAt,
  isMaster: Boolean(user.isMaster),
  role: user.role || (user.isMaster ? ROLE_ADMIN : ROLE_EDITOR),
});

const adminUser = findUserByUsername(db.data.users, MASTER_USERNAME);
if (!adminUser) {
  const passwordHash = await bcrypt.hash('admin123', 10);
  db.data.users.push({
    id: nanoid(),
    username: MASTER_USERNAME,
    email: '',
    fullName: 'Administrador',
    passwordHash,
    createdAt: Date.now(),
    isMaster: true,
    role: ROLE_ADMIN,
  });
} else {
  adminUser.isMaster = true;
  adminUser.role = ROLE_ADMIN;
  adminUser.createdAt ||= Date.now();
  adminUser.email ??= '';
  adminUser.fullName ||= adminUser.username;
}

// Normalizar roles existentes si faltan
db.data.users.forEach((user) => {
  if (!user.role) {
    user.role = user.isMaster ? ROLE_ADMIN : ROLE_EDITOR;
  }
  if (user.email === undefined) {
    user.email = '';
  } else if (user.email) {
    user.email = normalizeEmail(user.email);
  }
  if (!user.fullName) {
    user.fullName = user.username;
  }
});

// Normalizar items existentes en playlist
db.data.playlist.items.forEach((item) => {
  if (!item.status) {
    item.status = 'ready';
  }
  if (item.status === 'processing' && item.progress === undefined) {
    item.progress = 0;
  }
  if (!item.createdAt) {
    item.createdAt = Date.now();
  }
  if (item.originalName === undefined && item.url) {
    item.originalName = path.basename(item.url);
  }
});

await db.write(); // Guardar cambios iniciales o crear admin por defecto

/**
 * Completa el tamaño de items antiguos si falta.
 * @returns {Promise<void>}
 */
const ensureItemSizes = async () => {
  let changed = false;
  for (const item of db.data.playlist.items) {
    if (Number.isFinite(item.size)) continue;
    try {
      if (item.hlsUrl && item.hlsUrl.startsWith('/uploads/hls/')) {
        const relativeDir = item.hlsUrl.replace('/uploads/', '');
        const baseDir = relativeDir.split('/').slice(0, 2).join('/');
        const dirPath = path.join(__dirname, 'uploads', baseDir);
        item.size = await getDirectorySize(dirPath);
        changed = true;
        continue;
      }
      if (!item.url || !item.url.startsWith('/uploads/')) continue;
      const filename = path.basename(item.url);
      const filePath = path.join(__dirname, 'uploads', filename);
      const stats = await fs.stat(filePath);
      item.size = stats.size;
      changed = true;
    } catch (err) {
      // ignore missing files
    }
  }
  if (changed) {
    await db.write();
  }
};

await ensureItemSizes();

/**
 * Calcula bytes usados a partir de items.
 * @param {Array} items
 * @returns {number}
 */
const getUsedStorageBytes = (items) => {
  // Safe refactor: helper único para evitar duplicación en cálculo de almacenamiento.
  return items.reduce((sum, item) => sum + (Number.isFinite(item.size) ? item.size : 0), 0);
};

/**
 * Actualiza el timestamp de playlist.
 */
const touchPlaylist = () => {
  db.data.playlist.updatedAt = Date.now();
};

/**
 * Ejecuta un comando y devuelve su salida.
 * @param {string} command
 * @param {string[]} args
 * @param {import('child_process').SpawnOptions} [options]
 * @returns {Promise<{ stdout: string, stderr: string }>}
 */
const runCommand = (command, args, options = {}) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (data) => {
    stdout += data.toString();
  });
  child.stderr.on('data', (data) => {
    stderr += data.toString();
  });
  child.on('error', reject);
  child.on('close', (code, signal) => {
    if (code === 0) {
      resolve({ stdout, stderr });
    } else {
      const err = new Error(`Comando falló: ${command} ${args.join(' ')}`);
      err.exitCode = code;
      err.signal = signal;
      err.stdout = stdout;
      err.stderr = stderr;
      reject(err);
    }
  });
});

/**
 * Obtiene duración en segundos via ffprobe.
 * @param {string} filePath
 * @returns {Promise<number>}
 */
const probeDurationSeconds = async (filePath) => {
  const args = [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    filePath,
  ];
  const { stdout } = await runCommand('ffprobe', args);
  const value = parseFloat(String(stdout || '').trim());
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error('Duración inválida en ffprobe.');
  }
  return value;
};

/**
 * Estima el tamaño final de HLS en bytes.
 * @param {number} durationSeconds
 * @param {boolean} hasAudio
 * @returns {number}
 */
const estimateHlsSizeBytes = (durationSeconds, hasAudio) => {
  const audioKbps = hasAudio ? HLS_AUDIO_BITRATE_KBPS : 0;
  const totalBitrateKbps = HLS_VARIANTS.reduce((sum, variant) => (
    sum + variant.bitrateKbps + audioKbps
  ), 0);
  const bytes = (durationSeconds * totalBitrateKbps * 1000) / 8;
  return Math.ceil(bytes * HLS_OVERHEAD_FACTOR);
};

/**
 * Detecta si el archivo tiene pista de audio.
 * @param {string} filePath
 * @returns {Promise<boolean>}
 */
const probeHasAudio = async (filePath) => {
  const args = [
    '-v', 'error',
    '-select_streams', 'a',
    '-show_entries', 'stream=index',
    '-of', 'csv=p=0',
    filePath,
  ];
  const { stdout } = await runCommand('ffprobe', args);
  return Boolean(String(stdout || '').trim());
};

/**
 * Calcula el tamaño total de un directorio.
 * @param {string} dirPath
 * @returns {Promise<number>}
 */
async function getDirectorySize(dirPath) {
  let total = 0;
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += await getDirectorySize(fullPath);
    } else if (entry.isFile()) {
      const stats = await fs.stat(fullPath);
      total += stats.size;
    }
  }
  return total;
}

/**
 * Genera HLS multi-calidad.
 * @param {string} inputPath
 * @param {string} outputDir
 * @param {boolean} hasAudio
 * @returns {Promise<void>}
 */
const transcodeToHls = async (inputPath, outputDir, hasAudio) => {
  await fs.mkdir(outputDir, { recursive: true });
  await Promise.all(HLS_VARIANTS.map((variant) => (
    fs.mkdir(path.join(outputDir, variant.name), { recursive: true })
  )));

  const filterParts = HLS_VARIANTS.map((variant, index) => (
    `[v${index}]scale=${variant.width}:${variant.height}:force_original_aspect_ratio=decrease`
    + `,pad=${variant.width}:${variant.height}:(ow-iw)/2:(oh-ih)/2,setsar=1[v${index}out]`
  ));
  const splitParts = `[0:v]split=${HLS_VARIANTS.length}` +
    HLS_VARIANTS.map((_, index) => `[v${index}]`).join('') + ';';
  const filterComplex = `${splitParts}${filterParts.join(';')}`;

  const args = [
    '-y',
    '-i', inputPath,
    '-filter_complex', filterComplex,
  ];

  HLS_VARIANTS.forEach((variant, index) => {
    args.push(
      '-map', `[v${index}out]`,
      ...(hasAudio ? ['-map', '0:a:0'] : [])
    );
    args.push(
      `-c:v:${index}`, 'libx264',
      `-pix_fmt:v:${index}`, 'yuv420p',
      `-b:v:${index}`, `${variant.bitrateKbps}k`,
      `-maxrate:v:${index}`, `${variant.maxrateKbps}k`,
      `-bufsize:v:${index}`, `${variant.bufsizeKbps}k`,
      `-profile:v:${index}`, 'main',
      `-level:v:${index}`, variant.level,
      '-preset', 'veryfast',
      '-g', '60',
      '-keyint_min', '60',
      '-sc_threshold', '0'
    );
    if (hasAudio) {
      args.push(
        `-c:a:${index}`, 'aac',
        `-b:a:${index}`, `${HLS_AUDIO_BITRATE_KBPS}k`
      );
    }
  });

  const varStreamMap = HLS_VARIANTS.map((variant, index) => (
    hasAudio
      ? `v:${index},a:${index},name:${variant.name}`
      : `v:${index},name:${variant.name}`
  )).join(' ');
  args.push(
    '-f', 'hls',
    '-hls_time', String(HLS_SEGMENT_SECONDS),
    '-hls_playlist_type', 'vod',
    '-hls_flags', 'independent_segments',
    '-master_pl_name', 'master.m3u8',
    '-var_stream_map', varStreamMap,
    path.join(outputDir, '%v', 'playlist.m3u8')
  );

  await runCommand('ffmpeg', args);
};

/**
 * Genera miniatura de video.
 * @param {string} inputPath
 * @param {string} outputPath
 * @returns {Promise<void>}
 */
const generateThumbnail = async (inputPath, outputPath) => {
  const args = [
    '-y',
    '-i', inputPath,
    '-ss', '00:00:01',
    '-vframes', '1',
    '-vf', 'scale=640:-2',
    outputPath,
  ];
  await runCommand('ffmpeg', args);
};

/**
 * Actualiza progreso de procesamiento en DB.
 * Usa mutex para evitar race conditions con otras escrituras.
 * @param {string} itemId
 * @param {number} progress
 * @returns {Promise<void>}
 */
const updateItemProgress = async (itemId, progress) => {
  await withDbLock(async (database) => {
    await database.read();
    const item = database.data.playlist.items.find((entry) => entry.id === itemId);
    if (!item || item.status !== 'processing') {
      return;
    }
    const safeProgress = Math.max(0, Math.min(99, progress));
    if (item.progress === safeProgress) return;
    item.progress = safeProgress;
    await database.write();
  });
};

/**
 * Inicia un job de transcodificación HLS.
 * @param {Object} job
 * @param {string} job.itemId
 * @param {string} job.inputPath
 * @param {string} job.outputDir
 * @param {number} job.estimatedSize
 * @param {boolean} job.hasAudio
 */
const startTranscodeJob = ({ itemId, inputPath, outputDir, estimatedSize, hasAudio }) => {
  if (activeTranscodes.has(itemId)) return;
  activeTranscodes.set(itemId, true);

  let progressTimer = null;
  if (estimatedSize > 0) {
    progressTimer = setInterval(async () => {
      try {
        const sizeBytes = await getDirectorySize(outputDir);
        const progress = Math.floor((sizeBytes / estimatedSize) * 100);
        await updateItemProgress(itemId, progress);
      } catch (err) {
        // ignore progress errors
      }
    }, 10000);
  }

  setImmediate(async () => {
    try {
      await transcodeToHls(inputPath, outputDir, hasAudio);
      await generateThumbnail(inputPath, path.join(outputDir, 'thumb.jpg'));
      const sizeBytes = await getDirectorySize(outputDir);

      // Usar mutex para actualizar estado de éxito
      const shouldCleanup = await withDbLock(async (database) => {
        await database.read();
        const item = database.data.playlist.items.find((entry) => entry.id === itemId);
        if (!item || item.status !== 'processing') {
          return true; // Señal para limpiar archivos
        }

        item.status = 'ready';
        item.progress = 100;
        item.size = sizeBytes;
        item.hlsUrl = `/uploads/hls/${itemId}/master.m3u8`;
        item.thumbnailUrl = `/uploads/hls/${itemId}/thumb.jpg`;
        item.url = item.hlsUrl;
        item.sourceFile = undefined;
        item.estimatedSize = undefined;
        item.hasAudio = hasAudio;
        touchPlaylist();
        await database.write();
        return false;
      });

      if (shouldCleanup) {
        await fs.rm(outputDir, { recursive: true, force: true });
        await fs.unlink(inputPath).catch(() => {});
        return;
      }

      io.emit('playlist-updated');
      console.log(`HLS generado para item ${itemId}. Emitiendo [playlist-updated].`);
      await fs.unlink(inputPath).catch(() => {});
    } catch (err) {
      console.error(`Error al generar HLS para ${itemId}:`, err);
      if (err?.stderr) {
        console.error(`[ffmpeg stderr] ${String(err.stderr).slice(-2000)}`);
      }
      await fs.rm(outputDir, { recursive: true, force: true }).catch(() => {});
      await fs.unlink(inputPath).catch(() => {});

      const stderrText = String(err?.stderr || '');
      const exitCode = Number.isFinite(err?.exitCode) ? err.exitCode : null;
      const wasKilled = err?.signal === 'SIGKILL' || exitCode === 137;
      const diskFull = stderrText.toLowerCase().includes('no space left on device');
      const missingEncoder = stderrText.toLowerCase().includes("unknown encoder 'libx264'");
      const invalidData = stderrText.toLowerCase().includes('invalid data found') || stderrText.toLowerCase().includes('moov atom not found');

      // Usar mutex para actualizar estado de error
      await withDbLock(async (database) => {
        await database.read();
        const item = database.data.playlist.items.find((entry) => entry.id === itemId);
        if (item) {
          item.status = 'error';
          item.progress = 0;
          item.size = 0;
          if (diskFull) {
            item.errorMessage = 'No se pudo procesar el video: espacio insuficiente en disco.';
          } else if (missingEncoder) {
            item.errorMessage = 'No se pudo procesar el video: ffmpeg no tiene libx264.';
          } else if (invalidData) {
            item.errorMessage = 'No se pudo procesar el video: archivo dañado o formato inválido.';
          } else if (wasKilled) {
            item.errorMessage = 'No se pudo procesar el video: ffmpeg fue terminado (posible falta de memoria/CPU).';
          } else {
            item.errorMessage = 'No se pudo procesar el video.';
          }
          item.errorDetails = stderrText ? stderrText.slice(-1200) : String(err?.message || '').slice(0, 300);
          item.sourceFile = undefined;
          item.estimatedSize = undefined;
          touchPlaylist();
          await database.write();
        }
      });
      io.emit('playlist-updated');
    } finally {
      if (progressTimer) clearInterval(progressTimer);
      activeTranscodes.delete(itemId);
    }
  });
};

/**
 * Registra errores del servidor con contexto de solicitud.
 * @param {Error} err
 * @param {import('express').Request} req
 */
const logServerError = (err, req) => {
  const route = req ? `${req.method} ${req.originalUrl}` : 'desconocido';
  console.error(`[server-error] ${route}`, err);
};

const app = express();
const PORT = 4000;
const activeTranscodes = new Map();

// Permite servir la app bajo /publicidadtv sin Apache (dev local)
app.use((req, res, next) => {
  if (req.url === '/publicidadtv') {
    req.url = '/';
  } else if (req.url.startsWith('/publicidadtv/')) {
    req.url = req.url.replace(/^\/publicidadtv/, '');
  }
  next();
});

const DEFAULT_ORIGINS = ['http://localhost:5173'];
const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean)
  : DEFAULT_ORIGINS;
const HAS_ALLOWED_ORIGINS = ALLOWED_ORIGINS.length > 0;

// --- Middlewares ---
/**
 * Resuelve CORS según el origen de la petición.
 * @param {import('express').Request} req
 * @param {Function} callback
 */
const corsOptionsDelegate = (req, callback) => {
  const origin = req.header('Origin');
  if (!origin || !HAS_ALLOWED_ORIGINS) {
    return callback(null, { origin: true, credentials: true });
  }

  let originHost = null;
  try {
    originHost = new URL(origin).host;
  } catch (err) {
    // ignore invalid origin
  }

  const requestHost = req.get('host');
  const isSameHost = originHost && requestHost && originHost === requestHost;
  const isAllowedOrigin = ALLOWED_ORIGINS.includes(origin);

  if (isSameHost || isAllowedOrigin) {
    return callback(null, { origin: true, credentials: true });
  }

  return callback(new Error('No permitido por CORS'));
};
app.use(cors(corsOptionsDelegate));
app.use(express.json());
app.use(session({
  secret: process.env.SESSION_SECRET || 'cambia-este-secreto',
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
  },
}));

// --- Servir archivos estáticos ---
const adminDistPath = path.join(__dirname, 'admin-panel', 'dist');
const uploadsPath = path.join(__dirname, 'uploads');
app.use('/admin', express.static(adminDistPath));
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, filePath) => {
    const fileName = path.basename(filePath).toLowerCase();
    if (fileName === 'index.html' || fileName === 'player.js') {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.setHeader('Surrogate-Control', 'no-store');
    }
  },
}));
app.use('/uploads', express.static(uploadsPath, {
  maxAge: '365d',
  setHeaders: (res, filePath) => {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    if (filePath.endsWith('.m3u8')) {
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
    } else if (filePath.endsWith('.m4s')) {
      res.setHeader('Content-Type', 'video/iso.segment');
    } else if (filePath.endsWith('.ts')) {
      res.setHeader('Content-Type', 'video/mp2t');
    }
  },
}));

// --- Configuración de Multer ---
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, 'uploads/'),
  filename: (req, file, cb) => {
    const safeName = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${safeName}`); // Evitar sobreescritura y path traversal
  }
});
/**
 * Valida tipos de archivo permitidos en subida.
 * @param {import('express').Request} req
 * @param {Express.Multer.File} file
 * @param {Function} cb
 */
const fileFilter = (req, file, cb) => {
  const isAllowed = file.mimetype.startsWith('image/') || file.mimetype.startsWith('video/');
  if (!isAllowed) {
    return cb(new Error('Tipo de archivo no permitido.'));
  }
  cb(null, true);
};
const upload = multer({
  storage,
  fileFilter,
  limits: { files: 5, fileSize: MAX_STORAGE_BYTES },
});

// --- Endpoints de API ---

/**
 * Middleware para validar sesión activa.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
const requireAuth = (req, res, next) => {
  if (req.session?.user) {
    return next();
  }
  return res.status(401).json({ message: 'No autorizado.' });
};

/**
 * Middleware para validar rol administrador.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @returns {Promise<void>}
 */
const requireAdmin = async (req, res, next) => {
  const sessionUser = req.session?.user;
  if (!sessionUser) {
    return res.status(401).json({ message: 'No autorizado.' });
  }

  try {
    await db.read();
    const liveUser = db.data.users.find((user) => user.id === sessionUser.id);
    if (!liveUser) {
      return res.status(401).json({ message: 'No autorizado.' });
    }

    const role = liveUser.role || (liveUser.isMaster ? ROLE_ADMIN : ROLE_EDITOR);
    if (role !== ROLE_ADMIN) {
      return res.status(403).json({ message: 'Permisos insuficientes.' });
    }

    req.session.user = sanitizeUser(liveUser);
    return next();
  } catch (err) {
    return res.status(500).json({ message: 'Error de autorización.' });
  }
};

// Sesión actual
/**
 * Devuelve la sesión actual.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
app.get('/api/session', async (req, res) => {
  const sessionUser = req.session?.user;
  if (!sessionUser) {
    return res.json({ user: null });
  }

  await db.read();
  const liveUser = db.data.users.find((user) => user.id === sessionUser.id);
  if (!liveUser) {
    req.session.destroy(() => {});
    return res.json({ user: null });
  }

  req.session.user = sanitizeUser(liveUser);
  return res.json({ user: req.session.user });
});

// Almacenamiento disponible
/**
 * Devuelve resumen de almacenamiento.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
app.get('/api/storage', requireAuth, async (req, res) => {
  await db.read();
  const usedBytes = getUsedStorageBytes(db.data.playlist.items);
  const remainingBytes = Math.max(0, MAX_STORAGE_BYTES - usedBytes);
  res.json({
    maxBytes: MAX_STORAGE_BYTES,
    usedBytes,
    remainingBytes,
  });
});

// Login
/**
 * Inicia sesión.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
app.post('/api/login', async (req, res) => {
  const identifier = normalizeUsername(req.body?.username);
  const password = req.body?.password || '';

  if (!identifier || !password) {
    return res.status(400).json({ message: 'Usuario/correo y contraseña son requeridos.' });
  }

  await db.read();
  const user = findUserByIdentifier(db.data.users, identifier);
  if (!user) {
    return res.status(401).json({ message: 'Credenciales inválidas.' });
  }

  const isValid = await bcrypt.compare(password, user.passwordHash);
  if (!isValid) {
    return res.status(401).json({ message: 'Credenciales inválidas.' });
  }

  req.session.user = sanitizeUser(user);
  return res.json({ user: req.session.user });
});

// Logout
/**
 * Cierra sesión.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
app.post('/api/logout', (req, res) => {
  if (!req.session) {
    return res.json({ ok: true });
  }
  req.session.destroy((err) => {
    if (err) {
      return res.status(500).json({ message: 'No se pudo cerrar sesión.' });
    }
    res.clearCookie('connect.sid');
    return res.json({ ok: true });
  });
});

// Usuarios
/**
 * Lista usuarios.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
app.get('/api/users', requireAuth, requireAdmin, async (req, res) => {
  await db.read();
  res.json({ users: db.data.users.map(sanitizeUser) });
});

/**
 * Crea un usuario.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
app.post('/api/users', requireAuth, requireAdmin, async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const fullName = normalizeFullName(req.body?.fullName);
  const usernameInput = normalizeUsername(req.body?.username);
  const username = usernameInput || email;
  const password = req.body?.password || '';
  const role = normalizeRole(req.body?.role);

  if (!email || !fullName || !password) {
    return res.status(400).json({ message: 'Correo, nombre completo y contraseña son requeridos.' });
  }

  if (!username) {
    return res.status(400).json({ message: 'No se pudo generar el usuario.' });
  }

  const passwordHash = await bcrypt.hash(password, 10);

  const result = await withDbLock(async (database) => {
    await database.read();
    const existingByEmail = findUserByIdentifier(database.data.users, email);
    if (existingByEmail) {
      return { error: 409, message: 'El correo ya está en uso.' };
    }
    const existingByUsername = findUserByIdentifier(database.data.users, username);
    if (existingByUsername) {
      return { error: 409, message: 'El usuario ya existe.' };
    }

    const newUser = {
      id: nanoid(),
      username,
      email,
      fullName,
      passwordHash,
      createdAt: Date.now(),
      isMaster: false,
      role,
    };

    database.data.users.push(newUser);
    await database.write();
    return { user: newUser };
  });

  if (result.error) {
    return res.status(result.error).json({ message: result.message });
  }

  return res.status(201).json({ user: sanitizeUser(result.user) });
});

/**
 * Actualiza un usuario por id.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
app.put('/api/users/:id', requireAuth, requireAdmin, async (req, res) => {
  const { id } = req.params;
  const username = normalizeUsername(req.body?.username);
  const email = req.body?.email;
  const fullName = req.body?.fullName;
  const password = req.body?.password;
  const role = req.body?.role;
  const normalizedRole = role === undefined ? undefined : normalizeRole(role);
  const normalizedEmail = email === undefined ? undefined : normalizeEmail(email);
  const normalizedFullName = fullName === undefined ? undefined : normalizeFullName(fullName);

  if (!username && !password && normalizedRole === undefined && normalizedEmail === undefined && normalizedFullName === undefined) {
    return res.status(400).json({ message: 'No hay cambios para aplicar.' });
  }

  if (normalizedEmail !== undefined && !normalizedEmail) {
    return res.status(400).json({ message: 'El correo es requerido.' });
  }

  if (normalizedFullName !== undefined && !normalizedFullName) {
    return res.status(400).json({ message: 'El nombre completo es requerido.' });
  }

  // Hash password fuera del lock para no bloquear
  const passwordHash = password ? await bcrypt.hash(password, 10) : null;

  const result = await withDbLock(async (database) => {
    await database.read();
    const user = database.data.users.find((item) => item.id === id);
    if (!user) {
      return { error: 404, message: 'Usuario no encontrado.' };
    }

    if (user.isMaster && username && username.toLowerCase() !== user.username.toLowerCase()) {
      return { error: 400, message: 'No se puede cambiar el nombre del usuario maestro.' };
    }

    if (user.isMaster && normalizedRole && normalizedRole !== ROLE_ADMIN) {
      return { error: 400, message: 'No se puede cambiar el rol del usuario maestro.' };
    }

    if (req.session.user?.id === user.id && normalizedRole && normalizedRole !== user.role) {
      return { error: 400, message: 'No puedes cambiar tu propio rol.' };
    }

    if (username) {
      const existing = findUserByIdentifier(database.data.users, username);
      if (existing && existing.id !== user.id) {
        return { error: 409, message: 'El usuario ya existe.' };
      }
      user.username = username;
    }

    if (normalizedEmail) {
      const existing = findUserByIdentifier(database.data.users, normalizedEmail);
      if (existing && existing.id !== user.id) {
        return { error: 409, message: 'El correo ya está en uso.' };
      }
      user.email = normalizedEmail;
    }

    if (normalizedFullName) {
      user.fullName = normalizedFullName;
    }

    if (passwordHash) {
      user.passwordHash = passwordHash;
    }

    if (normalizedRole && normalizedRole !== user.role) {
      user.role = normalizedRole;
    }

    user.updatedAt = Date.now();
    await database.write();
    return { user };
  });

  if (result.error) {
    return res.status(result.error).json({ message: result.message });
  }

  if (req.session.user?.id === result.user.id) {
    req.session.user = sanitizeUser(result.user);
  }

  return res.json({ user: sanitizeUser(result.user) });
});

/**
 * Elimina un usuario por id.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
app.delete('/api/users/:id', requireAuth, requireAdmin, async (req, res) => {
  const { id } = req.params;
  const sessionUserId = req.session.user?.id;

  const result = await withDbLock(async (database) => {
    await database.read();
    const user = database.data.users.find((item) => item.id === id);
    if (!user) {
      return { error: 404, message: 'Usuario no encontrado.' };
    }

    if (user.isMaster) {
      return { error: 400, message: 'No se puede eliminar el usuario maestro.' };
    }

    if (sessionUserId === user.id) {
      return { error: 400, message: 'No puedes eliminar tu propio usuario.' };
    }

    database.data.users = database.data.users.filter((item) => item.id !== id);
    await database.write();
    return { ok: true };
  });

  if (result.error) {
    return res.status(result.error).json({ message: result.message });
  }

  return res.json({ ok: true });
});

// Obtener la playlist
/**
 * Obtiene la playlist actual.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
app.get('/api/playlist/:id', async (req, res) => {
  await db.read(); // Asegurarse de tener los datos más recientes
  res.json({
    playlist: db.data.playlist,
    serverTimestamp: Date.now()
  });
});

// Subir nuevos archivos (máximo 5 por lote)
/**
 * Sube archivos multimedia.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
app.post('/api/upload', requireAuth, upload.array('media', 5), async (req, res) => {
  const files = req.files || [];
  if (!files.length) {
    return res.status(400).send('No se ha subido ningún archivo.');
  }

  // Leer espacio disponible con lock
  const storageInfo = await withDbLock(async (database) => {
    await database.read();
    const usedBytes = getUsedStorageBytes(database.data.playlist.items);
    return { usedBytes, remainingBytes: Math.max(0, MAX_STORAGE_BYTES - usedBytes) };
  });

  const now = Date.now();
  const jobs = [];
  let incomingBytes = 0;

  try {
    for (const file of files) {
      const isImage = file.mimetype.startsWith('image/');
      const isVideo = file.mimetype.startsWith('video/');
      if (isImage) {
        const item = {
          id: nanoid(),
          type: 'image',
          status: 'ready',
          duration: 15000,
          url: `/uploads/${file.filename}`,
          size: file.size,
          createdAt: now,
          originalName: file.originalname,
        };
        incomingBytes += file.size;
        jobs.push({ item, file, kind: 'image' });
        continue;
      }

      if (isVideo) {
        const durationSeconds = await probeDurationSeconds(file.path);
        const hasAudio = await probeHasAudio(file.path);
        const estimatedSize = estimateHlsSizeBytes(durationSeconds, hasAudio);
        const itemId = nanoid();
        const item = {
          id: itemId,
          type: 'video',
          status: 'processing',
          progress: 0,
          duration: Math.round(durationSeconds * 1000),
          url: `/uploads/hls/${itemId}/master.m3u8`,
          hlsUrl: `/uploads/hls/${itemId}/master.m3u8`,
          thumbnailUrl: `/uploads/hls/${itemId}/thumb.jpg`,
          size: estimatedSize,
          estimatedSize,
          sourceFile: file.filename,
          hasAudio,
          createdAt: now,
          originalName: file.originalname,
        };
        incomingBytes += estimatedSize;
        jobs.push({ item, file, kind: 'video', hasAudio });
        continue;
      }
    }
  } catch (err) {
    await Promise.all(files.map(async (file) => {
      try {
        await fs.unlink(file.path);
      } catch (cleanupError) {
        // ignore cleanup errors
      }
    }));
    return res.status(500).json({ message: 'No se pudo procesar el video.' });
  }

  if (incomingBytes > storageInfo.remainingBytes) {
    await Promise.all(files.map(async (file) => {
      try {
        await fs.unlink(file.path);
      } catch (err) {
        // ignore cleanup errors
      }
    }));
    return res.status(400).json({
      message: 'Espacio insuficiente. Elimina contenido ya no utilizado.',
      remainingBytes: storageInfo.remainingBytes,
    });
  }

  // Insertar items con lock
  const newItems = jobs.map((job) => job.item);
  await withDbLock(async (database) => {
    await database.read();
    database.data.playlist.items.push(...newItems);
    touchPlaylist();
    await database.write();
  });

  io.emit('playlist-updated');
  console.log('Emitido evento [playlist-updated] a todos los clientes.');

  res.status(201).json({ items: newItems });

  jobs.filter((job) => job.kind === 'video').forEach((job) => {
    const itemId = job.item.id;
    const outputDir = path.join(__dirname, 'uploads', 'hls', itemId);
    startTranscodeJob({
      itemId,
      inputPath: job.file.path,
      outputDir,
      estimatedSize: job.item.estimatedSize || job.item.size || 0,
      hasAudio: Boolean(job.hasAudio),
    });
  });
});

// Eliminar un elemento de la playlist
/**
 * Elimina un ítem de la playlist.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
app.delete('/api/playlist/items/:itemId', requireAuth, async (req, res) => {
  const { itemId } = req.params;

  // Eliminar item con lock y obtener datos para limpieza
  const result = await withDbLock(async (database) => {
    await database.read();
    const { items } = database.data.playlist;
    const itemIndex = items.findIndex(item => item.id === itemId);

    if (itemIndex === -1) {
      return { error: 404, message: 'Elemento no encontrado.' };
    }

    const [itemToRemove] = items.splice(itemIndex, 1);
    touchPlaylist();
    await database.write();
    return { itemToRemove };
  });

  if (result.error) {
    return res.status(result.error).json({ message: result.message });
  }

  const { itemToRemove } = result;

  // Eliminar archivos físicos DESPUÉS del write (fuera del lock para no bloquear)
  if (itemToRemove.hlsUrl && itemToRemove.hlsUrl.startsWith('/uploads/hls/')) {
    const relativeDir = itemToRemove.hlsUrl.replace('/uploads/', '');
    const baseDir = relativeDir.split('/').slice(0, 2).join('/');
    const dirPath = path.join(__dirname, 'uploads', baseDir);
    try {
      await fs.rm(dirPath, { recursive: true, force: true });
      console.log(`Directorio HLS eliminado: ${dirPath}`);
    } catch (err) {
      console.error(`Error al eliminar HLS ${dirPath}:`, err);
    }
    if (itemToRemove.sourceFile) {
      const sourcePath = path.join(__dirname, 'uploads', itemToRemove.sourceFile);
      await fs.unlink(sourcePath).catch(() => {});
    }
  } else if (itemToRemove.url && itemToRemove.url.startsWith('/uploads/')) {
    try {
      const filename = path.basename(itemToRemove.url);
      const filePath = path.join(__dirname, 'uploads', filename);
      await fs.unlink(filePath);
      console.log(`Archivo físico eliminado: ${filePath}`);
    } catch (err) {
      console.error(`Error al eliminar el archivo ${itemToRemove.url}:`, err);
    }
  }

  io.emit('playlist-updated');
  console.log(`Elemento ${itemId} eliminado. Emitido evento [playlist-updated].`);
  res.status(200).json({ message: 'Elemento eliminado correctamente.' });
});

// Forzar sincronización desde el panel
/**
 * Fuerza la sincronización de pantallas.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
app.post('/api/force-refresh', requireAuth, async (req, res) => {
  // Usar mutex para garantizar escritura atómica
  await withDbLock(async (database) => {
    touchPlaylist();
    await database.write();
  });
  io.emit('playlist-updated');
  console.log('[force-refresh] API recibido. Emitiendo [playlist-updated] a todos los clientes.');
  res.json({ ok: true });
});

// Alias de reproductor sin extensión
/**
 * Sirve el reproductor en una ruta amigable.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
app.get(['/player', '/player/', '/player.html'], (req, res) => {
  const playerPath = path.join(__dirname, 'public', 'index.html');
  res.sendFile(playerPath);
});

// SPA del panel de administración (Vite build)
/**
 * Sirve el panel de administración compilado.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
app.get(/^\/admin(\/.*)?$/, (req, res) => {
  const indexPath = path.join(adminDistPath, 'index.html');
  res.sendFile(indexPath, (err) => {
    if (err) {
      res.status(404).send('Panel de administración no encontrado. Ejecuta npm run build en admin-panel.');
    }
  });
});

// Ruta de API de prueba
/**
 * Salud del servidor.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'Servidor funcionando correctamente' });
});

// --- Manejo de errores de subida ---
app.use((err, req, res, next) => {
  if (!err) {
    return next();
  }

  if (err.message === 'No permitido por CORS') {
    return res.status(403).json({ message: 'Origen no permitido.' });
  }

  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_COUNT') {
      return res.status(400).json({ message: 'Máximo 5 archivos por subida.' });
    }
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ message: 'El archivo excede el tamaño permitido.' });
    }
    return res.status(400).json({ message: err.message });
  }

  if (err.message === 'Tipo de archivo no permitido.') {
    return res.status(400).json({ message: err.message });
  }

  logServerError(err, req);
  if (res.headersSent) {
    return next(err);
  }
  return res.status(500).json({ message: 'Error interno del servidor.' });
});

// --- Configuración de Socket.IO ---
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: true, // Solo emite eventos, sin exponer datos sensibles
    credentials: true,
    methods: ["GET", "POST"]
  }
});

/**
 * Reintenta transcodificaciones pendientes al reiniciar.
 */
const resumeProcessingJobs = async () => {
  // Usar mutex para lectura/escritura atómica
  const jobsToStart = await withDbLock(async (database) => {
    await database.read();
    const pending = database.data.playlist.items.filter((item) => item.status === 'processing');
    const validJobs = [];

    for (const item of pending) {
      if (!item.sourceFile) {
        item.status = 'error';
        item.progress = 0;
        item.errorMessage = 'No se pudo reanudar el procesamiento.';
        continue;
      }
      const inputPath = path.join(__dirname, 'uploads', item.sourceFile);
      const exists = await fs.stat(inputPath).then(() => true).catch(() => false);
      if (!exists) {
        item.status = 'error';
        item.progress = 0;
        item.errorMessage = 'Archivo fuente no encontrado.';
        continue;
      }

      validJobs.push({
        itemId: item.id,
        inputPath,
        outputDir: path.join(__dirname, 'uploads', 'hls', item.id),
        estimatedSize: item.estimatedSize || item.size || 0,
        hasAudio: Boolean(item.hasAudio),
      });
    }

    if (pending.length) {
      touchPlaylist();
      await database.write();
    }

    return validJobs;
  });

  // Iniciar jobs fuera del lock
  for (const job of jobsToStart) {
    startTranscodeJob(job);
  }
};

io.on('connection', (socket) => {
  console.log(`Cliente conectado: ${socket.id}`);
  
  socket.on('disconnect', () => {
    console.log(`Cliente desconectado: ${socket.id}`);
  });
});


// --- Iniciar el servidor ---
httpServer.listen(PORT, () => {
  console.log(`Servidor de Cartelería Digital escuchando en http://localhost:${PORT}`);
  resumeProcessingJobs().catch((err) => {
    console.error('Error reanudando transcodificaciones:', err);
  });
});
