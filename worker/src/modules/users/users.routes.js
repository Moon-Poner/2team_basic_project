import { Hono } from 'hono';
import { requireAuth } from '../../middleware/requireAuth.js';
import { getIo } from '../../realtime/io.js';
import { publicProfile } from '../auth/auth.service.js';
import { pool } from '../../lib/db.js';
import { checkProfile, cleanContact, isUnknownDepartment, UNKNOWN_DEPARTMENT } from './users.rules.js';
import { changePassword, checkCurrentPassword, emailTakenMessage, emailDuplicateMessage, WRONG_CURRENT_PASSWORD } from '../auth/recovery.service.js';
import { createLimiter, tooMany } from '../../lib/rateLimit.js';

// 비밀번호 바꾸기에서 지금 비밀번호를 틀린 횟수: 한 사람당 15분에 5번까지 (로그인해 둔 남의 화면에서 하나씩 넣어 보는 것 막기).
// 확인(1단계)과 바꾸기(2단계)가 같이 센다. 맞히면 초기화
const wrongCurrentPw = createLimiter({ windowMs: 15 * 60 * 1000, max: 5 });
import { AVATAR_MAX_BYTES, AVATAR_TYPES, detectImageType, updateProfile, saveAvatar, clearAvatar } from './users.service.js';

const router = new Hono();
router.use(requireAuth);

// 프로필이 바뀌면 접속한 모두에게 → 다른 사람 화면의 이름·사진도 바로 바뀜
const announce = (user) => getIo().emit('user:updated', publicProfile(user));

// GET /api/users → { users: [{ id, nickname, department, role, position, avatarUrl, officePhone, workEmail }] }
// 조직도 표에 쓰려고 사내 전화번호(내선) · 회사 메일도 같이 준다 (아래 /:userId 와 같은 기준 — 같은 회사 사람이 연락할 때 쓰는 업무 연락처)
router.get('/', async (c) => {
  const [rows] = await pool.query(
    "SELECT id, nickname, department, role, position, title, avatar_url AS avatarUrl, office_phone AS officePhone, work_email AS workEmail FROM users WHERE role <> 'bot' ORDER BY department IS NULL, department, nickname",
  );
  return c.json({ users: rows.map((r) => ({ ...publicProfile(r), officePhone: r.officePhone ?? null, workEmail: r.workEmail ?? null })) });
});

// GET /api/users/:userId → { user: { id, nickname, department, role, avatarUrl, officePhone, workEmail } }
// 프로필 카드(사진·이름을 누르면 뜨는 작은 창)용. 로그인한 사람이면 누구나 볼 수 있다.
// 공개 칸(publicProfile)에 더해 사내 전화번호(내선)·회사 메일을 보여 준다 — 같은 회사 사람이 연락할 때 쓰는 업무 연락처라서.
// 로그인 아이디·구글 메일·핸드폰은 지금처럼 본인에게만 (0005_user_contact.sql 설명). 봇·없는 사람은 404
router.get('/:userId{[0-9]+}', async (c) => {
  const [rows] = await pool.query(
    "SELECT id, nickname, department, role, position, title, avatar_url AS avatarUrl, office_phone AS officePhone, work_email AS workEmail FROM users WHERE id = ? AND role <> 'bot'",
    [Number(c.req.param('userId'))],
  );
  if (!rows[0]) return c.json({ message: '없는 사용자예요.' }, 404);
  return c.json({ user: { ...publicProfile(rows[0]), officePhone: rows[0].officePhone ?? null, workEmail: rows[0].workEmail ?? null } });
});

// PATCH /api/users/me  { nickname?, department?, workEmail?, googleEmail?, officePhone?, mobilePhone? } → { user }
// 연락처는 본인 user 에만 (사람 목록·user:updated 에는 없음). 회사 메일·사내 전화번호는 비울 수 없음, 구글 메일·핸드폰은 빈 글자면 지움
router.patch('/me', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) ?? {};
  // 부서는 관리자가 조직도에서만 바꾼다 (2026-12-09, PUT /api/admin/users/:id/department).
  // 예전 화면이 지금 부서를 그대로 같이 보내는 건 괜찮게 (그 칸만 빼고 저장), 다른 부서로 바꾸려 하면 막음
  if (b.department !== undefined) {
    if ((b.department || null) !== (c.get('user').department ?? null)) return c.json({ message: '부서는 관리자가 조직도에서 변경해요.' }, 403);
    delete b.department;
  }
  const error = checkProfile(b ?? {}, { partial: true });
  if (error) return c.json({ message: error }, 400);
  // 회사 메일·구글 메일은 사람마다 달라야 함 (0011). 바꾸려는 칸만 검사, 내 것끼리는 같아도 됨
  const taken = await emailTakenMessage(cleanContact(b), c.get('user').id);
  if (taken) return c.json({ message: taken }, 409);
  try {
    const user = await updateProfile(c.get('user').id, b);
    announce(user);
    return c.json({ user });
  } catch (err) {
    if (isUnknownDepartment(err)) return c.json({ message: UNKNOWN_DEPARTMENT }, 400);
    const dupEmail = emailDuplicateMessage(err);
    if (dupEmail) return c.json({ message: dupEmail }, 409);
    throw err;
  }
});

// POST /api/users/me/password/verify  { currentPassword } → { ok: true } | 400 틀림 | 429 너무 많이 틀림
// 비밀번호 바꾸기 1단계: 지금 비밀번호가 맞아야 화면이 새 비밀번호 칸을 연다 (2026-12-09 포너).
// 화면만 막는 게 아니라 2단계(PUT)에서도 지금 비밀번호를 다시 확인한다
router.post('/me/password/verify', async (c) => {
  const key = String(c.get('user').id);
  const wait = wrongCurrentPw.blockedFor(key);
  if (wait) return tooMany(c, wait, '비밀번호 확인');
  const b = (await c.req.json().catch(() => ({}))) ?? {};
  if (!(await checkCurrentPassword(c.get('user').id, b.currentPassword))) {
    wrongCurrentPw.hit(key);
    return c.json({ message: WRONG_CURRENT_PASSWORD }, 400);
  }
  wrongCurrentPw.reset(key);
  return c.json({ ok: true });
});

// PUT /api/users/me/password  { currentPassword, newPassword } → { user }
// 지금 비밀번호가 맞아야 바뀐다. 임시 비밀번호로 들어온 사람도 여기서 새 비밀번호를 정한다 (mustChangePassword 가 풀림)
// ※ 이미 로그인해 둔 다른 기기의 토큰은 만료(7일)까지 그대로 — 토큰을 끊는 건 다음 단계
router.put('/me/password', async (c) => {
  const key = String(c.get('user').id);
  const wait = wrongCurrentPw.blockedFor(key);
  if (wait) return tooMany(c, wait, '비밀번호 확인');
  const b = (await c.req.json().catch(() => ({}))) ?? {};
  const error = await changePassword(c.get('user').id, b);
  if (error === WRONG_CURRENT_PASSWORD) wrongCurrentPw.hit(key);
  if (error) return c.json({ message: error }, 400);
  wrongCurrentPw.reset(key);
  return c.json({ user: { ...c.get('user'), mustChangePassword: false } });
});

// PUT /api/users/me/avatar  본문 = 이미지 그대로 (image/jpeg | png | webp, 2MB 이하) → { user }
router.put('/me/avatar', async (c) => {
  const type = (c.req.header('Content-Type') ?? '').split(';')[0].trim();
  if (!Object.values(AVATAR_TYPES).includes(type)) return c.json({ message: 'JPG·PNG·WEBP 사진만 올릴 수 있어요.' }, 400);
  if (Number(c.req.header('Content-Length') ?? 0) > AVATAR_MAX_BYTES) return c.json({ message: '파일이 너무 커요. 2MB 이하로 올려 주세요.' }, 413);
  const buf = new Uint8Array(await c.req.arrayBuffer());
  if (buf.length === 0) return c.json({ message: 'JPG·PNG·WEBP 사진만 올릴 수 있어요.' }, 400);
  if (buf.length > AVATAR_MAX_BYTES) return c.json({ message: '파일이 너무 커요. 2MB 이하로 올려 주세요.' }, 413);
  const ext = detectImageType(buf);
  if (!ext) return c.json({ message: '사진 파일이 아니에요.' }, 400);
  const user = await saveAvatar(c.get('user'), buf, ext);
  announce(user);
  return c.json({ user });
});

// DELETE /api/users/me/avatar → { user }
router.delete('/me/avatar', async (c) => {
  const user = await clearAvatar(c.get('user'));
  announce(user);
  return c.json({ user });
});

export default router;
