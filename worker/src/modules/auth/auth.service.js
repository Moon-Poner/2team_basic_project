import { SignJWT, jwtVerify } from 'jose';
import { pool } from '../../lib/db.js';
import { config } from '../../env.js';
import { hashPassword, verifyPassword } from '../../lib/crypto.js';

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

// 토큰 = "이 사람은 id N번" 이라는 서명된 표. 7일 동안 유효
export function signToken(user) {
  return new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(String(user.id)).setIssuedAt().setExpirationTime('7d').sign(key());
}

// 토큰이 위조·만료면 예외
export async function verifyToken(token) {
  const { payload } = await jwtVerify(String(token ?? ''), key(), { algorithms: ['HS256'] });
  const id = Number(payload.sub);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('bad token');
  return id;
}
