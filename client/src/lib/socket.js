import { useSyncExternalStore } from 'react';

// 실시간 연결 (순수 WebSocket). 서버: Cloudflare Durable Object (worker/src/realtime/Realtime.js)
// Socket.IO 때와 같은 모양으로 쓰도록 만든 얇은 도우미 → 컴포넌트 코드는 그대로:
//   socket.auth = { token }; socket.connect(); socket.disconnect();
//   socket.on('message:new', fn) / socket.off(…)        서버가 보낸 이벤트 받기
//   socket.emit('room:leave', { roomId })                보내기 (연결 안 됐으면 버림)
//   socket.timeout(ms).emit('message:send', data, (err, res) => …)   응답(ack) 기다리기
//   socket.connected · socket.active · socket.id · socket.io.on('reconnect', fn)
//   이벤트 'connect' · 'disconnect' · 'connect_error'(err.message = 'unauthorized' | 'server_busy' …)
// 주고받는 글 모양은 Realtime.js 맨 위 설명 참고.

const PING_MS = 25_000; // 이만큼마다 'ping' → 서버가 'pong'
const DEAD_MS = 60_000; // 이만큼 아무것도 못 받으면 끊긴 것으로 보고 다시 연결

function wsUrl() {
  const { protocol, host } = window.location;
  return `${protocol === 'https:' ? 'wss' : 'ws'}://${host}/ws`;
}

class Emitter {
  constructor() {
    this.map = new Map();
  }
  on(event, fn) {
    if (!this.map.has(event)) this.map.set(event, new Set());
    this.map.get(event).add(fn);
    return this;
  }
  off(event, fn) {
    if (fn) this.map.get(event)?.delete(fn);
    else this.map.delete(event);
    return this;
  }
  fire(event, ...args) {
    for (const fn of [...(this.map.get(event) ?? [])]) {
      try {
        fn(...args);
      } catch (err) {
        console.error(err);
      }
    }
  }
}

class RealtimeSocket extends Emitter {
  constructor() {
    super();
    this.auth = {};
    this.connected = false;
    this.active = false; // 연결하려는 중이거나 연결됨 (disconnect() 하면 false)
    this.id = undefined;
    this.io = new Emitter(); // socket.io.on('reconnect', …)
    this.ws = null;
    this.acks = new Map();
    this.nextAck = 1;
    this.tries = 0;
    this.everConnected = false;
    this.timers = { retry: null, ping: null };
    this.lastSeen = 0;
  }

  connect() {
    if (this.ws && this.ws.readyState <= 1) return this; // 이미 연결 중·연결됨
    this.active = true;
    clearTimeout(this.timers.retry);
    let ws;
    try {
      ws = new WebSocket(wsUrl());
    } catch {
      this.scheduleRetry();
      return this;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.lastSeen = Date.now();
      ws.send(JSON.stringify({ t: 'auth', token: this.auth?.token ?? null }));
    };
    ws.onmessage = (e) => this.receive(ws, e.data);
    ws.onclose = () => this.closed(ws);
    return this;
  }

  disconnect() {
    this.active = false;
    clearTimeout(this.timers.retry);
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.close(1000, 'bye');
    }
    this.lost('io client disconnect');
    return this;
  }

  receive(ws, raw) {
    if (ws !== this.ws) return;
    this.lastSeen = Date.now();
    if (raw === 'pong') return;
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.t === 'hello') {
      const again = this.everConnected;
      this.connected = true;
      this.everConnected = true;
      this.id = msg.sid;
      this.tries = 0;
      this.startPing(ws);
      this.fire('connect');
      if (again) this.io.fire('reconnect');
    } else if (msg.t === 'event') {
      this.fire(msg.e, msg.d);
    } else if (msg.t === 'ack') {
      const done = this.acks.get(msg.id);
      if (done) done(null, msg.d);
    } else if (msg.t === 'connect_error') {
      // unauthorized 는 다시 연결해도 소용없으니 멈춘다 (화면이 로그아웃 처리)
      // session_replaced(다른 곳에서 새로 로그인)도 마찬가지
      if (msg.message === 'unauthorized' || msg.message === 'session_replaced') this.active = false;
      this.fire('connect_error', new Error(msg.message));
    }
  }

  closed(ws) {
    if (ws !== this.ws) return;
    this.ws = null;
    const was = this.connected;
    this.lost('transport close');
    if (!was && this.active && !this.everConnected) this.fire('connect_error', new Error('연결할 수 없어요'));
    if (this.active) this.scheduleRetry();
  }

  lost(reason) {
    clearInterval(this.timers.ping);
    // 기다리던 응답은 모두 실패로 끝낸다
    for (const done of this.acks.values()) done(new Error('disconnected'));
    this.acks.clear();
    if (this.connected) {
      this.connected = false;
      this.id = undefined;
      this.fire('disconnect', reason);
    }
  }

  // 다시 연결: 1초, 2초, 4초 … 최대 10초 (+ 조금씩 흩뜨려 모두가 한꺼번에 몰리지 않게)
  scheduleRetry() {
    clearTimeout(this.timers.retry);
    const wait = Math.min(10_000, 1000 * 2 ** this.tries) * (0.75 + Math.random() * 0.5);
    this.tries += 1;
    this.timers.retry = setTimeout(() => this.active && this.connect(), wait);
  }

  startPing(ws) {
    clearInterval(this.timers.ping);
    this.timers.ping = setInterval(() => {
      if (ws !== this.ws) return;
      if (Date.now() - this.lastSeen > DEAD_MS) return ws.close(); // 응답이 없으면 끊고 다시 연결
      try {
        ws.send('ping');
      } catch {
        // 닫히는 중
      }
    }, PING_MS);
  }

  // emit(event, data, ack?) — ack 를 주면 응답을 기다린다 (시간 제한 없음, 끊기면 실패)
  emit(event, data, ack, ms) {
    if (!this.connected || this.ws?.readyState !== 1) {
      if (typeof ack === 'function') ack(new Error('not connected'));
      return this;
    }
    const frame = { t: 'emit', e: event, d: data ?? {} };
    if (typeof ack === 'function') {
      const id = this.nextAck++;
      frame.id = id;
      let timer = null;
      const done = (err, res) => {
        clearTimeout(timer);
        this.acks.delete(id);
        ack(err, res);
      };
      if (ms) timer = setTimeout(() => done(new Error('timeout')), ms);
      this.acks.set(id, done);
    }
    this.ws.send(JSON.stringify(frame));
    return this;
  }

  // socket.timeout(ms).emit(event, data, (err, res) => …)
  timeout(ms) {
    return { emit: (event, data, ack) => this.emit(event, data, ack, ms) };
  }
}

// 앱 전체에서 소켓 하나만 쓴다. 로그인하면 AuthContext 가 connect()
export const socket = new RealtimeSocket();

// 연결 상태를 화면에 쓸 때: const connected = useSocketConnected();
function subscribe(onChange) {
  socket.on('connect', onChange);
  socket.on('disconnect', onChange);
  return () => {
    socket.off('connect', onChange);
    socket.off('disconnect', onChange);
  };
}

export function useSocketConnected() {
  return useSyncExternalStore(subscribe, () => socket.connected);
}

// 서버 응답(ack)을 기다리되 ms 안에 안 오면 실패로 끝낸다 (끊긴 순간 보내기 버튼이 멈춰 있지 않게)
export function emitAck(event, data, ms = 8000) {
  return new Promise((resolve) => {
    socket.timeout(ms).emit(event, data, (err, res) => {
      resolve(err ? { ok: false, message: '서버 응답이 없어요. 연결을 확인하고 다시 시도해 주세요.' } : (res ?? { ok: true }));
    });
  });
}
