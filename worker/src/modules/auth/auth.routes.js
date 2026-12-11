import { Hono } from 'hono';
import { createUser, checkLogin, signToken, startSession } from './auth.service.js';
import { getIo } from '../../realtime/io.js';
import { requireAuth } from '../../middleware/requireAuth.js';
import { checkProfile, cleanContact, isUnknownDepartment, UNKNOWN_DEPARTMENT } from '../users/users.rules.js';
import { createLimiter, tooMany, clientIp } from '../../lib/rateLimit.js';
import { cancelResetRequestOnLogin, checkPassword, emailTakenMessage, emailDuplicateMessage, findUsername, requestPasswordReset } from './recovery.service.js';

// 로그인 시도 제한: 같은 곳+같은 아이디 15분에 10번, 같은 곳 전체 15분에 50번 틀리면 막음 / 회원가입 1시간에 20번
const loginPerUser = createLimiter({ windowMs: 15 * 60 * 1000, max: 10 });
const loginPerIp = createLimiter({ windowMs: 15 * 60 * 1000, max: 50 });
const signupPerIp = createLimiter({ windowMs: 60 * 60 * 1000, max: 20 });
// 아이디 찾기·비밀번호 찾기 요청: 같은 곳에서 15분에 10번 (남의 메일을 하나씩 넣어 보는 것 막기)
const recoverPerIp = createLimiter({ windowMs: 15 * 60 * 1000, max: 10 });

const router = new Hono();
const USERNAME_RULE = /^[a-z0-9_]{4,20}$/;

function validateSignup({ username, password, nickname, department, workEmail, googleEmail, officePhone, mobilePhone }) {
  if (!USERNAME_RULE.test(username ?? '')) return '아이디는 영어 소문자·숫자·_ 4~20자예요.';
  const passwordError = checkPassword(password);
  if (passwordError) return passwordError;
  return checkProfile({ nickname, department, workEmail, googleEmail, officePhone, mobilePhone });
}

const body = (c) => c.req.json().catch(() => ({}));

// POST /api/auth/signup  { username, password, nickname, department?, workEmail, officePhone, googleEmail?, mobilePhone? } → 201 { token, user }
router.post('/signup', async (c) => {
  const ip = clientIp(c);
  const wait = signupPerIp.blockedFor(ip);
  if (wait) return tooMany(c, wait, '회원가입');
  signupPerIp.hit(ip);

  const b = await body(c);
  const error = validateSignup(b ?? {});
  if (error) return c.json({ message: error }, 400);
  const contact = cleanContact({ workEmail: b.workEmail, googleEmail: b.googleEmail ?? '', officePhone: b.officePhone, mobilePhone: b.mobilePhone ?? '' });
  // 회사 메일·구글 메일은 사람마다 달라야 함 (0011)
  const taken = await emailTakenMessage(contact);
  if (taken) return c.json({ message: taken }, 409);
  try {
    const user = await createUser({
      username: b.username,
      password: b.password,
      nickname: b.nickname.trim(),
      department: b.department?.trim(),
      contact,
    });
    return c.json({ token: await issueLogin(user), user }, 201);
  } catch (err) {
    const dupEmail = emailDuplicateMessage(err); // 같은 순간 같은 메일로 두 명이 가입한 경우
    if (dupEmail) return c.json({ message: dupEmail }, 409);
    if (err.code === 'ER_DUP_ENTRY') return c.json({ message: '이미 쓰는 아이디예요.' }, 409);
    if (isUnknownDepartment(err)) return c.json({ message: UNKNOWN_DEPARTMENT }, 400);
    throw err;
  }
});

// 로그인 성공 처리 (회원가입 직후 자동 로그인도 같음) → 토큰
// 중복 로그인 막기 (0015, 2026-12-11): 세션 값을 새로 만들어 저장하고 토큰에 넣는다 → 다른 곳의 예전 토큰은 그 순간부터 401.
// 그리고 그 사람의 소켓들에 account:session-replaced { sid } 를 보내서, 다른 곳에 열려 있는 화면이 다음 요청을 기다리지 않고 바로 로그아웃되게.
//   (실시간 서버는 이 이벤트를 받으면 sid 가 다른 소켓을 끊는다 — Realtime.broadcast. 방금 로그인한 쪽은 sid 가 같아서 무시)
async function issueLogin(user) {
  const sid = await startSession(user.id);
  getIo().to(`user:${user.id}`).emit('account:session-replaced', { sid });
  return signToken(user, sid);
}

// POST /api/auth/login  { username, password } → { token, user }
router.post('/login', async (c) => {
  const { username, password } = (await body(c)) ?? {};
  const ip = clientIp(c);
  const userKey = `${ip}|${String(username ?? '').toLowerCase()}`;
  const wait = Math.max(loginPerUser.blockedFor(userKey), loginPerIp.blockedFor(ip));
  if (wait) return tooMany(c, wait, '로그인');

  const user = await checkLogin(String(username ?? ''), String(password ?? ''));
  if (!user) {
    loginPerUser.hit(userKey);
    loginPerIp.hit(ip);
    return c.json({ message: '아이디 또는 비밀번호가 틀려요.' }, 401);
  }
  loginPerUser.reset(userKey);
  // 비밀번호 찾기 요청을 해 둔 사람이 로그인에 성공했으면 그 요청은 취소 (관리자 목록에서 빠짐).
  // 취소에 실패해도 로그인은 그대로 되게 (요청이 목록에 남을 뿐)
  await cancelResetRequestOnLogin(user.id).catch((err) => console.error('비밀번호 찾기 요청 취소 실패', err));
  return c.json({ token: await issueLogin(user), user });
});

// 아이디 찾기·비밀번호 찾기 공통: 횟수 제한 (맞든 틀리든 한 번으로 셈)
function recoverLimited(c, what) {
  const ip = clientIp(c);
  const wait = recoverPerIp.blockedFor(ip);
  if (wait) return tooMany(c, wait, what);
  recoverPerIp.hit(ip);
  return null;
}
const filled = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= 254;

// POST /api/auth/find-id  { nickname, workEmail } → { username: 'te**1' } (가려진 아이디) | 404
// 이름 + 회사 메일이 둘 다 맞는 계정의 아이디를 일부 가려서 알려 준다 (메일 발송 없이 화면에 바로)
router.post('/find-id', async (c) => {
  const limited = recoverLimited(c, '아이디 찾기');
  if (limited) return limited;
  const { nickname, workEmail } = (await body(c)) ?? {};
  if (!filled(nickname) || !filled(workEmail)) return c.json({ message: '이름과 회사 메일을 넣어 주세요.' }, 400);
  const username = await findUsername({ nickname, workEmail });
  if (!username) return c.json({ message: '이름과 회사 메일이 맞는 계정이 없어요.' }, 404);
  return c.json({ username });
});

// POST /api/auth/password-reset  { username, workEmail } → { ok: true } | 404
// 비밀번호 찾기 요청 → 관리자가 임시 비밀번호를 만들어 직접 전해 준다 (recovery.service.js 맨 위 설명)
router.post('/password-reset', async (c) => {
  const limited = recoverLimited(c, '비밀번호 찾기');
  if (limited) return limited;
  const { username, workEmail } = (await body(c)) ?? {};
  if (!filled(username) || !filled(workEmail)) return c.json({ message: '아이디와 회사 메일을 넣어 주세요.' }, 400);
  if (!(await requestPasswordReset({ username, workEmail }))) return c.json({ message: '아이디와 회사 메일이 맞는 계정이 없어요.' }, 404);
  return c.json({ ok: true });
});

// GET /api/auth/me → { user }
router.get('/me', requireAuth, (c) => c.json({ user: c.get('user') }));

export default router;
