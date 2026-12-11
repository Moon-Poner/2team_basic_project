// 구글 캘린더 "주소로 연결"(iCal) 해석 — 브라우저에서.
// 서버(Cloudflare Worker)는 CPU 10ms 한도가 있어서 .ics 파일을 받아 넘겨주기만 하고, 반복 일정 펼치기 같은 계산은 여기서 한다.
// 결과 모양은 구글 계정 연결(oauth) 때 서버가 주는 것과 같다:
//   { id, date: 'YYYY-MM-DD', time: 'HH:MM' | '종일', end: 'HH:MM' | null, allDay, title, location, link: null, fromTeamTalk: false }
import { api } from '../lib/api.js';

const TIME_ZONE = 'Asia/Seoul';
const CACHE_MS = 5 * 60 * 1000; // 같은 파일은 5분 동안 다시 받지 않음
let cache = { token: null, at: 0, text: null };

export function shiftDay(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

async function loadText(token, feedPath) {
  if (cache.token === token && cache.text && Date.now() - cache.at < CACHE_MS) return cache.text;
  const res = await fetch(feedPath, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    let data = {};
    try {
      data = await res.json();
    } catch {
      // JSON 이 아님
    }
    throw Object.assign(new Error(data.message ?? `구글 캘린더를 받지 못했어요 (${res.status})`), { status: res.status, code: data.code });
  }
  const text = await res.text();
  cache = { token, at: Date.now(), text };
  return text;
}

export function forgetFeed() {
  cache = { token: null, at: 0, text: null };
}

const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const split = (date) => {
  const [d, t] = fmt.format(date).split(' ');
  return { date: d, time: t };
};
const str = (v, max) => String(v ?? '').slice(0, max);

// .ics 글자 → from~to(둘 다 포함) 안의 항목들
export function parseFeed(ICAL, text, from, to) {
  const root = new ICAL.Component(ICAL.parse(text));
  for (const tz of root.getAllSubcomponents('vtimezone')) ICAL.TimezoneService.register(tz);
  // 범위를 하루씩 넓게 잡아 펼친 뒤 날짜로 다시 거른다 (시간대 경계에 걸린 일정도 빠지지 않게)
  const lo = new Date(`${shiftDay(from, -1)}T00:00:00Z`);
  const hi = new Date(`${shiftDay(to, 2)}T00:00:00Z`);
  const items = [];

  const push = (start, end, item) => {
    const status = String(item.component.getFirstPropertyValue('status') ?? '').toUpperCase();
    if (status === 'CANCELLED') return;
    const base = { title: str(item.summary, 200) || '(제목 없음)', location: str(item.location, 200) || null, link: null, fromTeamTalk: false };
    const uid = str(item.uid, 120);
    if (start.isDate) {
      const first = start.toString().slice(0, 10);
      const last = end ? end.toString().slice(0, 10) : shiftDay(first, 1); // 종일 일정의 끝은 "다음 날" (그날은 빼고)
      // 여러 날 일정: 달력에서 한 막대로 이어 그리게 시작 · 끝(포함)을 같이 줌 (서버 google.calendar.js 와 같은 모양)
      const lastIn = shiftDay(last, -1);
      const span = lastIn > first ? { spanKey: `${uid}:${first}`, spanStart: first, spanEnd: lastIn } : {};
      for (let d = first, n = 0; d < last && n < 400; d = shiftDay(d, 1), n += 1) {
        if (d >= from && d <= to) items.push({ ...base, ...span, id: `${uid}:${d}`, date: d, time: '종일', end: null, allDay: true });
      }
      return;
    }
    const s = split(start.toJSDate());
    const e = end ? split(end.toJSDate()) : null;
    const id = `${uid}:${start.toJSDate().toISOString()}`;
    // 끝나는 날 (다음 날 00:00 에 끝나면 그 전날까지)
    const lastDay = e ? (e.time === '00:00' ? shiftDay(e.date, -1) : e.date) : s.date;
    if (lastDay <= s.date) {
      if (s.date >= from && s.date <= to) items.push({ ...base, id, date: s.date, time: s.time, end: e && e.date === s.date ? e.time : null, allDay: false });
      return;
    }
    // 여러 날 시각 일정: 날마다 하나씩, 첫날만 시작 시각 · 나머지는 종일처럼 (서버 google.calendar.js 와 같은 모양)
    const span = { spanKey: id, spanStart: s.date, spanEnd: lastDay };
    for (let d = s.date, n = 0; d <= lastDay && n < 62; d = shiftDay(d, 1), n += 1) {
      if (d >= from && d <= to) items.push({ ...base, ...span, id: `${id}:${d}`, date: d, time: d === s.date ? s.time : '종일', end: null, allDay: false });
    }
  };

  // 반복 일정의 "바뀐 회차"(RECURRENCE-ID)는 원래 일정에 붙인다
  const events = root.getAllSubcomponents('vevent').map((v) => new ICAL.Event(v));
  const masters = new Map();
  for (const ev of events) if (!ev.isRecurrenceException()) masters.set(ev.uid, ev);
  for (const ev of events) {
    if (!ev.isRecurrenceException()) continue;
    const master = masters.get(ev.uid);
    if (master) master.relateException(ev);
    // 원래 날짜는 범위 밖인데 옮긴 날짜가 범위 안이면 펼치기에 안 잡히므로 따로 넣는다
    const orig = ev.recurrenceId?.toJSDate();
    if (!master || !orig || orig < lo || orig > hi) push(ev.startDate, ev.endDate, ev);
  }

  for (const ev of masters.values()) {
    try {
      if (!ev.isRecurring()) {
        push(ev.startDate, ev.endDate, ev);
        continue;
      }
      const it = ev.iterator();
      for (let next = it.next(), n = 0; next && n < 20000; next = it.next(), n += 1) {
        if (next.toJSDate() > hi) break;
        const occ = ev.getOccurrenceDetails(next);
        if (occ.endDate && occ.endDate.toJSDate() < lo) continue;
        const orig = occ.recurrenceId?.toJSDate();
        if (occ.item !== ev && orig && (orig < lo || orig > hi)) continue; // 위에서 이미 넣음
        push(occ.startDate, occ.endDate, occ.item);
      }
    } catch {
      // 반복 규칙이 망가진 일정 하나 때문에 전체가 실패하지 않게
    }
  }
  return items.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

// 주소 연결 일정 받기: 서버에서 .ics → 여기서 해석 (ical.js 는 쓸 때만 불러옴)
export async function listFeedEvents(token, feedPath, from, to) {
  const [text, { default: ICAL }] = await Promise.all([loadText(token, feedPath), import('ical.js')]);
  return parseFeed(ICAL, text, from, to);
}

// 화면 쪽 api() 와 같은 모양으로 쓰려고 (주소 연결이면 서버가 feed 주소만 줌)
export async function googleEvents(token, from, to) {
  const d = await api(`/google/events?from=${from}&to=${to}`, { token });
  if (d.mode === 'ical' && d.feed) return { mode: 'ical', events: await listFeedEvents(token, d.feed, from, to) };
  return d;
}
