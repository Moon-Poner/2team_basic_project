import { useCallback, useEffect, useState } from 'react';
import { AuthContext } from './useAuth.js';
import { api } from '../lib/api.js';
import { socket } from '../lib/socket.js';

const TOKEN_KEY = 'chat.token';

// ── 브라우저를 완전히 닫으면 로그아웃 (2026-12-11) ──
// 토큰은 그대로 localStorage 에 둔다 → 같은 브라우저의 새 탭·탭 전환에서는 로그인이 유지된다.
// 대신 "브라우저가 켜져 있는 동안만" 살아 있는 세션 쿠키(만료일 없는 쿠키)를 표시로 같이 둔다.
//   - 세션 쿠키는 같은 브라우저의 모든 탭이 같이 쓰고, 브라우저를 완전히 끄면 브라우저가 지운다.
//   - 앱을 열 때 토큰은 있는데 이 쿠키가 없다 = 브라우저를 껐다 켠 것 → 저장된 토큰을 지우고 로그인 화면으로.
// 한계: 크롬 "중단한 위치에서 계속하기" 처럼 브라우저가 세션을 복원하는 설정이면 세션 쿠키도 되살아나서 안 풀린다 (웹에서 막을 수 없음).
// 서버로 보내는 쿠키가 아니라 화면에서만 읽는 표시라서 값에는 아무 정보도 없다 ('1').
const ALIVE_COOKIE = 'tt_alive';

function hasAliveCookie() {
  try {
    return document.cookie.split('; ').some((c) => c === `${ALIVE_COOKIE}=1`);
  } catch {
    return true; // 쿠키를 못 읽는 환경이면 예전처럼 (로그인 유지) 동작
  }
}

function setAliveCookie(on) {
  try {
    const secure = location.protocol === 'https:' ? '; Secure' : '';
    // Expires/Max-Age 를 안 주면 세션 쿠키 (브라우저 종료 시 삭제). 지울 때는 Max-Age=0
    document.cookie = on ? `${ALIVE_COOKIE}=1; Path=/; SameSite=Lax${secure}` : `${ALIVE_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  } catch {
    // 쿠키가 막힌 브라우저면 표시를 못 남김 → 다음에 열 때 hasAliveCookie 가 false 라 다시 로그인하게 된다
  }
}

// ── 1시간 동안 아무 동작이 없으면 로그아웃 (2026-12-11) ──
// "마지막 동작 시각"을 localStorage 에 적어 두고 모든 탭이 같이 본다 → 어느 탭에서든 움직이면 전체가 연장된다.
// 동작 = 마우스 움직임·클릭·키보드·휠·터치. 가만히 열어 두기만 한 탭이나 알림·소켓 같은 백그라운드 통신은 동작으로 치지 않는다.
// 30초마다 + 탭으로 돌아왔을 때(노트북을 덮었다 열었을 때 포함) 확인하고, 1시간이 지났으면 로그아웃 + 로그인 화면에 안내 문구.
// 탭을 다 닫아 뒀다가(브라우저는 켜 둔 채) 1시간 뒤에 다시 열어도 처음 열 때(readToken) 같은 검사로 로그아웃.
// ※ 서버의 토큰 자체(7일)는 그대로다 — 토큰을 짧게 바꾸면 쓰는 중에 토큰을 자꾸 새로 받아야 하고,
//   그때마다 토큰을 쓰는 화면들이 다시 불러와서 깜빡인다. 그래서 "동작 없음" 판단은 화면에서 한다.
export const IDLE_LIMIT_MS = 60 * 60 * 1000;
const ACTIVE_KEY = 'tt.lastActive';
const ACTIVE_WRITE_GAP_MS = 15 * 1000; // 마우스를 움직일 때마다 저장하지 않게 15초에 한 번만
const IDLE_CHECK_MS = 30 * 1000;
// 로그아웃 이유는 탭마다 (sessionStorage): 새로고침해도 로그인 화면의 안내 문구가 남아 있게
const REASON_KEY = 'tt.logoutReason';
export const IDLE_MESSAGE = '장시간 동작이 없어 로그아웃되었어요. 다시 로그인해 주세요.';
// 중복 로그인 막기 (2026-12-11): 다른 곳(다른 브라우저·기기)에서 같은 아이디로 로그인하면 여기는 로그아웃
export const REPLACED_MESSAGE = '다른 곳에서 로그인해서 로그아웃되었어요.';
const REASON_MESSAGES = { idle: IDLE_MESSAGE, replaced: REPLACED_MESSAGE };

// 토큰 안의 세션 값(sid) 꺼내기. 서명 확인은 서버가 하고, 화면은 "내 세션인지" 비교만 한다
function tokenSid(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(part)).sid ?? null;
  } catch {
    return null;
  }
}

function readLastActive() {
  try {
    return Number(localStorage.getItem(ACTIVE_KEY)) || 0;
  } catch {
    return 0;
  }
}

function markActive(now = Date.now()) {
  try {
    localStorage.setItem(ACTIVE_KEY, String(now));
  } catch {
    // 저장이 막혀 있으면 동작 시각을 못 남김 → isIdle 이 "기록 없음"으로 보고 로그아웃시키지 않는다
  }
}

// 기록이 없으면(이 기능 전에 로그인해 둔 사람) 동작 없음으로 치지 않는다
function isIdle(now = Date.now()) {
  const last = readLastActive();
  return last > 0 && now - last >= IDLE_LIMIT_MS;
}

function saveReason(reason) {
  try {
    if (reason) sessionStorage.setItem(REASON_KEY, reason);
    else sessionStorage.removeItem(REASON_KEY);
  } catch {
    // 못 남기면 안내 문구만 안 보임 (로그아웃은 그대로)
  }
}

// 탭끼리 나누는 로그아웃 이유 (localStorage, 몇 초만 유효). 한 탭이 이유가 있는 로그아웃을 하면
// 토큰이 지워져서 다른 탭들에 storage 이벤트가 가는데, 그 탭들이 이걸 보고 같은 안내를 띄운다
const SHARED_REASON_KEY = 'tt.logoutReasonShared';
function shareReason(reason) {
  try {
    localStorage.setItem(SHARED_REASON_KEY, JSON.stringify({ reason, at: Date.now() }));
  } catch {
    // 못 남기면 다른 탭은 안내 없이 로그아웃만
  }
}
function sharedReason() {
  try {
    const { reason, at } = JSON.parse(localStorage.getItem(SHARED_REASON_KEY) ?? 'null') ?? {};
    return Date.now() - at < 10_000 ? reason : null;
  } catch {
    return null;
  }
}

function takeReason() {
  try {
    return REASON_MESSAGES[sessionStorage.getItem(REASON_KEY)] ?? '';
  } catch {
    return '';
  }
}

// 저장된 토큰을 그대로 (검사 없이) 읽기
function readStoredToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function readToken() {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    // 토큰은 남아 있는데 "켜져 있음" 표시가 없으면 브라우저를 껐다 켠 것 → 로그아웃
    if (token && !hasAliveCookie()) {
      localStorage.removeItem(TOKEN_KEY);
      return null;
    }
    // 마지막 동작에서 1시간이 지났으면 → 로그아웃 + 안내 문구
    if (token && isIdle()) {
      writeToken(null);
      saveReason('idle');
      return null;
    }
    if (token && !readLastActive()) markActive(); // 예전에 로그인해 둔 사람: 지금부터 잰다
    return token;
  } catch {
    return null;
  }
}

function writeToken(token) {
  setAliveCookie(Boolean(token)); // 로그인하면 표시를 남기고, 로그아웃하면 지운다
  if (token) markActive(); // 막 로그인했으면 지금이 마지막 동작
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // 저장이 막힌 브라우저(시크릿 모드 등)면 새로고침 때 로그인이 풀린다
  }
}

// 로그인 상태(토큰·사용자)를 앱 전체에 나눠 준다. 소켓 연결도 로그인 상태를 따라간다.
export function AuthProvider({ children }) {
  const [token, setToken] = useState(readToken);
  // 로그인 화면에 띄울 안내 (예: 1시간 동작 없음). readToken 이 먼저 불려서 이유를 남긴 뒤에 읽어야 하므로 token 다음 줄
  const [logoutNotice, setLogoutNotice] = useState(takeReason);
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(Boolean(readToken())); // 저장된 토큰이 있으면 확인하는 동안 로딩

  // 이유가 있는 로그아웃 (idle = 1시간 동작 없음, replaced = 다른 곳에서 로그인) → 로그인 화면에 안내 문구.
  // 이유를 localStorage 에도 잠깐 남겨서, 같이 로그아웃되는 다른 탭들도 같은 안내를 띄우게 (아래 storage effect)
  const kickOut = useCallback((reason) => {
    shareReason(reason);
    writeToken(null);
    saveReason(reason);
    setLogoutNotice(REASON_MESSAGES[reason] ?? '');
    setToken(null);
    setUser(null);
  }, []);

  // "다른 곳에서 로그인" 신호를 받았는데, 그 "다른 곳"이 같은 브라우저의 다른 탭이면 로그아웃 대신 새 토큰을 이어받는다
  // (그 탭이 localStorage 에 새 토큰을 이미 써 뒀음. 여기서 지워 버리면 방금 로그인한 탭까지 풀려 버림)
  const replacedBy = useCallback((myToken) => {
    const stored = readStoredToken();
    if (stored && stored !== myToken) {
      setToken(stored);
      setUser(null);
      setLoading(true);
      return;
    }
    kickOut('replaced');
  }, [kickOut]);

  const [retry, setRetry] = useState(0); // 서버·네트워크 문제로 내 정보를 못 받았을 때 다시 시도한 횟수

  // 새로고침 후: 저장된 토큰으로 내 정보 다시 받기
  // 토큰이 틀렸거나 만료(401)일 때만 로그아웃. 서버가 잠깐 꺼졌거나 네트워크 문제면 로그인을 유지한 채 3초 뒤 다시 시도
  useEffect(() => {
    if (!token || user) return;
    let timer;
    api('/auth/me', { token })
      .then((data) => {
        setUser(data.user);
        setLoading(false);
      })
      .catch((err) => {
        if (err.status === 401) {
          writeToken(null);
          setToken(null);
          setLoading(false);
        } else {
          timer = setTimeout(() => setRetry((n) => n + 1), 3000);
        }
      });
    return () => clearTimeout(timer);
  }, [token, user, retry]);

  // 로그인돼 있으면 소켓 연결, 로그아웃하면 끊기
  useEffect(() => {
    if (!token) return;
    socket.auth = { token };
    socket.connect();
    // 서버가 연결을 거절했을 때: 토큰 문제면 로그아웃, 서버 문제(server_busy)면 3초 뒤 다시 연결
    // (네트워크가 끊긴 경우는 socket.io 가 알아서 다시 연결한다)
    let timer;
    const onConnectError = (err) => {
      if (err.message === 'session_replaced') {
        replacedBy(token); // 다른 곳에서 로그인 → 안내와 함께 로그아웃 (같은 브라우저 다른 탭이면 새 토큰 이어받기)
      } else if (err.message === 'unauthorized') {
        writeToken(null);
        setToken(null);
        setUser(null);
      } else if (!socket.active) {
        timer = setTimeout(() => socket.connect(), 3000);
      }
    };
    socket.on('connect_error', onConnectError);
    return () => {
      clearTimeout(timer);
      socket.off('connect_error', onConnectError);
      socket.disconnect();
    };
  }, [token, replacedBy]);

  const saveLogin = useCallback((data) => {
    saveReason(null); // 다시 로그인했으면 "동작 없음" 안내는 끝
    setLogoutNotice('');
    writeToken(data.token);
    setToken(data.token);
    setUser(data.user);
    setLoading(false);
  }, []);

  const login = useCallback(
    async (username, password) => saveLogin(await api('/auth/login', { method: 'POST', body: { username, password } })),
    [saveLogin],
  );

  const signup = useCallback(
    async (form) => saveLogin(await api('/auth/signup', { method: 'POST', body: form })),
    [saveLogin],
  );

  // 프로필을 바꿨을 때 (이 탭에서)
  const updateUser = useCallback((next) => setUser((prev) => (prev ? { ...prev, ...next } : prev)), []);

  // 다른 탭·기기에서 내 프로필을 바꿨을 때도 맞춘다
  const myId = user?.id;
  useEffect(() => {
    if (!myId) return;
    const onUserUpdated = (changed) => {
      if (changed.id === myId) updateUser(changed);
    };
    socket.on('user:updated', onUserUpdated);
    return () => socket.off('user:updated', onUserUpdated);
  }, [myId, updateUser]);

  // 서버가 "새 비밀번호부터"(403 MUST_CHANGE_PASSWORD)라고 하면 → mustChangePassword 를 켜서 RequireAuth 가 /password 로 보내게 (lib/api.js 가 알림)
  useEffect(() => {
    const onMustChange = () => updateUser({ mustChangePassword: true });
    window.addEventListener('auth:must-change-password', onMustChange);
    // 내가 로그인해 있는 동안 관리자가 임시 비밀번호를 발급하면 서버가 바로 알려 줌 (recovery.service issueTempPassword)
    socket.on('account:must-change-password', onMustChange);
    return () => {
      window.removeEventListener('auth:must-change-password', onMustChange);
      socket.off('account:must-change-password', onMustChange);
    };
  }, [updateUser]);

  const logout = useCallback(() => {
    writeToken(null);
    setToken(null);
    setUser(null);
  }, []);

  // 1시간 동작 없음 → 로그아웃 + 안내 (위 IDLE_LIMIT_MS 설명 참고)
  const loggedIn = Boolean(token);
  useEffect(() => {
    if (!loggedIn) return;
    const idleLogout = () => kickOut('idle');
    const check = () => {
      if (isIdle()) idleLogout();
    };
    // 동작이 있으면 마지막 동작 시각을 갱신 (15초에 한 번만 저장)
    let lastWrite = 0;
    const onActivity = () => {
      const now = Date.now();
      if (now - lastWrite < ACTIVE_WRITE_GAP_MS) return;
      // 노트북을 덮어 둔 사이 1시간이 지났다면, 깨어나자마자 움직인 걸로 연장되기 전에 먼저 로그아웃
      if (isIdle(now)) return idleLogout();
      lastWrite = now;
      markActive(now);
    };
    const onVisible = () => document.visibilityState === 'visible' && check();
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'];
    events.forEach((e) => window.addEventListener(e, onActivity, { passive: true }));
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', onVisible);
    const timer = setInterval(check, IDLE_CHECK_MS);
    return () => {
      events.forEach((e) => window.removeEventListener(e, onActivity));
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(timer);
    };
  }, [loggedIn, kickOut]);

  // 중복 로그인: 다른 곳에서 같은 아이디로 로그인했을 때
  //  - 서버가 바로 알려 줌 (소켓 account:session-replaced { sid }) → sid 가 내 토큰 것과 다르면 로그아웃.
  //    방금 로그인한 쪽에도 같은 이벤트가 갈 수 있는데, sid 가 같으니 무시
  //  - 놓쳤더라도 다음 API 요청이 401 SESSION_REPLACED → lib/api.js 가 알림 → 로그아웃
  useEffect(() => {
    if (!token) return;
    const mySid = tokenSid(token);
    const onReplaced = (d) => {
      if (d?.sid && d.sid === mySid) return;
      replacedBy(token);
    };
    const onApiReplaced = () => replacedBy(token);
    socket.on('account:session-replaced', onReplaced);
    window.addEventListener('auth:session-replaced', onApiReplaced);
    return () => {
      socket.off('account:session-replaced', onReplaced);
      window.removeEventListener('auth:session-replaced', onApiReplaced);
    };
  }, [token, replacedBy]);

  // 다른 탭에서 로그아웃하면(직접 눌렀거나 동작 없음) 이 탭도 같이 로그아웃.
  // storage 이벤트는 "다른 탭"이 localStorage 를 바꿨을 때만 온다
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key !== TOKEN_KEY) return;
      // 같은 브라우저의 다른 탭에서 새로 로그인했으면 그 토큰을 같이 쓴다 (예전 토큰은 서버에서 무효가 되니까)
      if (e.newValue) {
        setToken(e.newValue);
        setUser(null); // 새 토큰으로 내 정보 다시 받기 (위 /auth/me effect)
        setLoading(true);
        return;
      }
      // 다른 탭이 이유가 있는 로그아웃을 했으면 같은 안내 (이유가 안 남아 있어도 1시간이 지났으면 동작 없음으로)
      const reason = sharedReason() ?? (isIdle() ? 'idle' : null);
      if (reason) {
        saveReason(reason);
        setLogoutNotice(REASON_MESSAGES[reason] ?? '');
      }
      setToken(null);
      setUser(null);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  return (
    <AuthContext.Provider value={{ token, user, loading, login, signup, logout, updateUser, logoutNotice }}>
      {children}
    </AuthContext.Provider>
  );
}
