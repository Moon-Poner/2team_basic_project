import crypto from 'node:crypto';
import { pool } from '../../db.js';
import { config } from '../../config.js';
import { refreshAccessToken, reconnectError, googleError } from './google.oauth.js';

// 구글 연결 정보를 DB 에 넣고 꺼내는 곳.
// refresh token 은 잠가서(AES-256-GCM) 저장하고, 1시간짜리 access token 은 서버 메모리에만 잠깐 둔다

const key = () => crypto.createHash('sha256').update(`teamtalk-google-token:${config.google.tokenKey}`).digest();

export function lock(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((b) => b.toString('base64')).join('.');
}

// 열쇠가 바뀌었거나(JWT_SECRET 변경 등) 값이 망가졌으면 null
export function unlock(value) {
  try {
    const [iv, tag, body] = value.split('.').map((s) => Buffer.from(s, 'base64'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

// userId → { token, expiresAt } (서버를 다시 켜면 비워지고, 필요할 때 refresh token 으로 다시 받는다)
const accessCache = new Map();

export async function saveAccount(userId, { email, refreshToken, scope, accessToken, expiresIn }) {
  await pool.query(
    `INSERT INTO google_accounts (user_id, google_email, refresh_token, scope) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE google_email = VALUES(google_email), refresh_token = VALUES(refresh_token),
       scope = VALUES(scope), connected_at = CURRENT_TIMESTAMP`,
    [userId, email, lock(refreshToken), scope.slice(0, 500)],
  );
  if (accessToken) accessCache.set(userId, { token: accessToken, expiresAt: Date.now() + expiresIn * 1000 });
}

// 화면에 보여 줄 연결 상태 (표 값은 내보내지 않음)
export async function getAccount(userId) {
  const [[row]] = await pool.query('SELECT google_email AS email, scope, connected_at AS connectedAt FROM google_accounts WHERE user_id = ?', [userId]);
  return row ?? null;
}

// 연결 끊기: DB 에서 지우고, 구글에 취소 요청을 보낼 수 있게 풀린 refresh token 을 돌려준다
export async function removeAccount(userId) {
  accessCache.delete(userId);
  const [[row]] = await pool.query('SELECT refresh_token FROM google_accounts WHERE user_id = ?', [userId]);
  await pool.query('DELETE FROM google_accounts WHERE user_id = ?', [userId]);
  return row ? unlock(row.refresh_token) : null;
}

export const forgetAccessToken = (userId) => accessCache.delete(userId);

// 지금 쓸 수 있는 access token. 1분 안에 만료될 것이면 미리 새로 받는다
export async function accessTokenFor(userId) {
  const cached = accessCache.get(userId);
  if (cached && cached.expiresAt - 60_000 > Date.now()) return cached.token;

  const [[row]] = await pool.query('SELECT refresh_token FROM google_accounts WHERE user_id = ?', [userId]);
  if (!row) throw googleError(409, '구글 캘린더가 연결돼 있지 않아요.', 'google_not_connected');
  const refreshToken = unlock(row.refresh_token);
  if (!refreshToken) {
    await removeAccount(userId);
    throw reconnectError();
  }
  try {
    const fresh = await refreshAccessToken(refreshToken);
    accessCache.set(userId, { token: fresh.accessToken, expiresAt: Date.now() + fresh.expiresIn * 1000 });
    if (fresh.refreshToken) await pool.query('UPDATE google_accounts SET refresh_token = ? WHERE user_id = ?', [lock(fresh.refreshToken), userId]);
    return fresh.accessToken;
  } catch (err) {
    if (err.code === 'google_reconnect') await removeAccount(userId); // 구글에서 허락을 취소했거나 만료 → 다시 연결하게
    throw err;
  }
}
