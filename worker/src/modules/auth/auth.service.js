import { SignJWT, jwtVerify } from 'jose';
import { pool } from '../../lib/db.js';
import { config } from '../../env.js';
import { hashPassword, verifyPassword, randomHex } from '../../lib/crypto.js';

// 화면에 내보내도 되는 칸만 (password_hash 는 절대 내보내지 않음)
// 본인에게 돌려주는 칸 (로그인·내 정보·프로필 수정). email·phone 은 본인만 — 남에게는 publicProfile 만
// (예외: 사내 전화번호·회사 메일은 프로필 카드 GET /api/users/:userId 에서 같은 회사 사람에게 보여 줌)
const PUBLIC_COLUMNS = `id, username, nickname, department, role, position, title, avatar_url AS avatarUrl,
  work_email AS workEmail, google_email AS googleEmail, office_phone AS officePhone, mobile_phone AS mobilePhone, created_at AS createdAt,
  must_change_password AS mustChangePassword`; // 임시 비밀번호로 들어온 사람 → 새 비밀번호부터 (0011, 본인에게만)

// 다른 사람에게 보여도 되는 칸만 (username 은 로그인 아이디라 남에게 보내지 않는다)
export const publicProfile = (u) => ({
  id: u.id,
  nickname: u.nickname,
  department: u.department,
  role: u.role,
  position: u.position ?? null, // 팀원 · 팀장급 (사원 · 팀장, 비어 있으면 사원) — 결재선 자동 채움 · 전결 · 주간보고 확인에 씀
  title: u.title ?? u.position ?? null, // 직책 이름 (대리 · 과장 … 최종 관리자가 관리하는 목록, 0014) — 화면에 보이는 직책
  avatarUrl: u.avatarUrl ?? null,
});

export async function findUserById(id) {
  const [rows] = await pool.query(`SELECT ${PUBLIC_COLUMNS} FROM users WHERE id = ?`, [id]);
  if (!rows[0]) return null;
  return { ...rows[0], mustChangePassword: Boolean(rows[0].mustChangePassword) }; // D1 은 0/1 숫자로 줘서 참·거짓으로
}

// ── 중복 로그인 막기 (0015, 2026-12-11) ──
// 로그인 확인용: 사용자 + 지금 세션 값(session_id)을 한 번에 읽는다 (requireAuth·실시간 연결이 요청마다 부름 → DB 왕복은 예전처럼 한 번).
// session_id 는 user 객체에 넣지 않는다 — user 는 화면·다른 코드로 그대로 퍼져 나가니까 따로 돌려줌
export async function findAuthUser(id) {
  const [rows] = await pool.query(`SELECT ${PUBLIC_COLUMNS}, session_id AS sessionId FROM users WHERE id = ?`, [id]);
  if (!rows[0]) return null;
  const { sessionId, ...user } = rows[0];
  return { user: { ...user, mustChangePassword: Boolean(user.mustChangePassword) }, sessionId: sessionId ?? null };
}

// 토큰의 sid 가 지금 세션과 맞는지. DB 값이 비어 있으면(기능 생긴 뒤 아직 로그인 안 함) 예전 토큰도 통과
export const sessionMatches = (dbSessionId, tokenSid) => dbSessionId == null || dbSessionId === tokenSid;

// 새로 로그인: 세션 값을 새로 만들어 저장 → 다른 곳의 예전 토큰은 이 순간부터 전부 무효
export async function startSession(userId) {
  const sid = randomHex(16);
  await pool.query('UPDATE users SET session_id = ? WHERE id = ?', [sid, userId]);
  return sid;
}

// 지금 세션 값 (봇이 그 사람 대신 내부 API 를 부를 때 같은 세션으로 토큰을 만들려고)
export async function currentSessionId(userId) {
  const [rows] = await pool.query('SELECT session_id AS sessionId FROM users WHERE id = ?', [userId]);
  return rows[0]?.sessionId ?? null;
}

export async function createUser({ username, password, nickname, department, contact = {} }) {
  const passwordHash = await hashPassword(password);
  const [result] = await pool.query(
    'INSERT INTO users (username, password_hash, nickname, department, work_email, google_email, office_phone, mobile_phone) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [username, passwordHash, nickname, department || null, contact.workEmail ?? null, contact.googleEmail ?? null, contact.officePhone ?? null, contact.mobilePhone ?? null],
  );
  return findUserById(result.insertId);
}

// 아이디·비밀번호가 맞으면 사용자, 틀리면 null
export async function checkLogin(username, password) {
  // 아이디는 대소문자 무시로 찾는다 (휴대폰 자판이 첫 글자를 대문자로 바꿔도 로그인되게, 2026-12-09 점검).
  // 양쪽을 다 lower() — 규칙(소문자만)이 생기기 전 대문자 아이디가 있어도 그대로 로그인됨
  const [rows] = await pool.query('SELECT id, password_hash, role FROM users WHERE lower(username) = lower(?)', [username]);
  const row = rows[0];
  if (!row || row.role === 'bot') return null; // 봇 계정은 로그인할 수 없음
  const ok = await verifyPassword(password, row.password_hash);
  return ok ? findUserById(row.id) : null;
}

const key = () => new TextEncoder().encode(config.jwtSecret);

// 토큰 = "이 사람은 id N번, 세션 sid" 라는 서명된 표. 7일 동안 유효
// sid: 로그인할 때 만든 세션 값 (startSession). 요청마다 DB 의 session_id 와 비교해서 다르면 401 (중복 로그인)
export function signToken(user, sid = null) {
  return new SignJWT(sid ? { sid } : {}).setProtectedHeader({ alg: 'HS256' }).setSubject(String(user.id)).setIssuedAt().setExpirationTime('7d').sign(key());
}

// 토큰이 위조·만료면 예외. → { userId, sid } (sid 는 이 기능 전에 받은 토큰이면 null)
export async function verifyToken(token) {
  const { payload } = await jwtVerify(String(token ?? ''), key(), { algorithms: ['HS256'] });
  const userId = Number(payload.sub);
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('bad token');
  return { userId, sid: typeof payload.sid === 'string' ? payload.sid : null };
}

// 다른 곳에서 새로 로그인해서 이 토큰이 무효가 됐을 때 쓰는 안내 (requireAuth 401 · 실시간 연결 거절)
export const SESSION_REPLACED_MESSAGE = '다른 곳에서 로그인해서 로그아웃되었어요.';
