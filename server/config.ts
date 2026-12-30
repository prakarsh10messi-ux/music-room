import path from 'node:path';

const int = (key: string, fallback: number) => {
  const n = Number(process.env[key]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const config = {
  port: int('PORT', 8080),
  dataDir: path.resolve(process.env.DATA_DIR || './data'),
  libraryDir: path.resolve(process.env.LIBRARY_DIR || path.join(import.meta.dirname, '../library')),
  /** Number of reverse proxies in front of the app. 0 when phones connect directly. */
  trustProxy: Number(process.env.TRUST_PROXY || 0),
  /** Comma-separated origins, only needed when the frontend is hosted on another domain. */
  corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  maxUploadMb: int('MAX_UPLOAD_MB', 40),
  maxRoomUploadMb: int('MAX_ROOM_UPLOAD_MB', 400),
  maxDevices: int('MAX_DEVICES_PER_ROOM', 16),
  maxRooms: int('MAX_ROOMS', 500),
  roomIdleMinutes: int('ROOM_IDLE_MINUTES', 60),
  /** Turns on YouTube search. Pasting a link works without it. */
  youtubeApiKey: process.env.YOUTUBE_API_KEY || '',
  supabaseUrl: process.env.SUPABASE_URL || '',
  supabaseServiceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  supabaseBucket: process.env.SUPABASE_BUCKET || 'music-room-audio',
};
