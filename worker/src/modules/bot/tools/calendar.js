import { registerTool } from './registry.js';
import { apiAs, ToolError } from '../internal.js';
import { getEvent } from '../../calendar/calendar.service.js';
import { COLORS } from '../../calendar/calendar.rules.js';

// 캘린더 도구. 기존 /api/calendar · /api/google API 를 요청한 사람으로 (고치기·지우기는 만든 사람만 — 서버 규칙 그대로)
const DATE = (what) => ({ type: 'string', description: `${what} (YYYY-MM-DD)` });
const EVENT_FIELDS = {
  title: { type: 'string', description: '제목 (100자까지)' },
  date: DATE('시작하는 날'),
  endDate: DATE('끝나는 날 (비우면 시작하는 날). 시각 일정도 여러 날 가능 — 예: 12/15 09:00 ~ 12/17 18:00'),
  allDay: { type: 'boolean', description: '종일 일정이면 true (기본), 시각이 있으면 false' },
  start: { type: 'string', description: '시작 시각 HH:MM (allDay=false 일 때)' },
  end: { type: 'string', description: '끝 시각 HH:MM (allDay=false 일 때, 같은 날)' },
  color: { type: 'string', enum: COLORS, description: '색 (기본 blue)' },
  memo: { type: 'string', description: '메모 (500자까지)' },
  visibility: { type: 'string', enum: ['private', 'people', 'teams', 'all'], description: '공개 범위: private 나만(기본) / people 고른 직원 / teams 고른 팀 / all 전체' },
  shareUsers: { type: 'array', items: { type: 'integer' }, description: 'visibility=people 일 때 사람 id 목록 (find_people)' },
  shareTeams: { type: 'array', items: { type: 'string' }, description: 'visibility=teams 일 때 부서 이름 목록' },
};
const VIS_LABEL = { private: '나만', people: '고른 직원', teams: '고른 팀', all: '전체' };

function eventBody(a) {
  const body = { title: a.title, date: a.date, allDay: a.allDay !== false, color: a.color, memo: a.memo, visibility: a.visibility ?? 'private' };
  body.endDate = a.endDate ?? a.date;
  if (!body.allDay) Object.assign(body, { start: a.start, end: a.end });
  if (body.visibility === 'people') body.shareUsers = a.shareUsers ?? [];
  if (body.visibility === 'teams') body.shareTeams = a.shareTeams ?? [];
  return body;
}
const multi = (e) => e.endDate && e.endDate !== e.date;
const whenText = (e) =>
  e.allDay === false ? (multi(e) ? `${e.date} ${e.start} ~ ${e.endDate} ${e.end}` : `${e.date} ${e.start}~${e.end}`) : multi(e) ? `${e.date} ~ ${e.endDate} (종일)` : `${e.date} (종일)`;
const eventLines = (e) => [`제목: ${e.title}`, `날짜: ${whenText(e)}`, `공개: ${VIS_LABEL[e.visibility] ?? e.visibility}${e.shareTeams?.length ? ` (${e.shareTeams.join(', ')})` : ''}`, ...(e.memo ? [`메모: ${e.memo}`] : [])];

registerTool({
  name: 'list_events',
  description: '캘린더 일정 보기 (내 일정 + 나에게 공개된 남의 일정, 한 번에 62일까지).',
  params: { from: DATE('이 날부터'), to: DATE('이 날까지') },
  required: ['from', 'to'],
  async run({ user }, { from, to }) {
    const { events } = await apiAs(user, 'GET', `/calendar/events?from=${from}&to=${to}`);
    return {
      data: events.slice(0, 60).map((e) => ({ id: e.id, title: e.title, date: e.date, endDate: e.endDate, allDay: e.allDay, start: e.start, end: e.end, mine: e.mine, owner: e.owner.nickname, memo: e.memo })),
    };
  },
});

registerTool({
  name: 'create_event',
  description: '내 캘린더에 일정 추가.',
  params: EVENT_FIELDS,
  required: ['title', 'date'],
  write: true,
  async confirm(_ctx, a) {
    return { title: '일정 추가', lines: eventLines(eventBody(a)) };
  },
  async run({ user }, a) {
    const { event } = await apiAs(user, 'POST', '/calendar/events', eventBody(a));
    return { text: `📅 일정을 추가했어요: ${event.title} (${whenText(event)})` };
  },
});

registerTool({
  name: 'update_event',
  description: '내 일정 고치기 (내가 만든 일정만). 바꿀 칸만 보내면 나머지는 그대로예요. eventId 는 list_events 에서.',
  params: { eventId: { type: 'integer', description: '일정 id' }, ...EVENT_FIELDS },
  required: ['eventId'],
  write: true,
  async confirm({ user }, a) {
    const merged = await mergedEvent(user, a);
    return { title: '일정 고치기', lines: eventLines(merged) };
  },
  async run({ user }, a) {
    const { event } = await apiAs(user, 'PATCH', `/calendar/events/${a.eventId}`, await mergedEvent(user, a));
    return { text: `📅 일정을 고쳤어요: ${event.title} (${whenText(event)})` };
  },
});

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000) || 0;
const shiftDays = (d, n) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);

// PATCH 는 전체를 다시 보내야 해서, 지금 값(내 일정만 — getEvent 가 만든 사람 확인)에 바꿀 칸을 덮어씀
async function mergedEvent(user, a) {
  const old = await getEvent(user.id, a.eventId);
  if (!old) throw new ToolError('고칠 수 있는 내 일정이 아니에요.', 404);
  const pick = (k) => (a[k] !== undefined ? a[k] : old[k]);
  return eventBody({
    title: pick('title'),
    date: pick('date'),
    endDate: a.endDate ?? (a.date ? shiftDays(a.date, daysBetween(old.date, old.endDate)) : old.endDate), // 날짜만 옮기면 기간은 그대로
    allDay: pick('allDay'),
    start: pick('start'),
    end: pick('end'),
    color: pick('color'),
    memo: pick('memo'),
    visibility: pick('visibility'),
    shareUsers: a.shareUsers ?? old.shareUsers?.map((u) => u.id),
    shareTeams: a.shareTeams ?? old.shareTeams,
  });
}

registerTool({
  name: 'delete_event',
  description: '내 일정 지우기 (내가 만든 일정만).',
  params: { eventId: { type: 'integer', description: '일정 id' } },
  required: ['eventId'],
  write: true,
  async confirm({ user }, { eventId }) {
    const old = await getEvent(user.id, eventId);
    if (!old) throw new ToolError('지울 수 있는 내 일정이 아니에요.', 404);
    return { title: '일정 지우기', lines: eventLines(old) };
  },
  async run({ user }, { eventId }) {
    await apiAs(user, 'DELETE', `/calendar/events/${eventId}`);
    return { text: '📅 일정을 지웠어요.' };
  },
});

// ── 휴가 (임시): 휴가 신청·결재 저장소가 아직 없어서(2단계) 캘린더 종일 일정으로 등록 ──
const VACATION_TYPES = ['연차', '오전 반차', '오후 반차', '병가', '경조사']; // 화면 workspace/approval.js 와 같게
const HALF = { '오전 반차': ['09:00', '13:00'], '오후 반차': ['14:00', '18:00'] };
function vacationBody(user, a) {
  if (a.to && a.to < a.from) throw new ToolError('끝나는 날이 시작하는 날보다 앞이에요. 날짜를 다시 물어보세요.');
  const half = HALF[a.type];
  if (half && a.to && a.to !== a.from) throw new ToolError('반차는 하루만 쓸 수 있어요. 날짜를 다시 물어보세요.');
  // 공개: 따로 말하지 않으면 내 팀(부서)에, 부서가 없으면 나만
  const visibility = a.visibility ?? (user.department ? 'teams' : 'private');
  return eventBody({
    title: `🌴 ${user.nickname} ${a.type}`,
    date: a.from,
    endDate: a.to ?? a.from,
    allDay: !half,
    start: half?.[0],
    end: half?.[1],
    color: 'green',
    memo: a.reason ?? '',
    visibility,
    shareTeams: a.shareTeams ?? (user.department ? [user.department] : []),
  });
}

registerTool({
  name: 'add_vacation',
  description:
    '휴가를 캘린더 일정으로 등록 ("휴가 올려줘"). 종류와 날짜가 빠졌으면 실행하지 말고 사용자에게 먼저 물어보세요. 결재(휴가신청서)는 아직 연결되지 않았어요.',
  params: {
    type: { type: 'string', enum: VACATION_TYPES, description: '휴가 종류' },
    from: DATE('시작하는 날'),
    to: DATE('끝나는 날 (하루면 비움)'),
    reason: { type: 'string', description: '사유 (선택)' },
    visibility: { type: 'string', enum: ['private', 'teams', 'all'], description: '공개 범위 (기본: 내 팀)' },
    shareTeams: { type: 'array', items: { type: 'string' }, description: 'visibility=teams 일 때 팀 이름 (기본: 내 부서)' },
  },
  required: ['type', 'from'],
  write: true,
  async confirm({ user }, a) {
    return { title: '휴가 등록 (캘린더)', lines: [...eventLines(vacationBody(user, a)), '※ 결재(휴가신청서)는 따로 올려 주세요.'] };
  },
  async run({ user }, a) {
    const { event } = await apiAs(user, 'POST', '/calendar/events', vacationBody(user, a));
    return { text: `🌴 캘린더에 휴가를 올렸어요: ${a.type} ${whenText(event)}\n(결재가 필요하면 전자결재에서 휴가신청서를 올려 주세요.)` };
  },
});

registerTool({
  name: 'google_status',
  description: '내 구글 캘린더·드라이브 연결 상태 (구글 캘린더에 바로 추가할 수 있는지 canAdd).',
  async run({ user }) {
    return { data: await apiAs(user, 'GET', '/google/status') };
  },
});

registerTool({
  name: 'add_google_event',
  description: '내 구글 캘린더에 일정 바로 추가 (구글 계정으로 연결한 경우만 — google_status 의 canAdd).',
  params: {
    title: { type: 'string', description: '제목' },
    date: DATE('날짜'),
    allDay: { type: 'boolean', description: '종일이면 true' },
    endDate: DATE('끝나는 날 (종일)'),
    start: { type: 'string', description: 'HH:MM' },
    end: { type: 'string', description: 'HH:MM' },
    location: { type: 'string', description: '장소' },
    description: { type: 'string', description: '설명' },
  },
  required: ['title', 'date'],
  write: true,
  async confirm(_ctx, a) {
    return { title: '구글 캘린더에 추가', lines: [`제목: ${a.title}`, `날짜: ${whenText({ ...a, allDay: a.allDay !== false })}`, ...(a.location ? [`장소: ${a.location}`] : [])] };
  },
  async run({ user }, a) {
    const allDay = a.allDay !== false;
    const body = { title: a.title, date: a.date, location: a.location, description: a.description, ...(allDay ? { allDay: true, endDate: a.endDate ?? a.date } : { start: a.start, end: a.end }) };
    await apiAs(user, 'POST', '/google/events', body);
    return { text: '구글 캘린더에 추가했어요.' };
  },
});
