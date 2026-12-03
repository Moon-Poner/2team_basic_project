import { createContext, useContext } from 'react';

// 업무 메뉴 시연 데이터 (초안).
// 결재·공지·회의실·캘린더·주간보고·요청은 아직 서버가 없는 "화면만" 기능이라 예시 데이터로 보여 준다.
// 새로 만든 것(예약·휴가 신청·공지·보고)은 이 브라우저 화면에만 잠깐 남고 새로고침하면 처음으로 돌아간다.
// 채팅으로 보내는 카드는 진짜 메시지로 저장된다.
// 모든 이름과 내용은 예시다.

export const DemoContext = createContext(null);
export const useDemo = () => useContext(DemoContext);

// 오늘 날짜 문자열 (YYYY-MM-DD), 화면 표시 ("12월 2일 (수)")
export const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const DAYS = ['일', '월', '화', '수', '목', '금', '토'];
export function dateLabel(key) {
  const [y, m, d] = key.split('-').map(Number);
  const day = DAYS[new Date(y, m - 1, d).getDay()];
  return `${m}월 ${d}일 (${day})`;
}
export function shiftDay(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(y, m - 1, d + n);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

export const MEETING_ROOMS = [
  { id: 'big', name: '대회의실', where: '3층', size: 12 },
  { id: 'a', name: '소회의실 A', where: '3층', size: 6 },
  { id: 'b', name: '소회의실 B', where: '4층', size: 4 },
  { id: 'video', name: '화상회의실', where: '4층', size: 8 },
];

export const EVENT_KINDS = {
  mine: { label: '내 일정', color: '#3e63dd' }, // 실제 저장 (일정마다 색은 사용자가 고름)
  shared: { label: '공유 일정', color: '#64748b' }, // 남이 부서·전체에 공개한 일정 (실제, 보기만)
  meeting: { label: '회의', color: '#3b6fd8' },
  notice: { label: '공지', color: '#d97706' },
  vacation: { label: '휴가', color: '#16a34a' },
  personal: { label: '개인', color: '#9333ea' },
  google: { label: 'Google', color: '#0891b2' }, // 연결한 내 구글 캘린더 (실제)
};

// 처음 시연 데이터 (오늘을 기준으로 날짜를 만든다)
export function initialDemo() {
  const t = todayKey();
  return {
    notices: [
      { id: 1, scope: '전체', must: true, title: '12월 전사 정보보안 교육 안내', author: '최유나 · 인사팀', date: shiftDay(t, -2), read: 18, total: 32, unread: ['박민수', '정우진', '외 12명'], body: '전 직원 대상 정보보안 교육이 진행됩니다.\n· 일시: 이번 주 목요일 오후 3시\n· 장소: 3층 대회의실 (화상 참여 가능)\n· 대상: 전 직원 (필수)', mine: false },
      { id: 2, scope: '전체', must: false, title: '사내 메신저 정기 점검 안내 (금 22:00~24:00)', author: '윤가영 · 경영지원팀', date: shiftDay(t, -3), read: 27, total: 32, unread: ['한지호', '외 4명'], body: '점검 시간에는 메시지가 잠시 늦게 도착할 수 있어요.', mine: true },
      { id: 3, scope: '팀', must: false, title: '프론트엔드팀 코드 리뷰 규칙 변경', author: '한지호 · 프론트엔드팀', date: shiftDay(t, -5), read: 4, total: 4, unread: [], body: 'PR 하나에 리뷰어 2명 이상 승인 후 합치기.', mine: true },
    ],
    approvals: [
      { id: 'A-1201', kind: '휴가신청서', title: '연차 휴가 신청 (12/24 ~ 12/26)', drafter: '한지호 · 프론트엔드팀', date: t, status: '진행', line: ['한지호', '김하늘', '윤가영'], step: 1, fields: [['휴가 종류', '연차'], ['기간', '12/24 ~ 12/26 (3일)'], ['업무 대행', '오세린']], box: 'todo' },
      { id: 'A-1202', kind: '구매요청서', title: '디자인 툴 라이선스 구매', drafter: '오세린 · 디자인팀', date: t, status: '진행', line: ['오세린', '김하늘', '윤가영'], step: 1, fields: [['금액', '480,000원'], ['사유', '연간 라이선스 갱신']], box: 'todo' },
      { id: 'A-1130', kind: '지출결의서', title: '프론트엔드팀 11월 회식비', drafter: '오세린 · 프론트엔드팀', date: shiftDay(t, -1), status: '진행', line: ['오세린', '김하늘', '윤가영'], step: 1, fields: [['금액', '320,000원']], box: 'todo' },
      { id: 'A-1119', kind: '휴가신청서', title: '반차 신청 (오후)', drafter: '나', date: shiftDay(t, -13), status: '승인', line: ['나', '김하늘'], step: 2, fields: [['휴가 종류', '오후 반차']], box: 'mine' },
    ],
    leave: { total: 15, used: 4.5 },
    bookings: [
      { id: 1, room: 'big', date: t, start: 10, end: 11, title: '주간 전체 회의', who: '정우진', mine: false },
      { id: 2, room: 'a', date: t, start: 14, end: 16, title: '채팅 프로젝트 회의', who: '나', mine: true },
      { id: 3, room: 'video', date: t, start: 15, end: 16, title: '신입 면접', who: '최유나', mine: false },
    ],
    events: [
      { id: 1, date: shiftDay(t, 1), time: '11:00', title: '협력사 화상 미팅 (화상회의실)', kind: 'meeting' },
      { id: 2, date: shiftDay(t, 1), time: '15:00', title: '전사 정보보안 교육', kind: 'notice' },
      { id: 3, date: shiftDay(t, 5), time: '종일', title: '한지호 연차', kind: 'vacation' },
      { id: 4, date: shiftDay(t, 8), time: '19:00', title: '팀 송년회', kind: 'personal' },
    ],
    reports: [
      { who: '박민수', team: '백엔드팀', submitted: true, done: 'REST API 명세 초안, 소켓 이벤트 정리', next: '메시지 저장 API 개발' },
      { who: '이서연', team: '디자인팀', submitted: true, done: '채팅 UI 컬러 팔레트', next: '모바일 화면 시안' },
      { who: '한지호', team: '프론트엔드팀', submitted: true, done: '채팅방 목록 화면', next: '읽음 표시 연결' },
      { who: '나', team: '', submitted: false, done: '', next: '' },
    ],
    requests: [
      { id: '수신-0412', dir: '수신', title: '2027년 유지보수 계약 갱신 요청', from: '한별시스템(주)', date: shiftDay(t, -2), status: '검토중', files: ['계약갱신_요청서.pdf', '2027_견적서.xlsx'], body: '현재 유지보수 계약이 이번 달 말 만료되어 2027년 계약 갱신을 요청드립니다. 견적서를 첨부하오니 검토 후 회신 부탁드립니다.' },
      { id: '발신-0398', dir: '발신', title: '사내 메신저 구축 관련 협조 요청', from: '다온테크', date: shiftDay(t, -4), status: '발송완료', files: [], body: '메신저 구축 일정 협조를 요청드립니다.' },
      { id: '수신-0377', dir: '수신', title: '정보보호 실태 점검 결과 통보', from: '새솔시 정보통신과', date: shiftDay(t, -6), status: '접수', files: ['점검결과.pdf'], body: '정보보호 실태 점검 결과를 통보합니다.' },
    ],
    status: '근무중',
  };
}

// 상태 표시 (TeamTalk 시안: 근무중 · 회의중 · 외근중 · 휴가)
export const STATUSES = [
  { id: '근무중', dot: '#16a34a' },
  { id: '회의중', dot: '#d97706' },
  { id: '외근중', dot: '#3b6fd8' },
  { id: '휴가', dot: '#9ca3af' },
];
