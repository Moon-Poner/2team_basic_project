import { useEffect, useMemo, useState } from 'react';
import Skeleton from '../components/common/Skeleton.jsx';
import { Link, useSearchParams } from 'react-router-dom';
import GoogleConnect from '../google/GoogleConnect.jsx';
import { useGoogleEvents, CONNECT_RESULT } from '../google/googleCalendar.js';
import EventDialog from '../calendar/EventDialog.jsx';
import DayDialog from '../calendar/DayDialog.jsx';
import { useHolidays } from '../calendar/holidays.js';
import KindFilter from '../calendar/KindFilter.jsx';
import EventDetail from '../calendar/EventDetail.jsx';
import Icon from '../calendar/Icon.jsx';
import { useMyEvents, spreadByDay } from '../calendar/useCalendar.js';
import { useNoticeEvents } from '../notices/noticeStore.js';
import { colorHex, visibilityLabel, sharedLabel } from '../calendar/calendarOptions.js';
import UpcomingPager from '../calendar/UpcomingPager.jsx';
import When from '../calendar/When.jsx';
import { dayTitle } from '../calendar/dates.js';
import CalendarGuide from '../calendar/CalendarGuide.jsx';
import MonthPicker from '../calendar/MonthPicker.jsx';
import RangePicker from '../calendar/RangePicker.jsx';
import { useRangeEvents, rangeText } from '../calendar/useRangeEvents.js';
import { useDemo, todayKey, dateLabel, shiftDay, EVENT_KINDS } from './demoData.js';
import { useMyMeetings } from '../meetings/meetingStore.js';
import { useDueDocs } from '../documents/docStore.js';

// 업무 메뉴 화면: 캘린더(실제) · 요청(공문, 아직 시연 데이터)
// 공지 → notices/, 회의실 → meetings/, 주간보고 → reports/, 결재 → ApprovalPage (모두 실제 저장)
// rooms: 내가 참여한 채널 (카드를 보낼 수 있는 곳), toast: 아래쪽 짧은 안내


// 화면 위쪽 제목 줄 (시연 표시 포함)
export function PageHead({ icon, title, sub, children, proto = true }) {
  return (
    <header className="tt-page-head">
      <div>
        <h1>
          {icon && `${icon} `}
          {title} {proto && <span className="tt-proto">시연</span>}
        </h1>
        {sub && <p className="muted">{sub}</p>}
      </div>
      <div className="tt-head-actions">{children}</div>
    </header>
  );
}

// ── 공지 → notices/NoticePage.jsx (실제 저장) ──

// 결재 · 휴가 → ApprovalPage.jsx (전자결재)

// 회의실 예약 → meetings/MeetingPage.jsx (실제 저장)

// ── 캘린더 (월) ──
// 내 일정은 서버에 저장(실제, 나만·부서·전체 공개), Google 일정은 연결하면 실제 내 구글 캘린더에서,
// 공지는 일시가 있는 실제 공지 (내가 대상·내가 쓴 것, 누르면 공지 화면),
// 회의는 내가 예약했거나 초대받은 실제 회의실 예약 (누르면 회의실 화면), 휴가 등 나머지는 아직 시연 데이터
const toNoticeItem = (n) => ({
  id: `n${n.id}`,
  date: n.eventDate,
  time: n.eventStart ?? '종일',
  end: n.eventEnd,
  title: `${n.must ? '[필독] ' : ''}${n.title}`,
  kind: 'notice',
  to: `/w/notice?id=${n.id}`,
  notice: n,
});
// 회의실 예약 (내 예약 · 초대받음)
const toMeetingItem = (b) => ({
  id: `r${b.id}`,
  date: b.date,
  time: b.start,
  end: b.end,
  title: `${b.title} (${b.room.name})`,
  kind: 'meeting',
  who: b.owner.nickname,
  to: `/w/meeting?id=${b.id}`,
  booking: b,
});
// 공문 회신 기한 (내 담당 · 내 부서 담당 · 내가 등록한 것, 처리 안 끝난 것)
const toDocItem = (d) => ({ id: `d${d.id}`, date: d.dueDate, time: '종일', title: `[회신 기한] ${d.title}`, kind: 'document', to: `/w/request?id=${d.id}`, doc: d });
const toGoogleItem = (e) => ({
  id: `g${e.id}`,
  date: e.date,
  time: e.time,
  end: e.end,
  title: e.title,
  kind: 'google',
  link: e.link,
  location: e.location,
  ...(e.spanKey ? { spanKey: `g${e.spanKey}`, spanStart: e.spanStart, spanEnd: e.spanEnd } : {}),
});
// 캘린더 일정: 내 것(mine, 누르면 수정) / 남이 부서·전체에 공개한 것(shared, 보기만, 이름 표시)
// 여러 날 시각 일정(12/15 09:00 ~ 12/17 18:00)은 시작하는 날만 시작 시각, 이어지는 날은 종일처럼. 끝 시각은 같은 날일 때만 옆에 보여 줌
const toMineItem = (e) => ({
  id: `m${e.id}:${e.day}`,
  date: e.day,
  time: e.allDay || e.day !== e.date ? '종일' : e.start,
  ...(e.endDate && e.endDate > e.date && !e.allDay ? { end: '' } : {}),
  title: e.mine ? e.title : `${e.owner.nickname} · ${e.title}`,
  kind: e.mine ? 'mine' : 'shared',
  color: colorHex(e.color),
  event: e,
  ...(e.endDate && e.endDate > e.date ? { spanKey: `m${e.id}`, spanStart: e.date, spanEnd: e.endDate } : {}),
});
// 여러 날 일정(spanKey · spanStart · spanEnd 가 있음)은 달력에서 날짜마다 따로가 아니라 한 막대로 이어 그린다 (12/09 강사님 피드백)
const isSpan = (e) => Boolean(e.spanKey);
const MAX_CHIPS = 4; // 달력 한 칸에 보이는 일정 줄 수 (넘치면 +N)
const itemColor = (e) => e.color ?? EVENT_KINDS[e.kind].color;
const toHolidayItem = ([date, name]) => ({ id: `h${date}`, date, time: '종일', title: name, kind: 'holiday' });

// 일정 색: 기본은 파스텔(연한 바탕 + 진한 글씨), '진하게'는 예전처럼 진한 바탕 + 흰 글씨. 이 브라우저에 기억 (보일 일정 말풍선에서 고름)
const TONE_KEY = 'teamtalk.calTone';
const readTone = () => {
  try {
    return localStorage.getItem(TONE_KEY) === 'vivid' ? 'vivid' : 'pastel';
  } catch {
    return 'pastel';
  }
};
const saveTone = (tone) => {
  try {
    localStorage.setItem(TONE_KEY, tone);
  } catch {
    // 저장 못 해도 이번에는 바뀜
  }
};

// 일정 추가(+) 왼쪽 버튼의 말풍선에서 종류별로 보이기·숨기기 (이 브라우저에 기억, 저장소가 막혀 있으면 이번만)
const HIDDEN_KEY = 'teamtalk.calHidden';
const readHidden = () => {
  try {
    return new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]'));
  } catch {
    return new Set();
  }
};
const saveHidden = (set) => {
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...set]));
  } catch {
    // 저장 못 해도 이번에는 적용됨
  }
};

// ── 일정 검색: 머리줄 검색칸 → 오른쪽 칸이 검색 결과로 (처음엔 오늘부터 3개월, 기간 칩을 누르면 최대 1년) ──
// 달력에서는 검색어에 맞는 일정만 진하게, 나머지는 흐리게 (2026-12-09 위치 개편)
// 띄어쓰기·대소문자는 무시하고 제목(남의 일정은 이름 포함)·예약자·장소에 들어 있으면 찾는다.
// 여러 단어를 넣으면 모두 들어간 것만 ("한지호 반차"). 아래 묶음 단어는 넓혀서 찾는다:
//   "휴가" → 휴가 종류 일정 + 제목에 연차·반차·병가 등이 있는 일정, "회의"·"미팅" → 회의 종류 + 회의·미팅이 들어간 일정
const SEARCH_GROUPS = [
  { keys: ['휴가'], kinds: ['vacation'], words: ['휴가', '연차', '반차', '병가', '경조사', '월차', '휴무', '공가'] },
  { keys: ['회의', '미팅', 'meeting'], kinds: ['meeting'], words: ['회의', '미팅', 'meeting'] },
];
const SEARCH_DAYS = 90; // 처음 기간: 오늘 ~ 90일 뒤
const SEARCH_MAX_DAYS = 366; // 고를 수 있는 가장 긴 기간 (서버에서는 62일씩 나눠 받음)
const normText = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, '');
function matchesSearch(item, words) {
  const text = normText([item.title, item.who, item.location].join(' '));
  return words.every((w) => {
    const group = SEARCH_GROUPS.find((g) => g.keys.includes(w));
    if (group) return group.kinds.includes(item.kind) || group.words.some((x) => text.includes(x));
    return text.includes(w);
  });
}
// 머리줄 검색칸 (공문 · 결재 화면과 같은 둥근 칸). Esc 로 지우기
function CalendarSearchBox({ query, onChange }) {
  return (
    <label className="tt-cal-searchbar">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="11" cy="11" r="7" />
        <path d="M20 20l-3.5-3.5" />
      </svg>
      <input
        value={query}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && query && (e.preventDefault(), onChange(''))}
        placeholder="일정 검색 (이름, 휴가, 회의…)"
        aria-label="일정 검색"
        maxLength={50}
      />
      {query && (
        <button type="button" className="tt-cal-searchclear" onClick={() => onChange('')} aria-label="검색 지우기">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      )}
    </label>
  );
}

// 검색 결과: 오른쪽 칸에서 '다가오는 일정' 자리를 대신함. 머리에 [검색어 · 건수] 와 기간 칩(누르면 기간 고르기), ✕ 로 닫기
function SearchPanel({ query, words, range, defaultRange, today, onRange, onClose, demoItems, holidayItems, order, renderItem }) {
  const [picking, setPicking] = useState(false);
  const { from, to } = range;
  const loaded = useRangeEvents(from, to);
  const items = [
    // 여러 날 일정은 시작하는 날(기간 전에 시작했으면 기간 첫날)에 한 번만
    ...loaded.mine.map((e) => toMineItem({ ...e, day: e.date < from ? from : e.date })),
    ...loaded.notices.map(toNoticeItem),
    ...loaded.meetings.map(toMeetingItem),
    ...loaded.docs.map(toDocItem),
    ...loaded.google.map(toGoogleItem),
    ...demoItems.filter((e) => e.date >= from && e.date <= to && (e.first !== false || e.date === from)),
    ...holidayItems.filter((e) => e.date >= from && e.date <= to),
  ]
    .filter((e) => matchesSearch(e, words))
    .sort((a, b) => a.date.localeCompare(b.date) || order(a, b));
  const rangeLabel = `${rangeText(from)} ~ ${rangeText(to)}`;
  const searching = loaded.loading && items.length === 0;

  return (
    <aside className="tt-card tt-upcoming tt-cal-results" aria-label="일정 검색 결과">
      <h2 className="tt-cal-results-head">
        <span className="tt-cal-results-q">‘{query.trim()}’</span>
        <small className="muted" aria-live="polite">{searching ? '찾는 중' : `${items.length}건`}</small>
        <button type="button" className="tt-cal-results-close" onClick={onClose} aria-label="검색 닫기" title="검색 닫기 (Esc)">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </h2>
      <div className="tt-cal-search-rangewrap">
        <button type="button" className="tt-cal-rangechip" onClick={() => setPicking((v) => !v)} aria-expanded={picking} aria-haspopup="dialog" aria-label={`검색 기간 ${rangeLabel}, 바꾸기`}>
          {rangeLabel}
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
        {picking && <RangePicker value={range} today={today} maxDays={SEARCH_MAX_DAYS} defaultRange={defaultRange} onApply={onRange} onClose={() => setPicking(false)} />}
      </div>
      {loaded.error && <p className="form-error">일부 일정을 불러오지 못했어요 ({loaded.error})</p>}
      {searching ? (
        <Skeleton count={4} />
      ) : (
        // 검색어 · 기간이 바뀌면 첫 페이지부터
        <UpcomingPager key={`${words.join(' ')}|${from}|${to}`} items={items} perPage={6} empty="이 기간에 맞는 일정이 없어요" renderItem={renderItem} label="검색 결과 페이지" />
      )}
    </aside>
  );
}

export function CalendarPage({ toast }) {
  const { state } = useDemo();
  const t = todayKey();
  // 일정 검색: 머리줄 검색칸 → 오른쪽 칸이 검색 결과로, 달력에서는 맞는 일정만 진하게 (처음 기간: 오늘 ~ 90일 뒤)
  const [query, setQuery] = useState('');
  const searchDefault = { from: t, to: shiftDay(t, SEARCH_DAYS) };
  const [searchRange, setSearchRange] = useState(searchDefault);
  const words = query.split(/\s+/).map(normText).filter(Boolean);
  const [ym, setYm] = useState(() => t.slice(0, 7));
  const [y, m] = ym.split('-').map(Number);
  const first = new Date(y, m - 1, 1).getDay();
  const days = new Date(y, m, 0).getDate();
  const keyOf = (d) => `${ym}-${String(d).padStart(2, '0')}`;
  const lastRowStart = Math.ceil((first + days) / 7) * 7 - 7; // 마지막 주 첫 칸 번호 (그 줄은 아래 선 없이)
  const monthFrom = keyOf(1);
  const monthTo = keyOf(days);
  const soonTo = shiftDay(t, 6); // 다가오는 일정: 오늘부터 7일

  // 구글 허락 화면에서 돌아왔을 때 (?google=connected 등) 결과를 알려 주고 주소에서 지운다
  const [params, setParams] = useSearchParams();
  const result = params.get('google');
  useEffect(() => {
    if (!result) return;
    toast(CONNECT_RESULT[result] ?? CONNECT_RESULT.error);
    setParams({}, { replace: true });
  }, [result, toast, setParams]);

  const month = useGoogleEvents(monthFrom, monthTo);
  const soon = useGoogleEvents(t, soonTo);
  const mineMonth = useMyEvents(monthFrom, monthTo);
  const mineSoon = useMyEvents(t, soonTo);
  const noticeMonth = useNoticeEvents(monthFrom, monthTo);
  const noticeSoon = useNoticeEvents(t, soonTo);
  const meetMonth = useMyMeetings(monthFrom, monthTo); // 내 회의실 예약 · 초대받은 회의 (실제)
  const meetSoon = useMyMeetings(t, soonTo);
  const docMonth = useDueDocs(monthFrom, monthTo); // 공문 회신 기한 (실제)
  const docSoon = useDueDocs(t, soonTo);
  // 오류가 없으면 '' · null 이라 ?? 대신 || 로 이어야 뒤쪽 오류까지 보임
  const loadError = month.error ? `Google 일정: ${month.error}` : mineMonth.error || soon.error || (noticeMonth.error && `공지 일정: ${noticeMonth.error}`) || (meetMonth.error && `회의실 예약: ${meetMonth.error}`) || (docMonth.error && `공문 기한: ${docMonth.error}`) || null;
  const holidays = useHolidays();
  const [hidden, setHidden] = useState(readHidden);
  const shown = (e) => !hidden.has(e.kind);
  const toggleKind = (k) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      saveHidden(next);
      return next;
    });
  const holidayOf = (key) => (hidden.has('holiday') ? null : holidays.get(key));
  const holidayItems = [...holidays].map(toHolidayItem);

  const [tone, setTone] = useState(readTone); // 'pastel' | 'vivid'
  const [dayOpen, setDayOpen] = useState(null); // 'YYYY-MM-DD'
  const [editor, setEditor] = useState(null); // { event } 수정 | { date } 추가
  const [viewing, setViewing] = useState(null); // 남이 공유한 일정 보기
  const [guide, setGuide] = useState(false);
  const [picker, setPicker] = useState(false); // 연도·월 휠

  // 시연 일정: endDate 가 있으면(최종 승인된 휴가 등) 날짜마다 펼친다. first: 그 일정이 시작하는 날인지
  const demoItems = useMemo(
    () => [
      ...state.events.flatMap((e) =>
        e.endDate
          ? spreadByDay([e], e.date, e.endDate).map((x) => ({
              ...x,
              id: `${e.id}:${x.day}`,
              date: x.day,
              first: x.day === e.date,
              ...(e.endDate > e.date ? { spanKey: `demo${e.id}`, spanStart: e.date, spanEnd: e.endDate } : {}),
            }))
          : [e],
      ),
    ],
    [state.events],
  );
  const all = [
    ...spreadByDay(mineMonth.events, monthFrom, monthTo).map(toMineItem),
    ...noticeMonth.events.map(toNoticeItem),
    ...meetMonth.bookings.map(toMeetingItem),
    ...docMonth.docs.map(toDocItem),
    ...demoItems,
    ...month.events.map(toGoogleItem),
    ...holidayItems.filter((e) => e.date >= monthFrom && e.date <= monthTo),
  ].filter(shown);
  // 같은 날 안에서: 종일 먼저, 그다음 시각 순
  const order = (a, b) => (a.time === '종일' ? -1 : 0) - (b.time === '종일' ? -1 : 0) || a.time.localeCompare(b.time);
  // 날짜별로 한 번만 묶어 둠 (칸마다 · 주마다 전체를 다시 훑지 않게)
  const byDate = new Map();
  for (const e of all) {
    const list = byDate.get(e.date);
    if (list) list.push(e);
    else byDate.set(e.date, [e]);
  }
  const byDay = (key) => [...(byDate.get(key) ?? [])].sort(order);
  // 여러 날 일정 막대의 줄(레인): 주(달력 한 줄)마다 먼저 시작 · 긴 일정부터 위 줄에. 같은 일정은 그 주 안에서 같은 줄
  //   lanes[주 번호] = { of: Map(spanKey → { lane: 줄 번호, end: 그 주에서 끝나는 칸 0~6 }), count: 줄 수 }
  const lanes = (() => {
    const out = [];
    const weeks = Math.ceil((first + days) / 7);
    for (let w = 0; w < weeks; w += 1) {
      const segs = new Map(); // spanKey → { start, end, item } (그 주 안 칸 번호 0~6)
      for (let dow = 0; dow < 7; dow += 1) {
        const d = w * 7 + dow - first + 1;
        if (d < 1 || d > days) continue;
        const key = `${ym}-${String(d).padStart(2, '0')}`;
        for (const e of byDate.get(key) ?? []) {
          if (!isSpan(e) || e.kind === 'holiday') continue;
          const seg = segs.get(e.spanKey);
          if (seg) seg.end = dow;
          else segs.set(e.spanKey, { start: dow, end: dow, item: e });
        }
      }
      const sorted = [...segs.entries()].sort(([, a], [, b]) => a.item.spanStart.localeCompare(b.item.spanStart) || b.item.spanEnd.localeCompare(a.item.spanEnd) || a.start - b.start);
      const laneEnds = []; // 줄마다 마지막으로 찬 칸
      const of = new Map();
      for (const [k, seg] of sorted) {
        let lane = laneEnds.findIndex((end) => end < seg.start);
        if (lane < 0) lane = laneEnds.length;
        laneEnds[lane] = seg.end;
        of.set(k, { lane, end: seg.end });
      }
      out.push({ of, count: laneEnds.length });
    }
    return out;
  })();
  const move = (n) => {
    const d = new Date(y, m - 1 + n, 1);
    setYm(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  };
  const upcoming = [
    ...spreadByDay(mineSoon.events, t, soonTo)
      .filter((e) => e.day === e.date || e.day === t) // 여러 날 일정은 시작하는 날(이미 시작했으면 오늘)에만
      .map(toMineItem),
    ...noticeSoon.events.map(toNoticeItem),
    ...meetSoon.bookings.filter((b) => !b.past).map(toMeetingItem),
    ...docSoon.docs.map(toDocItem),
    // 여러 날 휴가는 시작하는 날(이미 시작했으면 오늘)에만 한 번
    ...demoItems.filter((e) => e.date >= t && e.date <= soonTo && (e.first !== false || e.date === t)),
    ...soon.events.map(toGoogleItem),
    ...holidayItems.filter((e) => e.date >= t && e.date <= soonTo),
  ]
    .filter(shown)
    .sort((a, b) => a.date.localeCompare(b.date) || order(a, b));

  // 내 일정 → 수정 창, 남이 공유한 일정 → 보기 창
  const openEvent = (e, ev) => {
    ev.stopPropagation();
    if (e.kind === 'mine') setEditor({ event: e.event });
    else setViewing(e.event);
  };

  // 다가오는 일정 · 검색 결과의 한 줄 (같은 모양)
  const upcomingRow = (e, i, list) => {
    const body = (
      <>
        <When time={e.time} end={e.end ?? (e.event && !e.event.allDay ? e.event.end : null)} />
        <span className="tt-dv-bar" style={{ '--c': itemColor(e) }} aria-hidden="true" />
        <span className="tt-dv-text">
          <strong>{e.title}</strong>
          <small>{dayLabel(e)}</small>
        </span>
      </>
    );
    return (
      <li key={e.id} className="tt-up-item">
        {/* 날짜가 바뀌는 곳(또는 페이지 첫 줄)에 "12. 3. 목" 머리글 */}
        {(i === 0 || list[i - 1].date !== e.date) && <span className={`tt-up-day ${e.date === t ? 'today' : ''}`}>{e.date === t ? `오늘 · ${dayTitle(e.date)}` : dayTitle(e.date)}</span>}
        {e.kind === 'mine' || e.kind === 'shared' ? (
          <button type="button" className="tt-dv-row" onClick={(ev) => openEvent(e, ev)}>
            {body}
          </button>
        ) : e.to ? (
          <Link className="tt-dv-row" to={e.to}>
            {body}
          </Link>
        ) : e.link ? (
          <a className="tt-dv-row" href={e.link} target="_blank" rel="noreferrer">
            {body}
          </a>
        ) : (
          <div className="tt-dv-row">{body}</div>
        )}
      </li>
    );
  };

  return (
    <div className="tt-page">
      {/* 제목 바로 옆: Google 연결 · 사용법 (다른 화면의 ❔ 자리와 같게) */}
      <header className="tt-page-head tt-cal-pagehead">
        <h1>캘린더</h1>
        <div className="tt-cal-actions tt-cal-titleacts">
          <GoogleConnect toast={toast} />
          <button type="button" className="tt-iconbtn" onClick={() => setGuide(true)} aria-label="캘린더 사용법" data-tip="사용법">
            <Icon name="help" size={20} />
          </button>
        </div>
      </header>
      {loadError && <p className="form-error">{loadError}</p>}
      {/* 맨 위 한 줄: [달 이동 | 일정 검색], 그 아래 [달력 | 다가오는 일정] — 두 칸의 너비 · 윗선이 맞는다 */}
      <div className={`tt-cal-wrap ${words.length ? 'is-searching' : ''}`}>
        <div className="tt-cal-top">
          <div className="tt-cal-nav">
            <div className="tt-month-wrap">
              <button type="button" className="tt-month-btn" onClick={() => setPicker((v) => !v)} aria-expanded={picker} aria-haspopup="dialog">
                {y}년 {m}월
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>
              {picker && <MonthPicker value={ym} today={t} onPick={setYm} onClose={() => setPicker(false)} />}
            </div>
          </div>
        </div>
        {/* 검색칸: 오른쪽 칸(다가오는 일정 · 검색 결과) 바로 위, 같은 너비 */}
        <div className="tt-cal-searchcell">
          <CalendarSearchBox query={query} onChange={setQuery} />
        </div>
          <div className={`tt-cal ${tone === 'vivid' ? 'tone-vivid' : ''}`}>
            {/* 달 넘기기: 달력 양옆에 흐릿한 화살표 (마우스를 올리면 진해짐) */}
            <button type="button" className="tt-cal-side prev" onClick={() => move(-1)} aria-label="이전 달" title="이전 달">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M15 5l-7 7 7 7" />
              </svg>
            </button>
            <button type="button" className="tt-cal-side next" onClick={() => move(1)} aria-label="다음 달" title="다음 달">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M9 5l7 7-7 7" />
              </svg>
            </button>
            {['일', '월', '화', '수', '목', '금', '토'].map((d, i) => (
              <div key={d} className={`tt-cal-dow ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}`}>
                {d}
              </div>
            ))}
            {Array.from({ length: first }, (_, i) => (
              <div key={`x${i}`} className="tt-cal-cell empty" />
            ))}
            {Array.from({ length: days }, (_, i) => {
              const key = keyOf(i + 1);
              const dayEvs = byDay(key).filter((e) => e.kind !== 'holiday'); // 공휴일은 날짜 옆 빨간 글씨로
              const dow = (first + i) % 7;
              // 여러 날 막대는 그 주의 정해진 줄에 (빈 줄은 자리만 비워 둬서 옆 날짜와 높이가 맞게), 하루 일정은 그 아래
              const week = lanes[Math.floor((first + i) / 7)] ?? { of: new Map(), count: 0 };
              const laneRows = Array.from({ length: Math.min(week.count, MAX_CHIPS) }, (_, l) => dayEvs.find((e) => isSpan(e) && week.of.get(e.spanKey)?.lane === l) ?? null);
              const singles = dayEvs.filter((e) => !isSpan(e));
              const singleRoom = Math.max(0, MAX_CHIPS - laneRows.length);
              const hiddenCount = dayEvs.filter((e) => isSpan(e) && week.of.get(e.spanKey)?.lane >= MAX_CHIPS).length + Math.max(0, singles.length - singleRoom);
              const holiday = holidayOf(key);
              return (
                <div
                  key={key}
                  role="button"
                  tabIndex={0}
                  aria-label={`${dateLabel(key)}${holiday ? ` ${holiday}` : ''} 열기`}
                  className={`tt-cal-cell clickable ${key === t ? 'today' : ''} ${dow === 0 || holiday ? 'sun' : dow === 6 ? 'sat' : ''} ${first + i >= lastRowStart ? 'last' : ''}`}
                  onClick={() => setDayOpen(key)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setDayOpen(key);
                    }
                  }}
                >
                  <span className="tt-cal-dayline">
                    <span className="tt-cal-day">{i + 1}</span>
                    {holiday && (
                      <span className="tt-cal-holiday" title={holiday}>
                        {holiday}
                      </span>
                    )}
                  </span>
                  {laneRows.map((e, l) => {
                    // 막대는 그 주에서 처음 보이는 칸(시작하는 날 · 주 첫 칸 · 달 첫날)에서 그 주 끝까지 한 덩어리로 그리고, 나머지 칸은 자리만 비워 둠
                    const head = e && (e.date === e.spanStart || dow === 0 || i === 0);
                    if (!head) return <span key={`lane${l}`} className="tt-cal-lane-gap" aria-hidden="true" />;
                    const segEnd = Math.min(week.of.get(e.spanKey).end, dow + (days - 1 - i)); // 그 주 · 그 달 안에서 끝나는 칸
                    const span = segEnd - dow + 1;
                    const endsHere = e.spanEnd <= keyOf(i + span); // 막대가 이 주 안에서 끝남 → 오른쪽 둥글게
                    const cls = ['tt-cal-ev', 'tt-cal-span', e.date === e.spanStart ? 'span-start' : '', endsHere ? 'span-end' : '', words.length && !matchesSearch(e, words) ? 'is-dim' : ''];
                    return <EventChip key={e.id} e={e} className={cls.filter(Boolean).join(' ')} span={span} onOpen={openEvent} />;
                  })}
                  {singles.slice(0, singleRoom).map((e) => (
                    <EventChip key={e.id} e={e} className={`tt-cal-ev ${words.length && !matchesSearch(e, words) ? 'is-dim' : ''}`} onOpen={openEvent} />
                  ))}
                  {hiddenCount > 0 && <small className="muted tt-cal-more">+{hiddenCount}</small>}
                </div>
              );
            })}
            {Array.from({ length: (7 - ((first + days) % 7)) % 7 }, (_, i) => (
              <div key={`y${i}`} className="tt-cal-cell empty last" />
            ))}
          </div>
        <div className="tt-cal-bottom">
          <KindFilter
            kinds={Object.entries(EVENT_KINDS)}
            hidden={hidden}
            onToggle={toggleKind}
            onShowAll={() => {
              const none = new Set();
              saveHidden(none);
              setHidden(none);
            }}
            tone={tone}
            onTone={(next) => {
              saveTone(next);
              setTone(next);
            }}
          />
          {/* 일정 추가: 달력 바로 아래 줄 오른쪽 동그란 버튼 (날짜 칸을 가리지 않게) */}
          <button type="button" className="tt-fab" onClick={() => setEditor({ date: t })} aria-label="일정 추가" title="일정 추가">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        </div>
        {/* 오른쪽 칸: 다가오는 일정 — 검색어가 있으면 그 자리가 검색 결과로 (검색어가 있을 때만 그 기간 일정을 받음) */}
        <div className="tt-cal-sidecol">
          {words.length > 0 ? (
            <SearchPanel
              query={query}
              words={words}
              range={searchRange}
              defaultRange={searchDefault}
              today={t}
              onRange={setSearchRange}
              onClose={() => setQuery('')}
              demoItems={demoItems}
              holidayItems={holidayItems}
              order={order}
              renderItem={upcomingRow}
            />
          ) : (
            <aside className="tt-card tt-upcoming">
              <h2>다가오는 일정 <small className="muted">7일</small></h2>
              <UpcomingPager items={upcoming} perPage={6} empty="7일 안에 일정이 없어요" renderItem={upcomingRow} />
            </aside>
          )}
        </div>
      </div>

      {dayOpen && (
        <DayDialog
          date={dayOpen}
          items={byDay(dayOpen).map((e) => ({
            ...e,
            color: itemColor(e),
            mine: e.kind === 'mine',
            end: e.event ? (e.event.allDay ? null : e.event.end) : e.end,
            label: [e.location, dayLabel(e)].filter(Boolean).join(' · '),
          }))}
          onAdd={() => {
            setEditor({ date: dayOpen });
            setDayOpen(null);
          }}
          onEdit={(event) => {
            setEditor({ event });
            setDayOpen(null);
          }}
          onView={(event) => {
            setViewing(event);
            setDayOpen(null);
          }}
          onClose={() => setDayOpen(null)}
          toast={toast}
        />
      )}
      {editor && <EventDialog event={editor.event} date={editor.date} onClose={() => setEditor(null)} toast={toast} />}
      {viewing && <EventDetail event={viewing} onClose={() => setViewing(null)} />}
      {guide && <CalendarGuide onClose={() => setGuide(false)} />}
    </div>
  );
}

// 내 일정을 누구에게 공개했는지 한 줄로: "나만" / "직원 공유 · 정종환 외 3명" / "팀 공유 · 개발팀, 디자인팀 외 1팀" / "전체 공개"
function shareSummary(ev) {
  if (ev.visibility === 'people') {
    const names = (ev.shareUsers ?? []).map((u) => u.nickname);
    return `직원 공유 · ${names[0] ?? ''}${names.length > 1 ? ` 외 ${names.length - 1}명` : ''}`;
  }
  if (ev.visibility === 'teams') {
    const teams = ev.shareTeams ?? [];
    return `팀 공유 · ${teams.slice(0, 2).join(', ')}${teams.length > 2 ? ` 외 ${teams.length - 2}팀` : ''}`;
  }
  if (ev.visibility === 'all') return '전체 공개';
  return visibilityLabel('private');
}

// 그날 창의 오른쪽 작은 글씨: 내 일정(공개 범위) / 공유한 사람 / 공지(대상·안 읽음) / 구글 / 시연
function dayLabel(e) {
  if (e.kind === 'mine') return shareSummary(e.event);
  if (e.kind === 'shared') return `${sharedLabel(e.event.visibility)}${e.event.owner.department ? ` · ${e.event.owner.department}` : ''}`;
  if (e.kind === 'notice') return `공지 · ${e.notice.scope === 'all' ? '전체' : e.notice.department}${e.notice.read ? '' : ' · 안 읽음'}`;
  if (e.kind === 'document') return `공문 ${e.doc.docNo} · ${e.doc.org}`;
  if (e.kind === 'meeting') return `회의실 · ${e.booking.room.name} · ${e.booking.mine ? '내 예약' : `${e.booking.owner.nickname} 초대`}`;
  return `${EVENT_KINDS[e.kind].label}${e.kind === 'google' || e.kind === 'holiday' ? '' : ' (시연)'}`;
}

// 달력 칸 안의 일정 한 줄. 내 일정은 누르면 수정 창, 공지는 공지 화면, 구글 일정은 구글 캘린더에서 열림
function EventChip({ e, className, onOpen, span }) {
  const style = { '--c': itemColor(e), ...(span ? { '--span': span } : {}) }; // span: 여러 날 막대가 덮는 칸 수 (그 주 안)
  const title = `${e.time} ${e.title}`;
  if (e.kind === 'mine' || e.kind === 'shared') {
    return (
      <button type="button" className={`${className} ${e.kind}`} style={style} title={e.kind === 'mine' ? `${title} (눌러서 수정)` : title} onClick={(ev) => onOpen(e, ev)}>
        {e.time !== '종일' && <b>{e.time}</b>} {e.title}
        {e.kind === 'mine' && (
          <span className="tt-chip-edit">
            <Icon name="pencil" size={11} />
          </span>
        )}
      </button>
    );
  }
  if (e.to) {
    return (
      <Link className={`${className} ${e.kind}`} style={style} title={`${title} (눌러서 공지 보기)`} to={e.to} onClick={(ev) => ev.stopPropagation()}>
        {e.time !== '종일' && <b>{e.time}</b>} {e.title}
      </Link>
    );
  }
  if (e.link) {
    return (
      <a className={className} style={style} title={title} href={e.link} target="_blank" rel="noreferrer" onClick={(ev) => ev.stopPropagation()}>
        {e.title}
      </a>
    );
  }
  return (
    <span className={className} style={style} title={title}>
      {e.title}
    </span>
  );
}

// 주간보고 → reports/ReportPage.jsx (실제 저장)

// 공문 → documents/DocumentPage.jsx (실제 저장)
