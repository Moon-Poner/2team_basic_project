import { DurableObject } from 'cloudflare:workers';
import { runWith } from '../env.js';
import { verifyToken, findUserById, findAuthUser, sessionMatches } from '../modules/auth/auth.service.js';
import { randomHex } from '../lib/crypto.js';
import { registerChatHandlers } from './chat.handlers.js';
import { getIo } from './io.js';
import { usageToday } from '../modules/bot/budget.js';

// ── 실시간 서버 (Socket.IO 대신 순수 WebSocket + Durable Object) ──
// 접속한 모든 탭의 WebSocket 을 이 객체 하나가 받는다. 이벤트 이름·모양은 Socket.IO 때와 같다 (docs/소켓-이벤트.md)
//
// 주고받는 글 (JSON 한 줄)
//   화면 → 서버  { t: 'auth', token }                       연결 직후 로그인 표
//                { t: 'emit', e: '이벤트', d: 데이터, id? }  id 가 있으면 응답(ack)을 기다리는 것
//   서버 → 화면  { t: 'hello', sid }                         로그인 확인 끝 (= Socket.IO 의 connect)
//                { t: 'event', e, d }                        서버가 보낸 이벤트
//                { t: 'ack', id, d }                         응답
//                { t: 'connect_error', message }             'unauthorized'(로그아웃) / 'server_busy'(잠시 뒤 다시)
//   'ping' → 'pong' 은 객체를 깨우지 않고 Cloudflare 가 바로 답한다 (연결 살아 있는지 확인용)
//
// Hibernation: 할 일이 없으면 객체가 잠들어도 연결은 유지된다. 그래서 소켓마다 필요한 값
// (누구인지 userId, 보고 있는 방 rooms, 소켓 id)은 serializeAttachment 로 소켓에 붙여 둔다 (2KB 까지)
// 사람 정보를 기억해 두는 시간 (위 userCache 설명)
const USER_CACHE_MS = 30_000;

export class Realtime extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    // 이벤트마다 DB 에서 사람 정보를 다시 읽던 것을 잠깐 기억해 둔다 (userId → { user, at }).
    // 배포 환경은 DB 왕복이 느려서, 메시지 하나 보낼 때마다 한 번씩 더 기다리는 게 체감 지연이 됐다.
    // - USER_CACHE_MS 가 지나면 다시 읽는다 (지워진 계정은 늦어도 그 시간 안에 끊김)
    // - 프로필이 바뀌면 user:updated 를 이 객체가 뿌리므로 그때 바로 지운다 (broadcast 참고)
    // - 객체가 잠들었다 깨면(Hibernation) 메모리가 비므로 그냥 다시 읽는다
    this.userCache = new Map();
  }

  // 사람 정보 (짧게 기억해 둔 것이 있으면 그것, 없거나 오래됐으면 DB 에서)
  async cachedUser(userId) {
    const hit = this.userCache.get(userId);
    if (hit && Date.now() - hit.at < USER_CACHE_MS) return hit.user;
    const user = await findUserById(userId);
    if (user) this.userCache.set(userId, { user, at: Date.now() });
    else this.userCache.delete(userId);
    return user;
  }

  // 같은 요청 안에서 getEnv()·getIo() 가 이 객체를 쓰게
  run(fn) {
    return runWith({ env: this.env, ctx: this.ctx, realtime: this }, fn);
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket only', { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ sid: randomHex(8), userId: null, rooms: [], at: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    let msg;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    } catch {
      return;
    }
    return this.run(async () => {
      const att = ws.deserializeAttachment() ?? {};
      if (msg?.t === 'auth') return this.authenticate(ws, att, msg.token);
      if (msg?.t !== 'emit' || typeof msg.e !== 'string') return;
      if (!att.userId) return this.fail(ws, 'unauthorized');
      await this.dispatch(ws, att, msg);
    });
  }

  async authenticate(ws, att, token) {
    let claims;
    try {
      claims = await verifyToken(token);
    } catch {
      return this.fail(ws, 'unauthorized');
    }
    try {
      const found = await findAuthUser(claims.userId);
      if (!found) return this.fail(ws, 'unauthorized');
      // 중복 로그인 (0015): 다른 곳에서 새로 로그인해서 무효가 된 토큰이면 거절 → 화면이 "다른 곳에서 로그인" 안내 후 로그아웃
      if (!sessionMatches(found.sessionId, claims.sid)) return this.fail(ws, 'session_replaced');
      const { user } = found;
      // tokenSid: 이 소켓이 어느 로그인(세션)으로 붙었는지 → 새 로그인 때 예전 세션 소켓만 골라 끊는다 (broadcast 참고)
      ws.serializeAttachment({ ...att, userId: user.id, tokenSid: claims.sid, rooms: [] });
      send(ws, { t: 'hello', sid: att.sid, message: `${user.nickname}님 소켓 연결 성공` });
    } catch (err) {
      console.error('[realtime] 로그인 확인 실패', err);
      this.fail(ws, 'server_busy');
    }
  }

  fail(ws, message) {
    send(ws, { t: 'connect_error', message });
    try {
      ws.close(message === 'unauthorized' || message === 'session_replaced' ? 4001 : 1011, message);
    } catch {
      // 이미 닫힘
    }
  }

  // 화면이 보낸 이벤트 하나 처리. 핸들러 코드는 Socket.IO 때 모양 그대로 (socket.on / socket.join / ack)
  async dispatch(ws, att, msg) {
    const user = await this.cachedUser(att.userId); // 이름·부서 변경은 user:updated 때 바로 반영, 지워진 계정은 USER_CACHE_MS 안에 끊음
    if (!user) return this.fail(ws, 'unauthorized');

    const handlers = new Map();
    const socket = {
      id: att.sid,
      data: { user },
      on: (event, fn) => handlers.set(event, fn),
      join: (room) => this.updateRooms(ws, (rooms) => [...new Set([...rooms, roomNumber(room)])]),
      leave: (room) => this.updateRooms(ws, (rooms) => rooms.filter((r) => r !== roomNumber(room))),
      // 이 탭이 지금 그 방 수신 중인지 (room:join 으로 참여 확인을 마친 방). 입력 중 표시처럼 DB 를 안 보는 이벤트용
      inRoom: (room) => (att.rooms ?? []).includes(roomNumber(room)),
    };
    registerChatHandlers(getIo(), socket);

    const handler = handlers.get(msg.e);
    const ack = msg.id != null ? (data) => send(ws, { t: 'ack', id: msg.id, d: data }) : undefined;
    if (!handler) return ack?.({ ok: false, message: '없는 이벤트예요.' });
    await handler(msg.d ?? {}, ack);
  }

  updateRooms(ws, change) {
    const att = ws.deserializeAttachment() ?? {};
    // 한 탭이 동시에 보고 있는 방은 많지 않지만, 2KB 제한을 넘지 않게 최근 100개까지만
    ws.serializeAttachment({ ...att, rooms: change(att.rooms ?? []).slice(-100) });
  }

  async webSocketClose(ws, code, reason) {
    try {
      ws.close(code, reason);
    } catch {
      // 이미 닫힘
    }
  }

  async webSocketError(ws, err) {
    console.error('[realtime] 소켓 오류', err);
  }

  // ── Worker(API) 에서 RPC 로 부르는 것 ──

  // targets: 'all' 또는 ['user:3', 'room:5', …]
  broadcast(targets, event, data) {
    if (event === 'user:updated' && data?.id) this.userCache.delete(data.id); // 프로필이 바뀐 사람은 다음 이벤트 때 새로 읽기
    const frame = JSON.stringify({ t: 'event', e: event, d: data });
    const all = targets === 'all';
    const users = new Set();
    const rooms = new Set();
    if (!all) {
      for (const t of targets) {
        const [kind, n] = String(t).split(':');
        if (kind === 'user') users.add(Number(n));
        else if (kind === 'room') rooms.add(Number(n));
      }
    }
    // 중복 로그인 (0015): 새로 로그인하면 그 사람에게 account:session-replaced { sid } 가 온다.
    // 예전 세션(tokenSid 가 다른) 소켓은 이벤트를 보낸 뒤 끊는다 → 화면이 무시하더라도 더는 실시간 메시지를 못 받게.
    // 방금 로그인한 세션의 소켓(tokenSid 같음)은 그대로
    const replacedSid = event === 'account:session-replaced' ? data?.sid : null;
    let sent = 0;
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment();
      if (!att?.userId) continue; // 로그인 확인 전 소켓에는 보내지 않음
      if (replacedSid) {
        if (users.has(att.userId) && att.tokenSid !== replacedSid) {
          send(ws, { t: 'event', e: event, d: data });
          this.fail(ws, 'session_replaced');
          sent += 1;
        }
        continue;
      }
      if (all || users.has(att.userId) || att.rooms?.some((r) => rooms.has(r))) {
        try {
          ws.send(frame);
          sent += 1;
        } catch {
          // 닫히는 중인 소켓
        }
      }
    }
    return sent;
  }

  // 그 사람의 모든 탭을 방 수신에서 뺀다
  leaveRoom(userId, roomId) {
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment();
      if (att?.userId === userId && att.rooms?.includes(roomId)) {
        ws.serializeAttachment({ ...att, rooms: att.rooms.filter((r) => r !== roomId) });
      }
    }
  }

  onlineUserIds() {
    return [...new Set(this.ctx.getWebSockets().map((ws) => ws.deserializeAttachment()?.userId).filter(Boolean))];
  }

  // 봇 AI 오늘 사용량 (뉴런). 기록이 이 객체의 저장소에 있어서 API(GET /api/bot/status)가 RPC 로 물어봄
  aiUsage() {
    return this.run(() => usageToday());
  }

  // 지금 접속 수 (상태 화면·시험용)
  stats() {
    const sockets = this.ctx.getWebSockets().map((ws) => ws.deserializeAttachment());
    return { sockets: sockets.length, users: new Set(sockets.map((a) => a?.userId).filter(Boolean)).size };
  }
}

const roomNumber = (room) => Number(String(room).replace('room:', ''));

function send(ws, obj) {
  try {
    ws.send(JSON.stringify(obj));
  } catch {
    // 닫히는 중
  }
}
