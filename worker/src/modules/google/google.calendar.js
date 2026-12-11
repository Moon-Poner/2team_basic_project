import { config } from '../../env.js';
import { googleError, reconnectError } from './google.oauth.js';
import { accessTokenFor, forgetAccessToken } from './google.store.js';

// 구글 캘린더 API (REST) 로 내 기본 캘린더(primary)의 일정을 읽고 추가한다.
// 문서: https://developers.google.com/calendar/api/v3/reference/events

const EVENTS_URL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export const badRequest = (message) => googleError(400, message, 'bad_request');

// 'YYYY-MM-DD' 가 진짜 있는 날짜인지 (2026-02-30 같은 값 거르기)
export function isDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
export function shiftDay(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

// 그 날 그 시간대의 UTC 차이 ("+09:00"). 구글은 timeMin 에 시간대가 붙은 시각을 원한다
function offsetOf(date) {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: config.google.timeZone, timeZoneName: 'longOffset' })
    .formatToParts(new Date(`${date}T12:00:00Z`))
    .find((p) => p.type === 'timeZoneName').value; // "GMT+09:00" (UTC 면 "GMT")
  return name === 'GMT' ? '+00:00' : name.slice(3);
}

// 구글 API 호출. 401(출입증 만료)이면 새로 받아 한 번 더, 권한이 모자라면 다시 연결 안내
async function callGoogle(userId, url, init = {}, retried = false) {
  const token = await accessTokenFor(userId);
  let res;
  try {
    res = await fetch(url, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw googleError(502, '구글 캘린더에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.', 'google_unreachable');
  }
  if (res.status === 401 && !retried) {
    forgetAccessToken(userId);
    return callGoogle(userId, url, init, true);
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 || res.status === 403) {
    // 허락 화면에서 캘린더 권한 체크를 빼고 허락했거나, 나중에 구글 계정에서 권한을 줄인 경우
    if (res.status === 403 && data.error?.errors?.[0]?.reason?.includes('RateLimit')) {
      throw googleError(429, '구글 캘린더 요청이 너무 많아요. 잠시 뒤 다시 시도해 주세요.', 'google_rate_limit');
    }
    throw reconnectError();
  }
  if (!res.ok) throw googleError(502, '구글 캘린더가 요청을 처리하지 못했어요.', 'google_failed');
  return data;
}

// 구글 일정 하나 → 화면용 항목들. 여러 날 종일 일정은 날마다 하나씩 (from~to 안의 날만)
function toItems(ev, from, to) {
  if (ev.status === 'cancelled') return [];
  const base = {
    title: String(ev.summary || '(제목 없음)').slice(0, 200),
    location: ev.location ? String(ev.location).slice(0, 200) : null,
    // 구글 캘린더에서 열기. https 주소만 (javascript: 같은 주소가 화면 링크로 들어가지 않게)
    link: typeof ev.htmlLink === 'string' && ev.htmlLink.startsWith('https://') ? ev.htmlLink : null,
    fromTeamTalk: ev.extendedProperties?.private?.teamtalk === '1',
  };
  if (ev.start?.date) {
    const end = ev.end?.date ?? shiftDay(ev.start.date, 1); // 구글 종일 일정의 end 는 "다음 날" (그날은 빼고)
    // 여러 날 일정: 날짜마다 한 줄씩 주되, 달력에서 한 막대로 이어 그리게 시작 · 끝(포함)을 같이 줌
    const last = shiftDay(end, -1);
    const span = last > ev.start.date ? { spanKey: ev.id, spanStart: ev.start.date, spanEnd: last } : {};
    const items = [];
    for (let d = ev.start.date; d < end && items.length < 62; d = shiftDay(d, 1)) {
      if (d >= from && d <= to) items.push({ ...base, ...span, id: `${ev.id}:${d}`, date: d, time: '종일', end: null, allDay: true });
    }
    return items;
  }
  const start = ev.start?.dateTime;
  if (!start) return [];
  // timeZone 을 넘겨서 받았으므로 "2026-12-03T10:00:00+09:00" 처럼 우리 시간대 글자로 온다
  const day = start.slice(0, 10);
  const endAt = ev.end?.dateTime ?? '';
  // 끝나는 날 (다음 날 00:00 에 끝나면 그 전날까지)
  const lastDay = endAt && endAt.slice(11, 16) === '00:00' ? shiftDay(endAt.slice(0, 10), -1) : endAt.slice(0, 10);
  if (!lastDay || lastDay <= day) {
    return day >= from && day <= to ? [{ ...base, id: ev.id, date: day, time: start.slice(11, 16), end: endAt.slice(11, 16) || null, allDay: false }] : [];
  }
  // 여러 날 시각 일정 (12/15 09:00 ~ 12/17 18:00): 날마다 하나씩, 첫날만 시작 시각 · 나머지는 종일처럼. 달력은 spanKey 로 한 막대
  const span = { spanKey: ev.id, spanStart: day, spanEnd: lastDay };
  const items = [];
  for (let d = day; d <= lastDay && items.length < 62; d = shiftDay(d, 1)) {
    if (d >= from && d <= to) items.push({ ...base, ...span, id: `${ev.id}:${d}`, date: d, time: d === day ? start.slice(11, 16) : '종일', end: null, allDay: false });
  }
  return items;
}

// from~to (YYYY-MM-DD, 둘 다 포함) 사이의 내 일정
export async function listEvents(userId, from, to) {
  if (!isDate(from) || !isDate(to)) throw badRequest('날짜는 YYYY-MM-DD 로 보내 주세요.');
  if (to < from) throw badRequest('끝 날짜가 시작 날짜보다 앞이에요.');
  if (daysBetween(from, to) > 62) throw badRequest('한 번에 62일까지만 볼 수 있어요.');

  const items = [];
  let pageToken;
  for (let page = 0; page < 4; page += 1) {
    const params = new URLSearchParams({
      timeMin: `${from}T00:00:00${offsetOf(from)}`,
      timeMax: `${shiftDay(to, 1)}T00:00:00${offsetOf(shiftDay(to, 1))}`,
      singleEvents: 'true', // 반복 일정을 하나하나 펼쳐서
      orderBy: 'startTime',
      maxResults: '250',
      timeZone: config.google.timeZone,
      ...(pageToken ? { pageToken } : {}),
    });
    const data = await callGoogle(userId, `${EVENTS_URL}?${params}`);
    for (const ev of data.items ?? []) items.push(...toItems(ev, from, to));
    pageToken = data.nextPageToken;
    if (!pageToken) break;
  }
  return items;
}

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// 일정 추가. { title, date, allDay, endDate(포함, 시각 일정도 여러 날 가능), start·end('HH:MM'), location, description }
export async function createEvent(userId, input) {
  const title = text(input?.title, 100);
  if (!title) throw badRequest('일정 제목을 적어 주세요.');
  if (!isDate(input.date)) throw badRequest('날짜는 YYYY-MM-DD 로 보내 주세요.');
  const tz = config.google.timeZone;

  let start;
  let end;
  if (input.allDay) {
    const last = input.endDate ?? input.date;
    if (!isDate(last) || last < input.date) throw badRequest('끝나는 날이 시작하는 날보다 앞이에요.');
    if (daysBetween(input.date, last) > 31) throw badRequest('종일 일정은 31일까지만 넣을 수 있어요.');
    start = { date: input.date };
    end = { date: shiftDay(last, 1) };
  } else {
    if (!TIME_RE.test(input.start ?? '') || !TIME_RE.test(input.end ?? '')) throw badRequest('시각은 HH:MM 으로 보내 주세요.');
    const last = input.endDate ?? input.date;
    if (!isDate(last) || last < input.date) throw badRequest('끝나는 날이 시작하는 날보다 앞이에요.');
    if (daysBetween(input.date, last) > 31) throw badRequest('일정은 31일까지만 넣을 수 있어요.');
    if (last === input.date && input.end <= input.start) throw badRequest('끝나는 시각이 시작보다 늦어야 해요.');
    start = { dateTime: `${input.date}T${input.start}:00`, timeZone: tz };
    end = { dateTime: `${last}T${input.end}:00`, timeZone: tz };
  }

  const description = [text(input.description, 500), '— TAVO 에서 추가한 일정'].filter(Boolean).join('\n\n');
  const ev = await callGoogle(userId, `${EVENTS_URL}?${new URLSearchParams({ timeZone: tz })}`, {
    method: 'POST',
    body: JSON.stringify({
      summary: title,
      ...(text(input.location, 100) ? { location: text(input.location, 100) } : {}),
      description,
      start,
      end,
      extendedProperties: { private: { teamtalk: '1' } }, // TeamTalk 이 넣은 일정 표시
    }),
  });
  return toItems(ev, input.date, input.allDay ? input.endDate ?? input.date : input.date)[0] ?? null;
}
