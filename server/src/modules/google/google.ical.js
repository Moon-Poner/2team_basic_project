import ical from 'node-ical';
import { pool } from '../../db.js';
import { config } from '../../config.js';
import { googleError } from './google.oauth.js';
import { lock, unlock } from './google.store.js';
import { badRequest, isDate, shiftDay } from './google.calendar.js';

// 구글 캘린더 "주소로 연결" (보기만). 구글 콘솔 설정 없이 쓰는 방법.
// 사용자가 구글 캘린더 설정의 "iCal 형식의 비공개 주소"를 붙여 넣으면, 서버가 그 주소에서 일정 파일(.ics)을 받아 읽는다.
// 일정 추가는 못 한다 (화면이 "Google 캘린더에 추가" 링크를 대신 보여 줌).

// 서버가 사용자가 준 주소로 직접 요청을 보내므로, 구글 캘린더 주소 모양만 받는다
// (아무 주소나 받으면 서버 안쪽 주소를 찔러 보는 공격에 쓰일 수 있다 — SSRF)
const FEED_PATH = /^\/calendar\/ical\/[^/]+\/(private-[0-9a-f]{16,64}|public)\/basic\.ics$/;
const MAX_BYTES = 5 * 1024 * 1024;
const CACHE_MS = 5 * 60 * 1000; // 같은 사람 파일은 5분 동안 다시 받지 않음

export function checkFeedUrl(value) {
  let u;
  try {
    u = new URL(String(value ?? '').trim());
  } catch {
    throw badRequest('주소 모양이 아니에요. 구글 캘린더 설정의 "iCal 형식의 비공개 주소"를 그대로 붙여 넣어 주세요.');
  }
  if (u.protocol !== 'https:' || u.hostname !== 'calendar.google.com' || u.port || u.username || u.password || u.search || u.hash || !FEED_PATH.test(u.pathname)) {
    throw badRequest('구글 캘린더의 iCal 주소만 넣을 수 있어요 (https://calendar.google.com/calendar/ical/…/basic.ics).');
  }
  return u.toString();
}

// 주소 → .ics 글자. 넘겨주기(redirect)는 따라가지 않고, 5MB 넘으면 멈춘다
async function download(url) {
  let res;
  try {
    res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { Accept: 'text/calendar' } });
  } catch {
    throw googleError(502, '구글 캘린더 주소에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.', 'google_unreachable');
  }
  if (res.status === 404 || res.status === 403 || res.status === 401) {
    throw googleError(400, '이 주소로 캘린더를 찾을 수 없어요. 구글에서 비공개 주소를 재설정했다면 새 주소를 넣어 주세요.', 'feed_not_found');
  }
  if (!res.ok) throw googleError(502, '구글 캘린더 주소에서 일정을 받지 못했어요.', 'google_failed');
  if (Number(res.headers.get('content-length')) > MAX_BYTES) throw googleError(502, '캘린더 파일이 너무 커요 (5MB 넘음).', 'feed_too_large');

  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw googleError(502, '캘린더 파일이 너무 커요 (5MB 넘음).', 'feed_too_large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.includes('BEGIN:VCALENDAR')) throw googleError(400, '캘린더 파일(.ics)이 아니에요. 주소를 다시 확인해 주세요.', 'feed_invalid');
  return text;
}

const cache = new Map(); // userId → { at, events(VEVENT 목록) }

async function loadEvents(userId, url) {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.events;
  const parsed = ical.sync.parseICS(await download(url));
  const events = Object.values(parsed).filter((c) => c.type === 'VEVENT');
  cache.set(userId, { at: Date.now(), events });
  return events;
}

// 날짜·시각 글자 (서버 컴퓨터 시간대와 상관없이 config 시간대 기준)
const fmt = () =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: config.google.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const split = (date) => {
  const [d, t] = fmt().format(date).split(' ');
  return { date: d, time: t };
};
// 종일 일정은 라이브러리가 "서버 시간대의 그날 0시"로 만들어 준다 → 서버 시간대 기준 날짜를 그대로 읽는다
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const str = (v) => String(typeof v === 'object' && v !== null ? (v.val ?? '') : (v ?? ''));

// VEVENT 하나 → from~to 안의 화면용 항목들 (반복 일정 펼치기, 빠진 날 제외, 바뀐 회차 반영)
function toItems(ev, from, to) {
  if (str(ev.status).toUpperCase() === 'CANCELLED' || !ev.start) return [];
  let instances;
  try {
    // 범위를 하루씩 넓게 잡아 펼친 뒤 날짜로 다시 거른다 (시간대 경계에 걸린 일정도 빠지지 않게)
    instances = ical.expandRecurringEvent(ev, {
      from: new Date(`${shiftDay(from, -1)}T00:00:00Z`),
      to: new Date(`${shiftDay(to, 2)}T00:00:00Z`),
      expandOngoing: true,
      maxIterations: 5000,
    });
  } catch {
    return []; // 반복 규칙이 망가진 일정 하나 때문에 전체가 실패하지 않게
  }
  const items = [];
  for (const inst of instances) {
    if (str(inst.event?.status).toUpperCase() === 'CANCELLED') continue;
    const base = {
      title: str(inst.summary).slice(0, 200) || '(제목 없음)',
      location: str(inst.event?.location).slice(0, 200) || null,
      link: null,
      fromTeamTalk: false,
    };
    const uid = str(ev.uid).slice(0, 120);
    if (inst.isFullDay) {
      const end = inst.end ? localDay(inst.end) : shiftDay(localDay(inst.start), 1);
      for (let d = localDay(inst.start); d < end && items.length < 200; d = shiftDay(d, 1)) {
        if (d >= from && d <= to) items.push({ ...base, id: `${uid}:${d}`, date: d, time: '종일', end: null, allDay: true });
      }
    } else {
      const s = split(inst.start);
      if (s.date < from || s.date > to) continue;
      const e = inst.end ? split(inst.end) : null;
      items.push({ ...base, id: `${uid}:${inst.start.toISOString()}`, date: s.date, time: s.time, end: e && e.date === s.date ? e.time : null, allDay: false });
    }
  }
  return items;
}

export async function getFeed(userId) {
  const [[row]] = await pool.query('SELECT url, connected_at AS connectedAt FROM calendar_feeds WHERE user_id = ?', [userId]);
  if (!row) return null;
  const url = unlock(row.url);
  return url ? { url, connectedAt: row.connectedAt } : null;
}

// 주소 저장: 한 번 받아 읽어 보고 되는 주소일 때만 저장
export async function saveFeed(userId, value) {
  const url = checkFeedUrl(value);
  const parsed = ical.sync.parseICS(await download(url));
  cache.set(userId, { at: Date.now(), events: Object.values(parsed).filter((c) => c.type === 'VEVENT') }); // 바로 다시 받지 않게
  await pool.query(
    'INSERT INTO calendar_feeds (user_id, url) VALUES (?, ?) ON DUPLICATE KEY UPDATE url = VALUES(url), connected_at = CURRENT_TIMESTAMP',
    [userId, lock(url)],
  );
}

export async function removeFeed(userId) {
  cache.delete(userId);
  await pool.query('DELETE FROM calendar_feeds WHERE user_id = ?', [userId]);
}

export async function listFeedEvents(userId, url, from, to) {
  if (!isDate(from) || !isDate(to)) throw badRequest('날짜는 YYYY-MM-DD 로 보내 주세요.');
  if (to < from) throw badRequest('끝 날짜가 시작 날짜보다 앞이에요.');
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 62) throw badRequest('한 번에 62일까지만 볼 수 있어요.');
  const events = await loadEvents(userId, url);
  return events.flatMap((ev) => toItems(ev, from, to)).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}
