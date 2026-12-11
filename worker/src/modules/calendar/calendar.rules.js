// 캘린더 입력 규칙 (서버가 최종 확인). 색 목록은 화면 client/src/calendar/calendarOptions.js 와 같게 유지

// 네이버 캘린더처럼 정해진 색만 (이름으로 저장 → 나중에 다크 모드 등에서 실제 색을 바꾸기 쉬움)
export const COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'sky', 'blue', 'purple', 'pink', 'brown', 'gray'];

// 공개 범위: 나만 / 고른 직원 / 고른 팀(부서) / 전체
export const VISIBILITY = ['private', 'people', 'teams', 'all'];
export const MAX_SHARE_PEOPLE = 50;
export const MAX_SHARE_TEAMS = 20;

export const MAX_EVENTS_PER_USER = 5000;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

export function isDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return y >= 2000 && y <= 2100 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

// 조회 범위 from~to (둘 다 포함, 최대 62일)
export function checkRange(from, to) {
  if (!isDate(from) || !isDate(to)) throw badRequest('날짜는 YYYY-MM-DD 로 보내 주세요.');
  if (to < from) throw badRequest('끝 날짜가 시작 날짜보다 앞이에요.');
  if (daysBetween(from, to) > 62) throw badRequest('한 번에 62일까지만 볼 수 있어요.');
}

// 일정 입력 → DB 에 넣을 값. 틀리면 400
// { title, date, endDate, allDay, start, end, color, memo }
export function cleanEvent(input) {
  const v = input ?? {};
  const title = typeof v.title === 'string' ? v.title.trim() : '';
  if (!title) throw badRequest('일정 제목을 적어 주세요.');
  if (title.length > 100) throw badRequest('제목은 100자까지예요.');
  if (!isDate(v.date)) throw badRequest('날짜를 골라 주세요.');
  const memo = typeof v.memo === 'string' ? v.memo.trim() : '';
  if (memo.length > 500) throw badRequest('메모는 500자까지예요.');
  const color = v.color === undefined ? 'blue' : v.color;
  if (!COLORS.includes(color)) throw badRequest('정해진 색 중에서 골라 주세요.');
  const visibility = v.visibility === undefined ? 'private' : v.visibility;
  if (!VISIBILITY.includes(visibility)) throw badRequest('공개 범위는 나만·직원·팀·전체 중에서 골라 주세요.');
  // 직원 선택: 사람 id 목록 / 팀 선택: 부서 이름 목록 (있는 사람·부서인지는 service 에서 DB 로 확인)
  let shareUsers = [];
  let shareTeams = [];
  if (visibility === 'people') {
    if (!Array.isArray(v.shareUsers)) throw badRequest('공개할 직원을 골라 주세요.');
    shareUsers = [...new Set(v.shareUsers.map(Number))].filter((n) => Number.isSafeInteger(n) && n > 0);
    if (shareUsers.length === 0) throw badRequest('공개할 직원을 한 명 이상 골라 주세요.');
    if (shareUsers.length > MAX_SHARE_PEOPLE) throw badRequest(`직원은 ${MAX_SHARE_PEOPLE}명까지 고를 수 있어요.`);
  }
  if (visibility === 'teams') {
    if (!Array.isArray(v.shareTeams)) throw badRequest('공개할 팀을 골라 주세요.');
    shareTeams = [...new Set(v.shareTeams.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim()))];
    if (shareTeams.length === 0) throw badRequest('공개할 팀을 하나 이상 골라 주세요.');
    if (shareTeams.length > MAX_SHARE_TEAMS || shareTeams.some((t) => t.length > 50)) throw badRequest(`팀은 ${MAX_SHARE_TEAMS}개까지 고를 수 있어요.`);
  }

  const endDate = v.endDate ?? v.date;
  if (!isDate(endDate)) throw badRequest('끝나는 날을 골라 주세요.');
  if (endDate < v.date) throw badRequest('끝나는 날이 시작하는 날보다 앞이에요.');
  if (daysBetween(v.date, endDate) > 365) throw badRequest('일정은 1년까지만 넣을 수 있어요.');
  // 시각 일정도 여러 날 가능 (예: 12/15 09:00 ~ 12/17 18:00). 같은 날이면 끝 시각이 시작보다 늦어야 함
  if (v.allDay === false) {
    if (!TIME_RE.test(v.start ?? '') || !TIME_RE.test(v.end ?? '')) throw badRequest('시작·끝 시각을 골라 주세요.');
    if (endDate === v.date && v.end <= v.start) throw badRequest('끝나는 시각이 시작보다 늦어야 해요.');
    return { title, start_date: v.date, end_date: endDate, all_day: false, start_time: v.start, end_time: v.end, color, memo, visibility, shareUsers, shareTeams };
  }
  return { title, start_date: v.date, end_date: endDate, all_day: true, start_time: null, end_time: null, color, memo, visibility, shareUsers, shareTeams };
}
