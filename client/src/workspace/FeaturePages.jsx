import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/useAuth.js';
import GoogleConnect from '../google/GoogleConnect.jsx';
import { useGoogleEvents, CONNECT_RESULT } from '../google/googleCalendar.js';
import EventDialog from '../calendar/EventDialog.jsx';
import DayDialog from '../calendar/DayDialog.jsx';
import EventDetail from '../calendar/EventDetail.jsx';
import Icon from '../calendar/Icon.jsx';
import { useMyEvents, spreadByDay } from '../calendar/useCalendar.js';
import { colorHex, visibilityLabel, sharedLabel } from '../calendar/calendarOptions.js';
import UpcomingPager from '../calendar/UpcomingPager.jsx';
import When from '../calendar/When.jsx';
import { dayTitle } from '../calendar/dates.js';
import CalendarGuide from '../calendar/CalendarGuide.jsx';
import MonthPicker from '../calendar/MonthPicker.jsx';
import { emitAck } from '../lib/socket.js';
import CardComposer from './CardComposer.jsx';
import { buildCard } from './cards.js';
import { useDemo, todayKey, dateLabel, shiftDay, MEETING_ROOMS, EVENT_KINDS } from './demoData.js';

// 업무 메뉴 화면 (초안, 시연): 공지 · 결재/휴가 · 회의실 · 캘린더 · 주간보고 · 요청
// 데이터는 예시(demoData), "채팅방에 알리기"를 고르면 그 방에 진짜 카드 메시지가 간다.
// rooms: 내가 참여한 채널 (카드를 보낼 수 있는 곳), toast: 아래쪽 짧은 안내

const hh = (h) => `${String(h).padStart(2, '0')}:00`;
const md = (key) => {
  const [, m, d] = key.split('-').map(Number);
  return `${m}/${d}`;
};

// 화면 위쪽 제목 줄 (시연 표시 포함)
function PageHead({ icon, title, sub, children, proto = true }) {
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

// 카드 만들기 창 + 저장 (시연 데이터) + 고른 방에 카드 보내기
function useComposer(rooms, toast) {
  const { user } = useAuth();
  const demo = useDemo();
  const [composer, setComposer] = useState(null); // { kind, initial }
  const element = composer && (
    <CardComposer
      kind={composer.kind}
      initial={composer.initial}
      rooms={rooms}
      onClose={() => setComposer(null)}
      onSubmit={async (values, roomId) => {
        if (roomId) {
          const result = await emitAck('message:send-card', { roomId, card: buildCard(composer.kind, values, user) });
          if (!result.ok) return result;
        }
        demo.apply(composer.kind, values, user);
        toast(roomId ? `저장하고 # ${rooms.find((r) => r.id === roomId)?.name} 에 카드를 보냈어요` : '저장했어요 (시연)');
        return { ok: true };
      }}
    />
  );
  return [element, (kind, initial) => setComposer({ kind, initial })];
}

// ── 공지 (읽음 확인) ──
export function NoticePage({ rooms, toast }) {
  const { state } = useDemo();
  const [scope, setScope] = useState('전체');
  const list = state.notices.filter((n) => scope === '모두' || n.scope === scope);
  const [selId, setSelId] = useState(null);
  const sel = state.notices.find((n) => n.id === selId) ?? list[0];
  const [composer, openComposer] = useComposer(rooms, toast);

  return (
    <div className="tt-page">
      <PageHead icon="📢" title="공지" sub="전사·팀 공지와 읽음 확인. 필독 공지는 누가 아직 안 읽었는지 보여요.">
        <button type="button" className="primary" onClick={() => openComposer('notice')}>＋ 공지 쓰기</button>
      </PageHead>
      <div className="tt-tabs">
        {['전체', '팀', '모두'].map((s) => (
          <button key={s} type="button" className={scope === s ? 'active' : ''} onClick={() => setScope(s)}>
            {s === '전체' ? '전체 공지' : s === '팀' ? '팀 공지' : '모두 보기'}
          </button>
        ))}
      </div>
      <div className="tt-split">
        <ul className="tt-rows">
          {list.map((n) => (
            <li key={n.id}>
              <button type="button" className={sel?.id === n.id ? 'active' : ''} onClick={() => setSelId(n.id)}>
                <span>
                  {n.must && <small className="tt-tag red">필독</small>} {n.title}
                </span>
                <small className="muted">
                  {n.author} · {md(n.date)}
                </small>
              </button>
            </li>
          ))}
        </ul>
        {sel && (
          <article className="tt-detail">
            <h2>
              {sel.must && <small className="tt-tag red">필독</small>} {sel.title}
            </h2>
            <p className="muted">
              {sel.author} · {dateLabel(sel.date)} · 대상: {sel.scope}
            </p>
            <p className="tt-body">{sel.body}</p>
            <div className="tt-readbar">
              <div className="tt-readbar-top">
                <strong>읽음 확인</strong>
                <span>
                  {sel.read} / {sel.total}명 ({Math.round((sel.read / sel.total) * 100)}%)
                </span>
              </div>
              <div className="tt-bar">
                <span style={{ width: `${(sel.read / sel.total) * 100}%` }} />
              </div>
              {sel.unread.length > 0 && <p className="muted">안 읽은 사람: {sel.unread.join(', ')}</p>}
              {sel.unread.length > 0 && (
                <button type="button" className="tt-ghost" onClick={() => toast('안 읽은 사람에게 다시 알림 (다음 단계 기능)')}>
                  🔔 안 읽은 사람에게 다시 알리기
                </button>
              )}
            </div>
          </article>
        )}
      </div>
      {composer}
    </div>
  );
}

// ── 결재 · 휴가 ──
export function ApprovalPage({ rooms, toast }) {
  const { state, setState } = useDemo();
  const [box, setBox] = useState('todo');
  const list = state.approvals.filter((a) => (box === 'done' ? a.status !== '진행' : a.box === box && a.status === '진행'));
  const [selId, setSelId] = useState(null);
  const sel = state.approvals.find((a) => a.id === selId) ?? list[0];
  const [composer, openComposer] = useComposer(rooms, toast);
  const left = state.leave.total - state.leave.used;

  const decide = (a, status) => {
    setState((s) => ({ ...s, approvals: s.approvals.map((x) => (x.id === a.id ? { ...x, status, step: x.line.length } : x)) }));
    toast(`${a.title} — ${status}했어요 (시연)`);
  };

  return (
    <div className="tt-page">
      <PageHead icon="✍️" title="결재 · 휴가" sub="결재함과 휴가 신청. 채팅에서 /휴가 로 신청해도 여기에 보여요.">
        <button type="button" onClick={() => toast('기안 작성 (구매요청서·지출결의서 양식, 다음 단계 기능)')}>기안 작성</button>
        <button type="button" className="primary" onClick={() => openComposer('vacation')}>🌴 휴가 신청</button>
      </PageHead>
      <div className="tt-leave">
        <div>
          <strong>{left}일</strong>
          <span>남은 연차</span>
        </div>
        <div>
          <strong>{state.leave.used}일</strong>
          <span>사용</span>
        </div>
        <div>
          <strong>{state.leave.total}일</strong>
          <span>올해 연차</span>
        </div>
        <div className="tt-leave-bar">
          <span style={{ width: `${(state.leave.used / state.leave.total) * 100}%` }} />
        </div>
      </div>
      <div className="tt-tabs">
        {[
          ['todo', '결재 대기'],
          ['mine', '내 기안'],
          ['done', '완료'],
        ].map(([k, label]) => (
          <button key={k} type="button" className={box === k ? 'active' : ''} onClick={() => { setBox(k); setSelId(null); }}>
            {label} {k !== 'done' && <small>{state.approvals.filter((a) => a.box === k && a.status === '진행').length}</small>}
          </button>
        ))}
      </div>
      <div className="tt-split">
        <ul className="tt-rows">
          {list.length === 0 && <li className="muted tt-empty">없어요</li>}
          {list.map((a) => (
            <li key={a.id}>
              <button type="button" className={sel?.id === a.id ? 'active' : ''} onClick={() => setSelId(a.id)}>
                <span>
                  <small className="tt-tag">{a.kind}</small> {a.title}
                </span>
                <small className="muted">
                  {a.drafter} · {md(a.date)} · <span className={`tt-status-${a.status}`}>{a.status}</span>
                </small>
              </button>
            </li>
          ))}
        </ul>
        {sel && list.includes(sel) && (
          <article className="tt-detail">
            <h2>
              <small className="tt-tag">{sel.kind}</small> {sel.title}
            </h2>
            <ol className="tt-line">
              {sel.line.map((who, i) => (
                <li key={who} className={i < sel.step ? 'done' : i === sel.step ? 'now' : ''}>
                  <strong>{who}</strong>
                  <small>{i === 0 ? '기안' : i === 1 ? '팀장' : '부장'}</small>
                  <small>{i < sel.step ? (i === 0 ? md(sel.date) : sel.status) : i === sel.step ? '결재 대기' : '-'}</small>
                </li>
              ))}
            </ol>
            <dl className="tt-fields">
              <dt>문서번호</dt>
              <dd>{sel.id}</dd>
              <dt>기안자</dt>
              <dd>{sel.drafter}</dd>
              {sel.fields.map(([k, v]) => (
                <FragmentRow key={k} k={k} v={v} />
              ))}
            </dl>
            {sel.box === 'todo' && sel.status === '진행' && (
              <div className="tt-actions">
                <span className="muted">내 결재 차례예요</span>
                <button type="button" onClick={() => decide(sel, '반려')}>반려</button>
                <button type="button" className="primary" onClick={() => decide(sel, '승인')}>승인</button>
              </div>
            )}
          </article>
        )}
      </div>
      {composer}
    </div>
  );
}
function FragmentRow({ k, v }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </>
  );
}

// ── 회의실 예약 (시간표) ──
const HOURS = Array.from({ length: 9 }, (_, i) => 9 + i); // 9시 ~ 17시 칸
export function MeetingPage({ rooms, toast }) {
  const { state, setState } = useDemo();
  const [date, setDate] = useState(todayKey());
  const [composer, openComposer] = useComposer(rooms, toast);
  const [nowHour] = useState(() => new Date().getHours());
  const isToday = date === todayKey();
  const mine = state.bookings.filter((b) => b.mine && b.date >= todayKey()).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));

  const cancel = (b) => {
    setState((s) => ({ ...s, bookings: s.bookings.filter((x) => x.id !== b.id) }));
    toast(`${b.title} 예약을 취소했어요 (시연)`);
  };

  return (
    <div className="tt-page">
      <PageHead icon="🏢" title="회의실 예약" sub="빈 칸을 누르면 예약해요. 예약하면서 채팅방에 알림 카드를 보낼 수 있어요. (채팅에서 /회의실 도 같아요)">
        <button type="button" onClick={() => setDate(shiftDay(date, -1))} aria-label="전날">‹</button>
        <button type="button" onClick={() => setDate(todayKey())}>오늘</button>
        <button type="button" onClick={() => setDate(shiftDay(date, 1))} aria-label="다음날">›</button>
      </PageHead>
      <h2 className="tt-date">{dateLabel(date)}</h2>
      <div className="tt-timetable" style={{ '--cols': HOURS.length }}>
        <div className="tt-tt-corner" />
        {HOURS.map((h) => (
          <div key={h} className="tt-tt-hour">{h}시</div>
        ))}
        {MEETING_ROOMS.map((r) => (
          <Row key={r.id} room={r} date={date} bookings={state.bookings} past={(h) => isToday && h < nowHour} onPick={(h) => openComposer('meeting', { room: r.id, date, start: h, end: h + 1 })} />
        ))}
      </div>
      <p className="muted tt-legend">
        <span className="tt-sw mine" /> 내 예약 <span className="tt-sw other" /> 다른 사람 예약 <span className="tt-sw past" /> 지난 시간
      </p>
      <section className="tt-card">
        <h2>내 예약 {mine.length}건</h2>
        <ul className="tt-list">
          {mine.map((b) => (
            <li key={b.id}>
              <span>
                <strong>{b.title}</strong>
                <small className="muted">
                  {' '}
                  · {md(b.date)} {hh(b.start)}~{hh(b.end)} · {MEETING_ROOMS.find((x) => x.id === b.room).name}
                </small>
              </span>
              <button type="button" className="tt-ghost" onClick={() => cancel(b)}>취소</button>
            </li>
          ))}
        </ul>
      </section>
      {composer}
    </div>
  );
}
function Row({ room, date, bookings, past, onPick }) {
  const todays = bookings.filter((b) => b.room === room.id && b.date === date);
  const cells = [];
  for (const h of HOURS) {
    const b = todays.find((x) => x.start === h);
    if (b) {
      const span = Math.min(b.end, 18) - b.start;
      cells.push(
        <div key={h} className={`tt-tt-book ${b.mine ? 'mine' : ''}`} style={{ gridColumn: `span ${span}` }} title={`${b.title} · ${b.who}`}>
          <strong>{b.title}</strong>
          <small>
            {b.who} · {hh(b.start)}~{hh(b.end)}
          </small>
        </div>,
      );
    } else if (!todays.some((x) => x.start < h && h < x.end)) {
      cells.push(
        <button key={h} type="button" className={`tt-tt-free ${past(h) ? 'past' : ''}`} disabled={past(h)} onClick={() => onPick(h)} aria-label={`${room.name} ${h}시 예약`}>
          ＋
        </button>,
      );
    }
  }
  return (
    <>
      <div className="tt-tt-room">
        <strong>{room.name}</strong>
        <small>
          {room.where} · {room.size}인
        </small>
      </div>
      {cells}
    </>
  );
}

// ── 캘린더 (월) ──
// 내 일정은 서버에 저장(실제, 나만·부서·전체 공개), Google 일정은 연결하면 실제 내 구글 캘린더에서,
// 회의실 예약·휴가·공지는 아직 시연 데이터
const toGoogleItem = (e) => ({ id: `g${e.id}`, date: e.date, time: e.time, end: e.end, title: e.title, kind: 'google', link: e.link, location: e.location });
// 캘린더 일정: 내 것(mine, 누르면 수정) / 남이 부서·전체에 공개한 것(shared, 보기만, 이름 표시)
const toMineItem = (e) => ({
  id: `m${e.id}:${e.day}`,
  date: e.day,
  time: e.allDay ? '종일' : e.start,
  title: e.mine ? e.title : `${e.owner.nickname} · ${e.title}`,
  kind: e.mine ? 'mine' : 'shared',
  color: colorHex(e.color),
  event: e,
});
const itemColor = (e) => e.color ?? EVENT_KINDS[e.kind].color;

export function CalendarPage({ toast }) {
  const { state } = useDemo();
  const t = todayKey();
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
  const loadError = month.error ? `Google 일정: ${month.error}` : (mineMonth.error ?? soon.error);

  const [dayOpen, setDayOpen] = useState(null); // 'YYYY-MM-DD'
  const [editor, setEditor] = useState(null); // { event } 수정 | { date } 추가
  const [viewing, setViewing] = useState(null); // 남이 공유한 일정 보기
  const [guide, setGuide] = useState(false);
  const [picker, setPicker] = useState(false); // 연도·월 휠

  const demoItems = useMemo(
    () => [
      ...state.events,
      ...state.bookings.map((b) => ({ id: `b${b.id}`, date: b.date, time: hh(b.start), end: hh(b.end), title: `${b.title} (${MEETING_ROOMS.find((r) => r.id === b.room).name})`, kind: 'meeting' })),
    ],
    [state.events, state.bookings],
  );
  const all = [...spreadByDay(mineMonth.events, monthFrom, monthTo).map(toMineItem), ...demoItems, ...month.events.map(toGoogleItem)];
  // 같은 날 안에서: 종일 먼저, 그다음 시각 순
  const order = (a, b) => (a.time === '종일' ? -1 : 0) - (b.time === '종일' ? -1 : 0) || a.time.localeCompare(b.time);
  const byDay = (key) => all.filter((e) => e.date === key).sort(order);
  const move = (n) => {
    const d = new Date(y, m - 1 + n, 1);
    setYm(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  };
  const upcoming = [
    ...spreadByDay(mineSoon.events, t, soonTo)
      .filter((e) => e.day === e.date || e.day === t) // 여러 날 일정은 시작하는 날(이미 시작했으면 오늘)에만
      .map(toMineItem),
    ...demoItems.filter((e) => e.date >= t && e.date <= soonTo),
    ...soon.events.map(toGoogleItem),
  ].sort((a, b) => a.date.localeCompare(b.date) || order(a, b));

  // 내 일정 → 수정 창, 남이 공유한 일정 → 보기 창
  const openEvent = (e, ev) => {
    ev.stopPropagation();
    if (e.kind === 'mine') setEditor({ event: e.event });
    else setViewing(e.event);
  };

  return (
    <div className="tt-page">
      <PageHead title="캘린더" proto={false} />
      {loadError && <p className="form-error">{loadError}</p>}
      {/* 맨 위 한 줄: [달 이동 · 색 설명 · 버튼], 그 아래 [달력 | 다가오는 일정] — 두 칸의 윗선이 맞는다 */}
      <div className="tt-cal-wrap">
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
        <div className="tt-cal-actions">
          <GoogleConnect toast={toast} />
          <button type="button" className="tt-iconbtn" onClick={() => setGuide(true)} aria-label="캘린더 사용법" data-tip="사용법">
            <Icon name="help" size={20} />
          </button>
        </div>
        </div>
          <div className="tt-cal">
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
              const evs = byDay(key);
              const dow = (first + i) % 7;
              return (
                <div
                  key={key}
                  role="button"
                  tabIndex={0}
                  aria-label={`${dateLabel(key)} 열기`}
                  className={`tt-cal-cell clickable ${key === t ? 'today' : ''} ${dow === 0 ? 'sun' : dow === 6 ? 'sat' : ''} ${first + i >= lastRowStart ? 'last' : ''}`}
                  onClick={() => setDayOpen(key)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setDayOpen(key);
                    }
                  }}
                >
                  <span className="tt-cal-day">{i + 1}</span>
                  {evs.slice(0, 4).map((e) => (
                    <EventChip key={e.id} e={e} className="tt-cal-ev" onOpen={openEvent} />
                  ))}
                  {evs.length > 4 && <small className="muted tt-cal-more">+{evs.length - 4}</small>}
                </div>
              );
            })}
            {Array.from({ length: (7 - ((first + days) % 7)) % 7 }, (_, i) => (
              <div key={`y${i}`} className="tt-cal-cell empty last" />
            ))}
          </div>
        <div className="tt-cal-bottom">
          <div className="tt-cal-legend">
            {Object.entries(EVENT_KINDS).map(([k, v]) => (
              <span key={k}>
                <i style={{ background: v.color }} /> {v.label}
              </span>
            ))}
          </div>
          {/* 일정 추가: 달력 바로 아래 줄 오른쪽 동그란 버튼 (날짜 칸을 가리지 않게) */}
          <button type="button" className="tt-fab" onClick={() => setEditor({ date: t })} aria-label="일정 추가" title="일정 추가">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        </div>
        <aside className="tt-card tt-upcoming">
          <h2>다가오는 일정 <small className="muted">7일</small></h2>
          <UpcomingPager
            items={upcoming}
            perPage={6}
            empty="7일 안에 일정이 없어요"
            renderItem={(e, i, list) => {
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
                  ) : e.link ? (
                    <a className="tt-dv-row" href={e.link} target="_blank" rel="noreferrer">
                      {body}
                    </a>
                  ) : (
                    <div className="tt-dv-row">{body}</div>
                  )}
                </li>
              );
            }}
          />
        </aside>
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

// 그날 창의 오른쪽 작은 글씨: 내 일정(공개 범위) / 공유한 사람 / 구글 / 시연
function dayLabel(e) {
  if (e.kind === 'mine') return shareSummary(e.event);
  if (e.kind === 'shared') return `${sharedLabel(e.event.visibility)}${e.event.owner.department ? ` · ${e.event.owner.department}` : ''}`;
  return `${EVENT_KINDS[e.kind].label}${e.kind === 'google' ? '' : ' (시연)'}`;
}

// 달력 칸 안의 일정 한 줄. 내 일정은 누르면 수정 창, 구글 일정은 구글 캘린더에서 열림
function EventChip({ e, className, onOpen }) {
  const style = { '--c': itemColor(e) };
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

// ── 주간보고 ──
export function ReportPage({ rooms, toast }) {
  const { state } = useDemo();
  const [composer, openComposer] = useComposer(rooms, toast);
  const done = state.reports.filter((r) => r.submitted).length;
  const me = state.reports.find((r) => r.who === '나');
  const [openWho, setOpenWho] = useState(null);

  return (
    <div className="tt-page">
      <PageHead icon="📝" title="주간보고" sub="쓰고 나서 팀 채널에 카드로 공유해요. (채팅에서 /주간보고 도 같아요)">
        <button type="button" className="primary" onClick={() => openComposer('report')}>{me?.submitted ? '다시 쓰기' : '＋ 이번 주 보고 쓰기'}</button>
      </PageHead>
      <section className="tt-card">
        <h2>
          팀원 제출 현황 {done}/{state.reports.length}명
          <button type="button" className="tt-ghost tt-right" onClick={() => toast('안 낸 사람에게 알림 (다음 단계 기능)')}>🔔 안 낸 사람에게 알림</button>
        </h2>
        <div className="tt-bar">
          <span style={{ width: `${(done / state.reports.length) * 100}%` }} />
        </div>
        <ul className="tt-list tt-reports">
          {state.reports.map((r) => (
            <li key={r.who}>
              <button type="button" onClick={() => setOpenWho(openWho === r.who ? null : r.who)} disabled={!r.submitted} aria-expanded={openWho === r.who}>
                <span>
                  <strong>{r.who}</strong> {r.team && <small className="muted">{r.team}</small>}
                </span>
                <span className={r.submitted ? 'tt-pill ok' : 'tt-pill'}>{r.submitted ? '제출' : '미제출'}</span>
              </button>
              {openWho === r.who && (
                <dl className="tt-fields">
                  <dt>이번 주</dt>
                  <dd>{r.done}</dd>
                  <dt>다음 주</dt>
                  <dd>{r.next}</dd>
                </dl>
              )}
            </li>
          ))}
        </ul>
      </section>
      <p className="muted tt-note">💡 나중에: 보고서를 드라이브 "주간보고" 폴더에 모으고, 🤖 봇이 팀 보고를 요약하게 할 수 있어요.</p>
      {composer}
    </div>
  );
}

// ── 요청 (공문 수신·발신) ──
export function RequestPage({ rooms, toast }) {
  const { user } = useAuth();
  const { state, setState } = useDemo();
  const [dir, setDir] = useState('전체');
  const list = state.requests.filter((r) => dir === '전체' || r.dir === dir);
  const [selId, setSelId] = useState(null);
  const sel = state.requests.find((r) => r.id === selId) ?? list[0];
  const [roomId, setRoomId] = useState('');

  const setStatus = (r, status) => setState((s) => ({ ...s, requests: s.requests.map((x) => (x.id === r.id ? { ...x, status } : x)) }));
  const shareToChat = async () => {
    if (!roomId) return toast('공유할 채널을 골라 주세요');
    const card = { kind: 'request', title: sel.title, fields: [['문서번호', sel.id], [sel.dir === '수신' ? '보낸 곳' : '받는 곳', sel.from], ['상태', sel.status], ...(sel.files.length ? [['첨부', sel.files.join(', ')]] : [])], note: `${user.nickname}님이 공유` };
    const result = await emitAck('message:send-card', { roomId: Number(roomId), card });
    toast(result.ok ? `# ${rooms.find((r) => r.id === Number(roomId))?.name} 에 공유했어요` : result.message);
  };

  return (
    <div className="tt-page">
      <PageHead icon="📨" title="요청 (공문)" sub="외부 기관·협력사와 주고받는 공문. 채팅으로 공유해 함께 검토해요.">
        <button type="button" onClick={() => toast('공문 등록 (다음 단계 기능)')}>＋ 등록</button>
      </PageHead>
      <div className="tt-tabs">
        {['전체', '수신', '발신'].map((d) => (
          <button key={d} type="button" className={dir === d ? 'active' : ''} onClick={() => { setDir(d); setSelId(null); }}>
            {d}
          </button>
        ))}
      </div>
      <div className="tt-split">
        <ul className="tt-rows">
          {list.map((r) => (
            <li key={r.id}>
              <button type="button" className={sel?.id === r.id ? 'active' : ''} onClick={() => setSelId(r.id)}>
                <span>
                  <small className={`tt-tag ${r.dir === '수신' ? '' : 'blue'}`}>{r.dir}</small> {r.title}
                </span>
                <small className="muted">
                  {r.from} · {md(r.date)} · {r.status}
                </small>
              </button>
            </li>
          ))}
        </ul>
        {sel && (
          <article className="tt-detail">
            <h2>{sel.title}</h2>
            <dl className="tt-fields">
              <dt>문서번호</dt>
              <dd>{sel.id}</dd>
              <dt>{sel.dir === '수신' ? '보낸 곳' : '받는 곳'}</dt>
              <dd>{sel.from}</dd>
              <dt>일자</dt>
              <dd>{dateLabel(sel.date)}</dd>
            </dl>
            <p className="tt-body">{sel.body}</p>
            {sel.files.length > 0 && (
              <p className="muted">
                첨부: {sel.files.map((f) => `📎 ${f}`).join('  ')}
              </p>
            )}
            <div className="tt-tabs small">
              {['접수', '검토중', '처리완료'].map((s) => (
                <button key={s} type="button" className={sel.status === s ? 'active' : ''} onClick={() => setStatus(sel, s)}>
                  {s}
                </button>
              ))}
            </div>
            <div className="tt-actions">
              <select value={roomId} onChange={(e) => setRoomId(e.target.value)} aria-label="공유할 채널">
                <option value="">공유할 채널 선택</option>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    # {r.name}
                  </option>
                ))}
              </select>
              <button type="button" className="primary" onClick={shareToChat}>💬 채팅으로 공유</button>
            </div>
          </article>
        )}
      </div>
    </div>
  );
}

