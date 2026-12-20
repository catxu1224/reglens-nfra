import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { modelEndpoints } from './report-ai.mjs';

const cookieName = 'reg_model_profile';
const tokenPattern = /^[a-f0-9]{64}$/;
const profileDirectory = fileURLToPath(new URL('../var/model-profiles', import.meta.url));

const digest = (purpose, token) => createHash('sha256').update(purpose).update(token).digest();
const profileId = token => digest('reg/profile/id:', token).toString('hex');
const encryptionKey = token => digest('reg/profile/encryption:', token);

function browserToken(request) {
  const cookie = (request.headers.cookie || '').split(';').map(value => value.trim())
    .find(value => value.startsWith(cookieName + '='));
  const token = cookie?.slice(cookieName.length + 1);
  return tokenPattern.test(token || '') ? token : null;
}

function seal(settings, token) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(token), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(settings), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}

function unseal(value, token) {
  const buffer = Buffer.from(value, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(token), buffer.subarray(0, 12));
  decipher.setAuthTag(buffer.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString('utf8'));
}

function publicSettings(settings) {
  if (!settings) return { configured: false };
  const { provider, model, region, semantic } = settings;
  return { configured: true, provider, model, region, semantic };
}

function validateSettings(body, previous) {
  const { provider, model, region = 'beijing', apiKey = '', semantic = false } = body || {};
  if (!['deepseek', 'qwen'].includes(provider) || typeof model !== 'string' || !/^[a-zA-Z0-9._:-]{2,80}$/.test(model)
    || (provider === 'qwen' && (typeof region !== 'string' || !Object.hasOwn(modelEndpoints.qwen, region)))
    || typeof semantic !== 'boolean' || typeof apiKey !== 'string' || apiKey.length > 300) return null;
  const chosenRegion = provider === 'deepseek' ? 'beijing' : region;
  const secret = apiKey.trim() || (previous?.provider === provider && previous.region === chosenRegion ? previous.apiKey : '');
  if (!/^[!-~]{8,300}$/.test(secret)) return null;
  return { provider, model, region: chosenRegion, apiKey: secret, semantic: provider === 'qwen' && chosenRegion === 'beijing' && semantic };
}

function makeStore(pool, directory) {
  if (pool) return {
    async read(id) {
      const { rows } = await pool.query('SELECT encrypted_settings FROM reg_model_profiles WHERE id = $1', [id]);
      return rows[0]?.encrypted_settings;
    },
    async write(id, encrypted) {
      await pool.query(`INSERT INTO reg_model_profiles (id, encrypted_settings) VALUES ($1, $2)
        ON CONFLICT (id) DO UPDATE SET encrypted_settings = EXCLUDED.encrypted_settings`, [id, encrypted]);
    },
    async remove(id) {
      await pool.query('DELETE FROM reg_model_profiles WHERE id = $1', [id]);
    },
  };

  const pathFor = id => join(directory, id);
  return {
    async read(id) {
      try { return await readFile(pathFor(id), 'utf8'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    },
    async write(id, encrypted) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const pending = pathFor(id + '-' + randomBytes(12).toString('hex'));
      try {
        await writeFile(pending, encrypted, { mode: 0o600, flag: 'wx' });
        await rename(pending, pathFor(id));
      } finally {
        await rm(pending, { force: true });
      }
    },
    async remove(id) {
      await rm(pathFor(id), { force: true });
    },
  };
}

export function createModelProfiles(pool, directory = process.env.REG_MODEL_PROFILE_DIR || profileDirectory) {
  const store = makeStore(pool, directory);
  const router = Router();

  async function read(request) {
    const token = browserToken(request);
    if (!token) return null;
    const encrypted = await store.read(profileId(token));
    return encrypted ? unseal(encrypted, token) : null;
  }

  const cookieOptions = request => ({
    httpOnly: true, sameSite: 'strict', path: '/',
    secure: request.secure || request.get('x-forwarded-proto')?.split(',')[0].trim() === 'https',
  });

  router.use((request, response, next) => {
    response.set('Cache-Control', 'no-store');
    if (request.method !== 'GET' && (['cross-site', 'same-site'].includes(request.get('sec-fetch-site')) || !request.is('application/json'))) {
      return response.status(415).json({ error: 'invalid_profile_request' });
    }
    next();
  });
  router.get('/', async (request, response) => response.json(publicSettings(await read(request))));
  router.put('/', async (request, response) => {
    const previous = await read(request);
    const settings = validateSettings(request.body, previous);
    if (!settings) return response.status(400).json({ error: 'invalid_model_profile' });
    // A missing profile gets a fresh identifier even if someone supplied a fabricated cookie.
    const token = previous ? browserToken(request) : randomBytes(32).toString('hex');
    await store.write(profileId(token), seal(settings, token));
    response.cookie(cookieName, token, { ...cookieOptions(request), maxAge: 365 * 24 * 60 * 60 * 1000 });
    return response.json(publicSettings(settings));
  });
  router.delete('/', async (request, response) => {
    const token = browserToken(request);
    if (token) await store.remove(profileId(token));
    response.clearCookie(cookieName, cookieOptions(request));
    return response.json({ configured: false });
  });
  router.use((error, _request, response, _next) => {
    console.error('Model profile storage unavailable:', error.code || error.name);
    response.status(503).json({ error: 'model_profile_unavailable' });
  });
  return { read, router };
}
