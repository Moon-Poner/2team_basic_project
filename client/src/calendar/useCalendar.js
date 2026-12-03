import { useEffect, useState, useSyncExternalStore } from 'react';
import { api } from '../lib/api.js';
import { useAuth } from '../auth/useAuth.js';
import { socket } from '../lib/socket.js';

// TeamTalk 캘린더 일정 (서버 /api/calendar 에 저장)
//   useMyEvents(from, to)   → { events, error }   내 일정 + 같은 부서·전체에 공개된 남의 일정
//     events: [{ id, title, date, endDate, allDay, start, end, color, memo, visibility, owner: { id, nickname, department }, mine }]
//   createEvent / updateEvent / deleteEvent → 끝나면 목록을 다시 받는다

let version = 0;
const listeners = new Set();
const bump = () => {
  version += 1;
  listeners.forEach((fn) => fn());
};
// 실시간: 누가 나에게 보이는 일정을 바꾸면 서버가 calendar:changed 를 보낸다 → 목록 다시 받기
// 다시 연결됐을 때도 (끊긴 사이 바뀐 것을 놓치지 않게)
socket.on('calendar:changed', bump);
socket.io.on('reconnect', bump);

const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

function useLoad(path, pick) {
  const { token } = useAuth();
  const ver = useSyncExternalStore(subscribe, () => version);
  const [result, setResult] = useState({ path: '', data: null, error: null });
  useEffect(() => {
    if (!token) return undefined;
    let alive = true;
    api(path, { token })
      .then((d) => alive && setResult({ path, data: pick(d), error: null }))
      .catch((err) => alive && setResult({ path, data: null, error: err.message }));
    return () => {
      alive = false;
    };
  }, [path, pick, token, ver]); // pick 은 아래의 바뀌지 않는 함수만 넘긴다
  return result.path === path ? result : { data: null, error: null };
}

const pickEvents = (d) => d.events;

export function useMyEvents(from, to) {
  const r = useLoad(`/calendar/events?from=${from}&to=${to}`, pickEvents);
  return { events: r.data ?? [], error: r.error };
}

const change = async (fn) => {
  try {
    return await fn();
  } finally {
    bump();
  }
};
export const createEvent = (token, body) => change(() => api('/calendar/events', { method: 'POST', token, body }).then((d) => d.event));
export const updateEvent = (token, id, body) => change(() => api(`/calendar/events/${id}`, { method: 'PATCH', token, body }).then((d) => d.event));
export const deleteEvent = (token, id) => change(() => api(`/calendar/events/${id}`, { method: 'DELETE', token }));

// 여러 날 일정을 from~to 안의 날짜마다 하나씩 (달력 칸에 그리기용)
export function spreadByDay(events, from, to) {
  const out = [];
  for (const e of events) {
    let d = e.date < from ? from : e.date;
    const last = e.endDate > to ? to : e.endDate;
    for (let i = 0; d <= last && i < 62; i += 1) {
      out.push({ ...e, day: d });
      d = nextDay(d);
    }
  }
  return out;
}
export function nextDay(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}
