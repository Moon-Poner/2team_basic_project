import { MEETING_ROOMS, todayKey } from './demoData.js';

// 채팅 입력칸의 "/" 명령 (초안). id 가 카드 종류, insert 가 있으면 입력칸에 글만 넣는다
export const SLASH_COMMANDS = [
  { id: 'vacation', cmd: '/휴가', label: '휴가 신청', icon: '🌴', desc: '휴가 신청서 → 결재 + 이 방에 카드' },
  { id: 'meeting', cmd: '/회의실', label: '회의실 예약', icon: '🏢', desc: '빈 회의실 예약 → 이 방에 알림 카드' },
  { id: 'report', cmd: '/주간보고', label: '주간보고', icon: '📝', desc: '이번 주 보고 쓰고 이 방에 공유' },
  { id: 'notice', cmd: '/공지', label: '공지', icon: '📢', desc: '공지 등록 + 이 방에 카드' },
  { id: 'bot', cmd: '/봇', label: '봇에게 묻기', icon: '🤖', desc: '"@봇 질문" — 드라이브 문서에서 찾아 답해요', insert: '@봇 ' },
];

const md = (key) => {
  const [, m, d] = key.split('-').map(Number);
  return `${m}/${d}`;
};
const hh = (h) => `${String(h).padStart(2, '0')}:00`;

// 카드 만들기 창의 처음 값
export function emptyValues(kind, initial = {}) {
  const t = todayKey();
  const base = {
    vacation: { type: '연차', from: t, to: t, reason: '', proxy: '' },
    meeting: { room: 'a', date: t, start: 14, end: 15, title: '', people: '' },
    report: { done: '', next: '', issue: '' },
    notice: { title: '', body: '', must: false },
  }[kind];
  return { ...base, ...initial };
}

// 입력값 → 채팅 카드 { kind, title, fields, note }
export function buildCard(kind, v, me) {
  if (kind === 'vacation') {
    const range = v.from === v.to ? md(v.from) : `${md(v.from)} ~ ${md(v.to)}`;
    return {
      kind,
      title: `${me.nickname} · ${v.type} ${range}`,
      fields: [['기간', range], ['사유', v.reason || '개인 사유'], ...(v.proxy ? [['업무 대행', v.proxy]] : []), ['결재선', '팀장 → 부장']],
      note: '결재 메뉴에서 진행 상황을 볼 수 있어요 (시연)',
    };
  }
  if (kind === 'meeting') {
    const room = MEETING_ROOMS.find((r) => r.id === v.room);
    return {
      kind,
      title: v.title || '회의',
      fields: [['장소', `${room.name} (${room.where})`], ['시간', `${md(v.date)} ${hh(v.start)}~${hh(v.end)}`], ...(v.people ? [['참석', v.people]] : []), ['예약', me.nickname]],
      note: '',
    };
  }
  if (kind === 'report') {
    return {
      kind,
      title: `${me.nickname} 주간보고 (${md(todayKey())})`,
      fields: [['이번 주', v.done], ['다음 주', v.next], ...(v.issue ? [['이슈', v.issue]] : [])],
      note: '',
    };
  }
  if (kind === 'notice') {
    return { kind, title: `${v.must ? '[필독] ' : ''}${v.title}`, fields: [['작성', me.nickname]], note: v.body };
  }
  return null;
}

// 입력값이 모자라면 안내 글, 괜찮으면 null
export function checkValues(kind, v) {
  if (kind === 'vacation' && v.to < v.from) return '끝나는 날이 시작하는 날보다 앞이에요.';
  if (kind === 'meeting') {
    if (!v.title.trim()) return '회의 이름을 적어 주세요.';
    if (v.end <= v.start) return '끝나는 시각이 시작보다 늦어야 해요.';
  }
  if (kind === 'report' && (!v.done.trim() || !v.next.trim())) return '이번 주 한 일과 다음 주 할 일을 적어 주세요.';
  if (kind === 'notice' && !v.title.trim()) return '공지 제목을 적어 주세요.';
  return null;
}

// 시연 데이터에도 반영 (결재함·회의실 시간표·캘린더·주간보고 현황·공지 목록이 같이 바뀌게)
export function applyToDemo(demo, kind, v, me) {
  const n = Date.now();
  if (kind === 'vacation') {
    const days = Math.round((new Date(v.to) - new Date(v.from)) / 86400000) + 1;
    const count = v.type.includes('반차') ? 0.5 : days;
    return {
      ...demo,
      approvals: [
        { id: `A-${n}`, kind: '휴가신청서', title: `${v.type} 신청 (${md(v.from)}${v.from === v.to ? '' : ` ~ ${md(v.to)}`})`, drafter: '나', date: todayKey(), status: '진행', line: ['나', '김하늘', '윤가영'], step: 1, fields: [['휴가 종류', v.type], ['기간', `${v.from} ~ ${v.to} (${count}일)`], ['사유', v.reason || '개인 사유']], box: 'mine' },
        ...demo.approvals,
      ],
      events: [...demo.events, { id: n, date: v.from, time: '종일', title: `${me.nickname} ${v.type}`, kind: 'vacation' }],
    };
  }
  if (kind === 'meeting') {
    return { ...demo, bookings: [...demo.bookings, { id: n, room: v.room, date: v.date, start: v.start, end: v.end, title: v.title, who: '나', mine: true }] };
  }
  if (kind === 'report') {
    return { ...demo, reports: demo.reports.map((r) => (r.who === '나' ? { ...r, submitted: true, done: v.done, next: v.next } : r)) };
  }
  if (kind === 'notice') {
    return {
      ...demo,
      notices: [{ id: n, scope: '전체', must: v.must, title: v.title, author: `${me.nickname}`, date: todayKey(), read: 1, total: 32, unread: ['아직 31명'], body: v.body, mine: true }, ...demo.notices],
    };
  }
  return demo;
}

// 구글 캘린더에도 넣을 수 있는 카드 → 서버 POST /api/google/events 에 보낼 값 (그 밖의 카드는 null)
export function googleEventFrom(kind, v) {
  if (kind === 'meeting') {
    const room = MEETING_ROOMS.find((r) => r.id === v.room);
    return { title: v.title, date: v.date, allDay: false, start: hh(v.start), end: hh(v.end), location: `${room.name} (${room.where})`, description: v.people ? `참석: ${v.people}` : '' };
  }
  if (kind === 'vacation') {
    return { title: `🌴 ${v.type}`, date: v.from, endDate: v.to, allDay: true, description: [v.reason && `사유: ${v.reason}`, v.proxy && `업무 대행: ${v.proxy}`].filter(Boolean).join('\n') };
  }
  return null;
}

// 회의실이 그 시간에 비었는지
export function isFree(bookings, { room, date, start, end }) {
  return !bookings.some((b) => b.room === room && b.date === date && b.start < end && start < b.end);
}
