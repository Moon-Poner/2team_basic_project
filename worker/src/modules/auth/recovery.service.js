// 계정 찾기 · 비밀번호 바꾸기 · 메일 중복 검사 (2026-12-09 포너)
//
// 메일을 실제로 보낼 수단이 아직 없어서 비밀번호 찾기는 "관리자 발급" 방식(A안):
//   ① 사용자가 아이디 + 회사 메일로 요청 → password_reset_requests 에 남고 관리자에게 실시간 알림
//   ② 관리자가 계정 관리 화면에서 임시 비밀번호를 만든다 → 화면에 한 번만 보여 주고, 관리자가 직접(전화·메신저 등) 전해 준다
//   ③ 사용자가 임시 비밀번호로 로그인 → must_change_password = 1 이라 새 비밀번호를 정하기 전에는 다른 화면을 못 씀
// 나중에 메일 서비스를 붙이면 ②를 "재설정 링크 메일"로 바꾸면 된다.
import { pool } from '../../lib/db.js';
import { hashPassword, verifyPassword } from '../../lib/crypto.js';
import { getIo } from '../../realtime/io.js';
import { ADMIN_ROLES_SQL } from '../../lib/roles.js';

export const PASSWORD_MIN = 6;
export const PASSWORD_MAX = 100; // PBKDF2 는 긴 글자도 처리하지만 너무 긴 입력으로 CPU 를 쓰지 않게

// 비밀번호 규칙 (회원가입·비밀번호 바꾸기 같이 씀). 틀리면 안내 글, 맞으면 null
export function checkPassword(password) {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) return `비밀번호는 ${PASSWORD_MIN}자 이상이에요.`;
  if (password.length > PASSWORD_MAX) return `비밀번호는 ${PASSWORD_MAX}자 이하예요.`;
  return null;
}

// ── 메일 중복 ──
// 회사 메일·구글 메일은 사람마다 달라야 한다. 남의 회사 메일을 내 구글 메일로 넣는 것도 막는다 (두 칸 모두 비교).
// 내 회사 메일과 내 구글 메일이 같은 건 괜찮다 (회사가 구글 계정을 쓰는 경우).
// values = cleanContact 를 거친 값 (이메일은 이미 소문자, 빈 칸은 null). userId = 나 (가입 전이면 0)
const EMAIL_LABEL = { workEmail: '회사 메일', googleEmail: '구글 메일' };
export async function emailTakenMessage(values, userId = 0) {
  for (const key of ['workEmail', 'googleEmail']) {
    const email = values[key];
    if (!email) continue;
    const [rows] = await pool.query('SELECT id FROM users WHERE id <> ? AND (lower(work_email) = ? OR lower(google_email) = ?) LIMIT 1', [userId, email, email]);
    if (rows.length) return `이미 다른 사람이 쓰는 ${EMAIL_LABEL[key]}이에요.`;
  }
  return null;
}

// 먼저 찾아봤는데도 같은 순간 두 명이 같은 메일로 저장하면 DB 인덱스(0011)가 막는다 → 그 오류를 안내 글로.
// D1 오류 글에 인덱스 이름(users_work_email_unique 등)이 들어 있어서 그걸로 어느 칸인지 안다. 메일 칸이 아니면 null
export function emailDuplicateMessage(err) {
  if (err?.code !== 'ER_DUP_ENTRY') return null;
  const msg = String(err.message ?? '');
  if (msg.includes('work_email')) return '이미 다른 사람이 쓰는 회사 메일이에요.';
  if (msg.includes('google_email')) return '이미 다른 사람이 쓰는 구글 메일이에요.';
  return null;
}

// ── 아이디 찾기 ──
// 아이디 일부를 가려서 보여 준다: 앞 2글자 + 끝 1글자만 (예: test1 → te**1, abcd → ab*d).
// 이름 + 회사 메일이 둘 다 맞아야 알려 줘서, 남의 메일만 알아서는 아이디를 알 수 없게.
export function maskUsername(username) {
  const s = String(username);
  if (s.length <= 3) return s[0] + '*'.repeat(s.length - 1);
  return s.slice(0, 2) + '*'.repeat(s.length - 3) + s.slice(-1);
}

export async function findUsername({ nickname, workEmail }) {
  const [rows] = await pool.query(
    "SELECT username FROM users WHERE nickname = ? AND lower(work_email) = ? AND role <> 'bot' LIMIT 1",
    [String(nickname).trim(), String(workEmail).trim().toLowerCase()],
  );
  return rows[0] ? maskUsername(rows[0].username) : null;
}

// ── 비밀번호 찾기 요청 ──
// 아이디 + 회사 메일이 맞으면 요청을 남기고 관리자들에게 알림. 이미 처리 안 한 요청이 있으면 시각만 새로 (요청은 한 사람당 하나).
// 반환: true = 요청 남김, false = 맞는 계정 없음
export async function requestPasswordReset({ username, workEmail }) {
  const [rows] = await pool.query("SELECT id, nickname FROM users WHERE lower(username) = lower(?) AND lower(work_email) = ? AND role <> 'bot'", [
    String(username).trim(),
    String(workEmail).trim().toLowerCase(),
  ]);
  const user = rows[0];
  if (!user) return false;
  const [updated] = await pool.query("UPDATE password_reset_requests SET created_at = datetime('now', '+9 hours') WHERE user_id = ? AND resolved_at IS NULL", [user.id]);
  if (!updated.affectedRows) await pool.query('INSERT INTO password_reset_requests (user_id) VALUES (?)', [user.id]);
  await notifyAdmins();
  return true;
}

// 요청한 사람이 (원래 비밀번호가 생각나서) 로그인에 성공하면 → 그 사람의 처리 안 한 요청을 취소 (2026-12-09 포너).
// 관리자가 필요 없는 임시 비밀번호를 만들어 주지 않게. resolved_by 에 본인 번호 = "본인이 로그인해서 취소됨" (관리자가 처리하면 관리자 번호)
// 취소된 게 있을 때만 관리자들에게 알림 → 계정 관리 화면 목록·빨간 숫자가 바로 줄어듦
export async function cancelResetRequestOnLogin(userId) {
  const [res] = await pool.query(
    "UPDATE password_reset_requests SET resolved_at = datetime('now', '+9 hours'), resolved_by = ? WHERE user_id = ? AND resolved_at IS NULL",
    [userId, userId],
  );
  if (res.affectedRows) await notifyAdmins();
}

// 관리자들의 모든 탭에 "요청 수가 바뀌었다" → 계정 관리 화면·아이콘 줄의 빨간 숫자가 다시 불러옴
async function notifyAdmins() {
  const [admins] = await pool.query(`SELECT id FROM users WHERE role IN ${ADMIN_ROLES_SQL}`);
  const count = await openResetCount();
  for (const a of admins) getIo().to(`user:${a.id}`).emit('admin:resets', { count });
}

export async function openResetCount() {
  const [[row]] = await pool.query('SELECT COUNT(*) AS n FROM password_reset_requests WHERE resolved_at IS NULL');
  return Number(row?.n ?? 0);
}

// 관리자 화면: 처리 안 한 요청 (오래된 것부터)
export async function listResetRequests() {
  const [rows] = await pool.query(
    `SELECT r.id, r.user_id AS userId, r.created_at AS createdAt, u.username, u.nickname, u.department, u.avatar_url AS avatarUrl, u.role
       FROM password_reset_requests r JOIN users u ON u.id = r.user_id
      WHERE r.resolved_at IS NULL ORDER BY r.created_at`,
  );
  return rows;
}

// ── 임시 비밀번호 ──
// 헷갈리는 글자(0·O·1·l·I)를 뺀 10글자. Math.random 대신 암호용 난수, 글자 수로 나눌 때 치우치지 않게 큰 값은 버리고 다시 뽑음
const TEMP_CHARS = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function makeTempPassword(length = 10) {
  const limit = 256 - (256 % TEMP_CHARS.length);
  let out = '';
  while (out.length < length) {
    for (const b of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (b < limit && out.length < length) out += TEMP_CHARS[b % TEMP_CHARS.length];
    }
  }
  return out;
}

// 관리자가 임시 비밀번호 발급: 비밀번호를 바꾸고 "다음 로그인 때 바꿔야 함" 표시, 그 사람의 요청은 처리됨으로.
// 반환: 임시 비밀번호 (DB 에는 해시만 남고 글자는 이 응답에서 한 번만 보인다) / 없는 사람·봇이면 null
export async function issueTempPassword(userId, adminId) {
  const [rows] = await pool.query("SELECT id FROM users WHERE id = ? AND role <> 'bot'", [userId]);
  if (!rows[0]) return null;
  const temp = makeTempPassword();
  await pool.query('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?', [await hashPassword(temp), userId]);
  await pool.query("UPDATE password_reset_requests SET resolved_at = datetime('now', '+9 hours'), resolved_by = ? WHERE user_id = ? AND resolved_at IS NULL", [
    adminId,
    userId,
  ]);
  // 그 사람이 지금 로그인해 있으면 열린 탭들에 바로 알림 → 화면이 새 비밀번호 화면으로 넘어감 (2026-12-09).
  // 안 보내면 열려 있던 화면의 요청이 403 "새 비밀번호를 먼저 정해 주세요." 로 실패해 빨간 글씨만 뜸
  // (본인 방 user:N 에만 보냄. user:updated 를 쓰면 방 목록·메시지 쪽 리스너까지 괜히 다시 불러서 따로 이름을 둠)
  getIo().to(`user:${userId}`).emit('account:must-change-password');
  await notifyAdmins();
  return temp;
}

// 지금 비밀번호가 맞는지만 확인 (비밀번호 바꾸기 1단계 — 맞아야 새 비밀번호 칸이 열림, 2026-12-09)
export async function checkCurrentPassword(userId, password) {
  const [rows] = await pool.query('SELECT password_hash FROM users WHERE id = ?', [userId]);
  if (!rows[0]) return false;
  return verifyPassword(String(password ?? ''), rows[0].password_hash); // async 함수라 Promise<boolean> 을 그대로 돌려줌 (부르는 쪽이 await)
}
export const WRONG_CURRENT_PASSWORD = '지금 비밀번호가 틀려요.';

// ── 비밀번호 바꾸기 (본인) ── 지금 비밀번호가 맞아야 바꿀 수 있다. 바꾸면 "바꿔야 함" 표시도 지움.
// 반환: null = 성공, 글자 = 안내 (지금 비밀번호 틀림 등)
export async function changePassword(userId, { currentPassword, newPassword }) {
  const rule = checkPassword(newPassword);
  if (rule) return rule;
  if (!(await checkCurrentPassword(userId, currentPassword))) return WRONG_CURRENT_PASSWORD;
  if (currentPassword === newPassword) return '지금과 다른 비밀번호로 정해 주세요.';
  await pool.query('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', [await hashPassword(newPassword), userId]);
  return null;
}
