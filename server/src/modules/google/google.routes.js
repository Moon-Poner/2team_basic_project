import { Router } from 'express';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../../config.js';
import { requireAuth } from '../../middleware/requireAuth.js';
import { isConfigured, buildAuthUrl, exchangeCode, revokeToken, googleError, CALENDAR_SCOPE } from './google.oauth.js';
import { saveAccount, getAccount, removeAccount } from './google.store.js';
import { listEvents, createEvent } from './google.calendar.js';
import { getFeed, saveFeed, removeFeed, listFeedEvents } from './google.ical.js';

// /api/google — 구글 캘린더 연동 (사람마다 자기 캘린더). 연결 방법 두 가지:
//   ① 주소로 연결 (ical): 구글 캘린더의 "iCal 비공개 주소"를 붙여 넣기. 콘솔 설정 없이 바로, 보기만
//   ② 구글 계정으로 연결 (oauth): 서버 .env 에 GOOGLE_CLIENT_ID·SECRET 이 있을 때만. 보기 + 일정 추가
//   둘 다 연결돼 있으면 ② 를 쓴다.
//
//   GET    /status       { configured, connected, mode: 'oauth'|'ical'|null, canAdd, email, connectedAt }
//   PUT    /ical         { url } 주소로 연결 (한 번 받아 읽어 보고 저장)
//   GET    /auth-url     구글 허락 화면 주소 { url }  → 화면이 그 주소로 이동 (② 설정 없으면 503)
//   GET    /callback     구글이 돌려보내는 곳 (로그인 표 없이 옴, state 로 누구인지 확인) → /w/calendar 로 이동
//   DELETE /             연결 끊기 (두 방법 모두)
//   GET    /events?from=YYYY-MM-DD&to=YYYY-MM-DD   내 일정
//   POST   /events       일정 추가 (② 만) { title, date, allDay, endDate | start, end, location, description }
const router = Router();

// state 는 주소창·방문 기록에 남으므로 로그인 표와 다른 열쇠로 서명한다 (새어도 로그인 표로 쓸 수 없게)
const stateKey = () => crypto.createHash('sha256').update(`teamtalk-google-state:${config.jwtSecret}`).digest();

// 오류를 { message, code } 로 돌려준다. 구글 쪽 문제(502)도 안내 글이 보이게
const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.code || !err.status) throw err; // 우리 쪽 버그·DB 오류는 공통 오류 처리(500)로
    res.status(err.status).json({ message: err.message, code: err.code });
  }
};

const needConfig = () => {
  if (!isConfigured()) throw googleError(503, '구글 계정으로 연결은 현재 이용할 수 없어요 (관리자 설정 필요). 주소로 연결을 이용해 주세요.', 'google_not_configured');
};

// 지금 쓸 연결: 구글 계정(oauth) > 주소(ical) > 없음
async function connectionOf(userId) {
  const account = isConfigured() ? await getAccount(userId) : null;
  if (account) return { mode: 'oauth', account };
  const feed = await getFeed(userId);
  if (feed) return { mode: 'ical', feed };
  return { mode: null };
}

router.get(
  '/status',
  requireAuth,
  handle(async (req, res) => {
    const c = await connectionOf(req.user.id);
    res.json({
      configured: isConfigured(),
      connected: Boolean(c.mode),
      mode: c.mode,
      canAdd: c.mode === 'oauth',
      email: c.account?.email ?? null,
      connectedAt: c.account?.connectedAt ?? c.feed?.connectedAt ?? null,
    });
  }),
);

router.put(
  '/ical',
  requireAuth,
  handle(async (req, res) => {
    await saveFeed(req.user.id, req.body?.url);
    res.json({ ok: true });
  }),
);

router.get(
  '/auth-url',
  requireAuth,
  handle(async (req, res) => {
    needConfig();
    const state = jwt.sign({ sub: req.user.id, n: crypto.randomBytes(8).toString('hex') }, stateKey(), { expiresIn: '10m' });
    res.json({ url: buildAuthUrl(state) });
  }),
);

// 구글 → 여기 → 화면(캘린더)으로. 결과는 ?google=connected | denied | scope | expired | error
router.get('/callback', async (req, res) => {
  const back = (result) => res.redirect(`${new URL(config.google.redirectUri).origin}/w/calendar?google=${result}`);
  const { code, state, error } = req.query;
  if (error) return back('denied'); // 사용자가 "취소"를 누름
  if (!isConfigured() || typeof code !== 'string' || typeof state !== 'string') return back('error');

  let userId;
  try {
    userId = jwt.verify(state, stateKey()).sub;
  } catch {
    return back('expired'); // 10분이 지났거나 위조된 state
  }
  try {
    const got = await exchangeCode(code);
    // 허락 화면에서 캘린더 권한 체크를 빼면 범위가 모자란 채로 온다
    if (!got.scope.split(' ').includes(CALENDAR_SCOPE)) {
      await revokeToken(got.accessToken);
      return back('scope');
    }
    if (!got.refreshToken) return back('error');
    await saveAccount(userId, got);
    return back('connected');
  } catch (err) {
    if (!err.code) console.error(err);
    return back('error');
  }
});

router.delete(
  '/',
  requireAuth,
  handle(async (req, res) => {
    await removeFeed(req.user.id);
    const refreshToken = await removeAccount(req.user.id);
    if (refreshToken) await revokeToken(refreshToken);
    res.json({ ok: true });
  }),
);

router.get(
  '/events',
  requireAuth,
  handle(async (req, res) => {
    const c = await connectionOf(req.user.id);
    if (c.mode === 'oauth') return res.json({ mode: 'oauth', events: await listEvents(req.user.id, req.query.from, req.query.to) });
    if (c.mode === 'ical') return res.json({ mode: 'ical', events: await listFeedEvents(req.user.id, c.feed.url, req.query.from, req.query.to) });
    throw googleError(409, '구글 캘린더가 연결돼 있지 않아요.', 'google_not_connected');
  }),
);

router.post(
  '/events',
  requireAuth,
  handle(async (req, res) => {
    needConfig();
    res.status(201).json({ event: await createEvent(req.user.id, req.body ?? {}) });
  }),
);

export default router;
