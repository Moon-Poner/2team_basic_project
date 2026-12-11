import { getEnv, getStore } from '../../env.js';
import { getIo } from '../../realtime/io.js';
import { signToken, currentSessionId } from '../auth/auth.service.js';

// 봇 도구가 기존 기능을 "요청한 사람으로" 그대로 쓰는 곳.
// 같은 일을 새로 짜지 않고 기존 REST API·소켓 처리 코드를 부르므로
// 로그인 확인(requireAuth)·권한 확인·활동 기록·실시간 알림·입력 규칙이 화면에서 할 때와 똑같이 적용된다.

export class ToolError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// REST: 서버 안에서 /api 를 부른다 (네트워크로 나가지 않음). 로그인 표는 그 사람 것으로 만들어 이 호출에만 쓰고 버림
export async function apiAs(user, method, path, body) {
  const { default: worker } = await import('../../index.js'); // index.js → … → 봇 순환을 피하려고 부를 때 가져옴
  const store = getStore();
  const ctx = { waitUntil: (p) => store?.ctx?.waitUntil?.(p), passThroughOnException() {} };
  // 중복 로그인 확인(0015)에 걸리지 않게 그 사람의 지금 세션 값으로 만든다
  const headers = { Authorization: `Bearer ${await signToken(user, await currentSessionId(user.id))}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await worker.fetch(
    new Request(`https://teamtalk.internal/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    getEnv(),
    ctx,
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ToolError(data.message ?? `처리하지 못했어요. (${res.status})`, res.status);
  return data;
}

// 소켓 이벤트: 메시지 보내기·카드 공유·수정·삭제·반응은 REST 가 아니라 소켓 처리 코드(chat.handlers.js)에 있어서 그걸 그대로 부른다
export async function socketAs(user, event, data) {
  const { registerChatHandlers } = await import('../../realtime/chat.handlers.js');
  const handlers = new Map();
  registerChatHandlers(getIo(), { id: 'bot-tool', data: { user }, on: (e, fn) => handlers.set(e, fn), join() {}, leave() {}, inRoom: () => false });
  const handler = handlers.get(event);
  if (!handler) throw new ToolError('없는 기능이에요.');
  let result;
  await handler(data, (r) => {
    result = r;
  });
  if (!result?.ok) throw new ToolError(result?.message ?? '처리하지 못했어요.');
  return result;
}
