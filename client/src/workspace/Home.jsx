import { Fragment, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/useAuth.js';
import { roomTitle } from '../chat/roomTitle.js';
import { useUnread } from '../notifications/useUnread.js';
import { useDemo, todayKey, dateLabel } from './demoData.js';
import { useMyMeetings } from '../meetings/meetingStore.js';
import { useReportOverview, deadlineText, todayStr } from '../reports/reportStore.js';
import { useDocList, dueLeft, dueTone } from '../documents/docStore.js';
import { useGoogleEvents } from '../google/googleCalendar.js';
import { useMyEvents } from '../calendar/useCalendar.js';
import { FORMS } from './approval.js';
import { useApprovalList } from './approvalApi.js';
import { useNotices } from '../notices/noticeStore.js';
import { isAdmin, isOwner, roleLabel } from '../lib/roles.js';
import { isLead, titleOf } from '../lib/positions.js';

const pad = (n) => String(n).padStart(2, '0');
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const isTime = (t) => /^\d{2}:\d{2}/.test(t ?? '');
const md = (ymd) => (ymd ? `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}` : '');
const SOON_MIN = 30; // "지금 할 일"에 넣을 일정: 30분 안에 시작
const GROUP_MAX = 3; // 지금 할 일은 공지 · 결재 · 공문 · 일정 묶음마다 3줄까지, 넘으면 그 묶음만 "더 보기"
const UNREAD_MAX = 5; // 안 읽은 대화 카드도 5개까지, 넘으면 "더 보기"
const MY_FLOW_MAX = 5; // 내 기안 진행 상황 카드는 5개까지 (나머지는 결재 > 내 기안에서)

// 인사 줄 (2026-12-11): "TechUP 이상협님 [직책] [관리자]". 회사 칸이 DB에 없어서 이름은 고정 글자
const COMPANY = 'TechUP';
// 직책 배지 (2026-12-11 직책 목록과 합침): 글자는 직책 이름(title — 대리 · 과장 …, 최종 관리자가 관리), 비어 있으면 사원
//   색: '임원' 빨강, 팀장급 초록, 나머지 회색
const positionClass = (u) => (titleOf(u) === '임원' ? 'exec' : isLead(u) ? 'lead' : 'staff');

// 실제 / 시연 표시: 개발 서버에서만 (발표 · 배포 화면에서는 숨김)
function Tag({ real }) {
  if (!import.meta.env.DEV) return null;
  return real ? <span className="tt-real">실제</span> : <span className="tt-proto">시연</span>;
}

// 1분마다 다시 그려서 "지금" 선 · 지난 일정 흐림 · "N분 뒤"를 맞춘다
function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

// 메인 첫 화면 "오늘" (A안 · 2026-12-08 결정): 맨 위 "지금 할 일" → 얇은 숫자 줄 → 오늘 일정 | 대화 · 결재 · 공지
// 안 읽은 대화 · 공지 · 캘린더 · 결재 · 회의실 예약은 실제
export default function Home({ rooms }) {
  const { user } = useAuth();
  const { counts } = useUnread();
  const { state } = useDemo();
  const now = useNow();
  const nowHm = hm(now);
  const t = todayKey();
  const google = useGoogleEvents(t, t); // 구글 캘린더를 연결했으면 오늘 내 구글 일정도 (실제)
  const mine = useMyEvents(t, t); // 캘린더에 저장한 내 일정 (실제)
  const meetings = useMyMeetings(t, t); // 오늘 내 회의실 예약 · 초대받은 회의 (실제)
  const report = useReportOverview('').data; // 이번 주 주간보고 (실제)
  const myDocs = useDocList({ status: 'open', mine: 'assigned' }).data?.docs ?? []; // 내 담당 처리 중 공문 (실제)

  const unreadRooms = rooms.filter((r) => counts[r.id] > 0).sort((a, b) => counts[b.id] - counts[a.id]);
  const unreadTotal = unreadRooms.reduce((n, r) => n + counts[r.id], 0);
  const { docs: todo } = useApprovalList('todo'); // 내 결재 차례 (실제, 서버)
  // 내 기안 진행 상황 (2026-12-09 점검 d6): 내가 올린 문서 중 결재 중 · 반려된 것, 최근 바뀐 순 5개
  const { docs: myDrafts } = useApprovalList('mine', { limit: 20 });
  const myFlow = myDrafts.filter((d) => d.status === '진행' || d.status === '반려').slice(0, MY_FLOW_MAX);
  const noticeStore = useNotices();
  const notices = noticeStore.notices.filter((n) => n.forMe && !n.read); // 확인 안 한 공지 (실제, 최근 100개 안)
  const noticeUnread = noticeStore.unread; // 숫자는 서버가 전체에서 센 값 (사이드바와 같음)
  const today = [
    ...meetings.bookings.map((b) => ({ key: `r${b.id}`, time: b.start, title: b.title, where: b.room.name, sub: `${b.room.name} · ${b.start}~${b.end} · ${b.mine ? '내 예약' : `${b.owner.nickname} 초대`}`, past: b.end <= nowHm, to: `/w/meeting?id=${b.id}` })),
    ...state.events.filter((e) => (e.endDate ? e.date <= t && t <= e.endDate : e.date === t)).map((e) => ({ key: `e${e.id}`, time: e.time, title: e.title, where: '', sub: '' })),
    // 여러 날 시각 일정: 시작하는 날만 시작 시각, 이어지는 날은 종일처럼 / 끝은 끝나는 날이 오늘이 아니면 날짜까지 / 지난 일정은 끝나는 날에만
    ...mine.events.map((e) => {
      const who = e.mine ? '내 일정' : `${e.owner.nickname} 공유`;
      const timed = !e.allDay;
      const endsToday = !e.endDate || e.endDate === t;
      const until = timed ? ` · ~${endsToday ? '' : `${Number(e.endDate.slice(5, 7))}/${Number(e.endDate.slice(8))} `}${e.end}` : '';
      return { key: `m${e.id}`, time: timed && e.date === t ? e.start : '종일', title: e.title, where: who, sub: `${who}${until}`, past: timed && endsToday && e.end <= nowHm };
    }),
    ...google.events.map((e) => ({ key: `g${e.id}`, time: e.time, title: e.title, where: e.location || 'Google', sub: `Google${e.end ? ` · ~${e.end}` : ''}${e.location ? ` · ${e.location}` : ''}`, past: !e.allDay && Boolean(e.end) && e.end <= nowHm })),
  ].sort((a, b) => a.time.localeCompare(b.time));

  // "지금" 선 자리: 아직 시작 안 한 첫 시각 일정 앞 → 없으면 시각 없는 일정(종일) 앞 → 없으면 맨 뒤. 시각 일정이 없으면 선도 없음
  const timed = today.filter((e) => isTime(e.time));
  let lineAt = -1;
  if (timed.length > 0) {
    lineAt = today.findIndex((e) => isTime(e.time) && e.time >= nowHm);
    if (lineAt < 0) lineAt = today.findIndex((e) => !isTime(e.time));
    if (lineAt < 0) lineAt = today.length;
  }

  // 지금 할 일: 안 읽은 공지 · 내 결재 차례 · 공문 · 일정(주간보고 · 공문 · 30분 안에 시작할 일정)을 묶음별로
  const nowMin = toMin(nowHm);
  const soon = timed.filter((e) => {
    const d = toMin(e.time) - nowMin;
    return d >= 0 && d <= SOON_MIN;
  });
  // 칸 뜻은 고정 (2026-12-09 점검 d2): who = 누가(작성자 · 기안자 · 기관 · 장소), when = 언제(올린 날 · 기한 · N분 뒤), sub = 제목 뒤 작은 글씨
  // 묶음 순서: 공지(필독 먼저, 한 공지는 한 줄만) → 결재 → 공문 · 일정. 안 읽은 대화는 아래 "안 읽은 대화" 카드에서
  const noticeRows = [...notices].sort((a, b) => Number(b.must) - Number(a.must));
  const noticeActs = noticeRows.map((n) => ({ key: `n${n.id}`, kind: n.must ? 'notice must' : 'notice', label: n.must ? '필독' : '공지', title: n.title, sub: n.scope === 'all' ? '전체 공지' : n.department, who: n.author?.nickname ?? '', when: md(n.createdAt?.slice(0, 10)), to: `/w/notice?id=${n.id}` }));
  const approvalActs = todo.map((a) => ({ key: `a${a.id}`, kind: 'approval', label: '결재 대기', title: a.title, sub: FORMS[a.form]?.label, who: a.drafter, when: md(a.date), to: `/w/approval?doc=${a.id}` }));
  const etcActs = [
    // 주간보고: 목요일부터(또는 마감이 지났는데) 아직 안 냈으면 · 팀장·관리자는 확인할 보고가 있으면
    ...(report && report.mine?.status !== 'submitted' && (now.getDay() >= 4 || now.getDay() === 0 || report.closed)
      ? [{ key: 'report-mine', kind: 'report', label: '보고', title: '이번 주 주간보고 쓰기', sub: report.mine ? '임시 저장' : '아직 안 씀', who: '나', when: deadlineText(report.deadline, report.closed, todayStr()), to: '/w/report?write=1' }]
      : []),
    // 공문: 내 담당 중 회신 기한이 3일 안이거나 지난 것, 기한 없으면 아직 접수 상태인 것
    ...myDocs
      .filter((d) => (d.dueIn !== null && d.dueIn <= 3) || (d.dueIn === null && d.status === '접수'))
      .sort((a, b) => (a.dueIn ?? 99) - (b.dueIn ?? 99))
      .map((d) => ({ key: `doc${d.id}`, kind: 'document', label: '공문', title: d.title, who: d.org, when: d.dueDate ? `${md(d.dueDate)} · ${dueLeft(d)}` : d.status, urgent: dueTone(d), to: `/w/request?id=${d.id}` })),
    ...(report?.team?.toCheck ? [{ key: 'report-check', kind: 'report', label: '보고', title: `확인할 주간보고 ${report.team.toCheck}건`, who: report.team.department, when: '', to: '/w/report' }] : []),
    ...soon.map((e) => {
      const d = toMin(e.time) - nowMin;
      return { key: `s${e.key}`, kind: 'event', label: '일정', title: e.title, who: e.where, when: d === 0 ? `지금 시작 · ${e.time}` : `${d}분 뒤 · ${e.time}`, urgent: 'soon', to: e.to ?? '/w/calendar' };
    }),
  ];
  const groups = [
    { key: 'notice', title: '공지', rows: noticeActs },
    { key: 'approval', title: '결재', rows: approvalActs },
    { key: 'etc', title: '공문 · 일정', rows: etcActs },
  ].filter((g) => g.rows.length > 0);
  const todoTotal = groups.reduce((n, g) => n + g.rows.length, 0);
  const [openGroups, setOpenGroups] = useState({}); // 묶음별 "더 보기" 펼침
  const [showAllRooms, setShowAllRooms] = useState(false);
  const roomsHidden = Math.max(0, unreadRooms.length - UNREAD_MAX);
  const roomsShown = showAllRooms ? unreadRooms : unreadRooms.slice(0, UNREAD_MAX);

  return (
    <div className="tt-page tt-home">
      <header className="tt-hello">
        <h1>
          <span className="tt-hello-co">{COMPANY}</span> {user.nickname}님
          <span className={`tt-pos ${positionClass(user)}`}>{titleOf(user) || '사원'}</span>
          {isAdmin(user) && <span className={`tt-pos admin ${isOwner(user) ? 'owner' : ''}`}>{roleLabel(user.role)}</span>}
        </h1>
        <p className="muted">
          {dateLabel(t)}
        </p>
      </header>

      <section className="tt-todo" aria-labelledby="tt-todo-title">
        <h2 id="tt-todo-title">
          지금 할 일 <span className="tt-todo-count">{todoTotal}</span>
        </h2>
        {groups.length === 0 ? (
          <p className="tt-todo-empty">오늘 급한 일은 없어요</p>
        ) : (
          groups.map((g) => {
            const open = Boolean(openGroups[g.key]);
            const hidden = Math.max(0, g.rows.length - GROUP_MAX);
            return (
              <div key={g.key} className={`tt-todo-group ${hidden > 0 ? 'has-more' : ''}`}>
                <h3 className="tt-todo-group-title">
                  {g.title} <span>{g.rows.length}</span>
                </h3>
                <ul className="tt-todo-list">
                  {(open ? g.rows : g.rows.slice(0, GROUP_MAX)).map((x) => (
                    <TodoRow key={x.key} x={x} />
                  ))}
                </ul>
                {hidden > 0 && (
                  <button type="button" className="tt-todo-more" aria-expanded={open} onClick={() => setOpenGroups((o) => ({ ...o, [g.key]: !open }))}>
                    {open ? '접기' : `＋${hidden}개 더 보기`}
                  </button>
                )}
              </div>
            );
          })
        )}
      </section>

      <div className="tt-stats">
        <Stat n={unreadTotal} label="안 읽은 메시지" tone="blue" to={unreadRooms[0] ? `/rooms/${unreadRooms[0].id}` : '/chat'} real />
        <Stat n={todo.length} label="결재 대기" tone="rose" to="/w/approval" real />
        <Stat n={noticeUnread} label="확인할 공지" tone="amber" to="/w/notice" real />
        <Stat n={today.length} label="오늘 일정" tone="green" to="/w/calendar" real />
      </div>

      <div className="tt-home-grid">
        <section className="tt-card tt-home-today">
          <h2>
            오늘 일정 <Link to="/w/calendar" className="tt-more-link">캘린더 →</Link>
          </h2>
          {today.length === 0 ? (
            <p className="muted tt-empty">오늘 일정이 없어요</p>
          ) : (
            <ul className="tt-list tt-start">
              {today.map((e, i) => (
                <Fragment key={e.key}>
                  {i === lineAt && <NowLine nowHm={nowHm} />}
                  <li className={e.past ? 'past' : ''}>
                    <span className="tt-time">{e.time}</span>
                    <span>
                      {e.title}
                      {e.sub && <small className="muted"> · {e.sub}</small>}
                    </span>
                  </li>
                </Fragment>
              ))}
              {lineAt === today.length && <NowLine nowHm={nowHm} />}
            </ul>
          )}
        </section>

        <div className="tt-home-side">
          <section className="tt-card">
            <h2>
              안 읽은 대화 <Tag real />
            </h2>
            {unreadRooms.length === 0 ? (
              <p className="muted tt-empty">모두 읽었어요</p>
            ) : (
              <ul className="tt-list">
                {roomsShown.map((r) => (
                  <li key={r.id}>
                    <Link to={`/rooms/${r.id}`}>
                      <span>{roomTitle(r)}</span>
                      <span className="badge-unread">{counts[r.id]}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {roomsHidden > 0 && (
              <button type="button" className="tt-todo-more" aria-expanded={showAllRooms} onClick={() => setShowAllRooms((v) => !v)}>
                {showAllRooms ? '접기' : `＋${roomsHidden}개 더 보기`}
              </button>
            )}
          </section>

          <section className="tt-card">
            <h2>
              내 기안 진행 상황 <Tag real /> <Link to="/w/approval" className="tt-more-link">결재로 →</Link>
            </h2>
            {myFlow.length === 0 ? (
              <p className="muted tt-empty">결재 중인 내 문서가 없어요</p>
            ) : (
              <ul className="tt-list">
                {myFlow.map((d) => (
                  <li key={d.id}>
                    <Link to={`/w/approval?doc=${d.id}`}>
                      <span>
                        <small className="tt-tag">{FORMS[d.form]?.label}</small> {d.title}
                      </span>
                      {d.status === '반려' ? (
                        <span className="tt-pill no">반려 · 고쳐서 다시 올리기</span>
                      ) : (
                        <span className="tt-pill" title={d.line.join(' → ')}>
                          {d.step}/{d.line.length - 1}차 · {d.line[d.step]} 차례
                        </span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

// 지금 할 일 한 줄: 줄 전체를 눌러 그 공지 · 문서 · 화면으로
function TodoRow({ x }) {
  return (
    <li>
      <Link to={x.to} className="tt-todo-row tt-todo-link">
        <span className="tt-todo-cell">
          <b className={`tt-todo-kind ${x.kind}`}>{x.label}</b>
        </span>
        <span className="tt-todo-cell tt-todo-title">
          <span className="tt-todo-name">
            {x.title}
            {x.sub && <small className="muted"> · {x.sub}</small>}
          </span>
          {/* 좁은 화면에서는 누가 · 언제 칸 대신 제목 아래 둘째 줄로 (d9) */}
          <small className={`tt-todo-meta ${x.urgent ? `tt-todo-${x.urgent}` : 'muted'}`}>{[x.who, x.when].filter(Boolean).join(' · ')}</small>
        </span>
        <span className="tt-todo-cell muted">{x.who}</span>
        <span className={`tt-todo-cell ${x.urgent ? `tt-todo-${x.urgent}` : 'muted'}`}>{x.when}</span>
      </Link>
    </li>
  );
}

function NowLine({ nowHm }) {
  return (
    <li className="tt-now" aria-label={`지금 ${nowHm}`}>
      <span className="tt-now-label">지금 {nowHm}</span>
      <span className="tt-now-bar" aria-hidden="true" />
    </li>
  );
}

function Stat({ n, label, tone, to, real }) {
  const body = (
    <>
      <strong>{n}</strong>
      <span>
        {label} <Tag real={real} />
      </span>
    </>
  );
  return to ? (
    <Link to={to} className={`tt-stat tone-${tone}`}>
      {body}
      <i className="tt-stat-go" aria-hidden="true">→</i>
    </Link>
  ) : (
    <div className={`tt-stat tone-${tone}`}>{body}</div>
  );
}
