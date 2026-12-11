import { verifyToken, findAuthUser, sessionMatches, SESSION_REPLACED_MESSAGE } from '../modules/auth/auth.service.js';

// 로그인한 사람만 통과 (Hono). 헤더 "Authorization: Bearer <토큰>" → c.get('user')
// 토큰이 틀리거나 만료면 401, DB 오류는 공통 오류 처리(500)로 (사용자가 괜히 로그아웃되지 않게)
const MUST_CHANGE_ALLOWED = new Set(['GET /api/auth/me', 'POST /api/users/me/password/verify', 'PUT /api/users/me/password']);

export async function requireAuth(c, next) {
  const header = c.req.header('Authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return c.json({ message: '로그인이 필요해요.' }, 401);
  let claims;
  try {
    claims = await verifyToken(token);
  } catch {
    return c.json({ message: '로그인이 만료됐어요. 다시 로그인해 주세요.' }, 401);
  }
  const found = await findAuthUser(claims.userId);
  if (!found) return c.json({ message: '없는 사용자예요. 다시 로그인해 주세요.' }, 401);
  // 중복 로그인 (0015): 다른 곳에서 새로 로그인하면 DB 의 세션 값이 바뀌어 이 토큰의 sid 와 달라진다 → 이 토큰은 끝.
  // code 로 구분해서 화면이 "다른 곳에서 로그인" 안내를 띄우게 (lib/api.js)
  if (!sessionMatches(found.sessionId, claims.sid)) return c.json({ message: SESSION_REPLACED_MESSAGE, code: 'SESSION_REPLACED' }, 401);
  const { user } = found;
  // 임시 비밀번호로 들어온 사람은 새 비밀번호를 정하기 전까지 내 정보 보기·비밀번호 바꾸기만 (0011, 2026-12-09).
  // 화면도 비밀번호 바꾸기 화면으로만 보내지만, 주소를 직접 쳐서 다른 API 를 쓰는 것까지 서버에서 막는다
  if (user.mustChangePassword && !MUST_CHANGE_ALLOWED.has(`${c.req.method} ${c.req.path}`)) {
    return c.json({ message: '새 비밀번호를 먼저 정해 주세요.', code: 'MUST_CHANGE_PASSWORD' }, 403);
  }
  c.set('user', user);
  await next();
}
