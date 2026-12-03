// 캘린더 색 목록. 서버 server/src/modules/calendar/calendar.rules.js 와 같게 유지 (서버가 최종 확인)

// 네이버 캘린더처럼 정해진 색만. DB 에는 이름(key)으로 저장
export const COLORS = [
  { key: 'red', label: '빨강', hex: '#e5484d' },
  { key: 'orange', label: '주황', hex: '#f76b15' },
  { key: 'yellow', label: '노랑', hex: '#e2a400' },
  { key: 'green', label: '초록', hex: '#30a46c' },
  { key: 'teal', label: '청록', hex: '#12a594' },
  { key: 'sky', label: '하늘', hex: '#0090ff' },
  { key: 'blue', label: '파랑', hex: '#3e63dd' },
  { key: 'purple', label: '보라', hex: '#8e4ec6' },
  { key: 'pink', label: '분홍', hex: '#e93d82' },
  { key: 'brown', label: '갈색', hex: '#a07553' },
  { key: 'gray', label: '회색', hex: '#8b8d98' },
];
export const colorHex = (key) => (COLORS.find((c) => c.key === key) ?? COLORS[6]).hex;


// 공개 범위. 고치기·지우기는 언제나 만든 사람만
export const VISIBILITY = [
  { key: 'private', icon: 'lock', label: '나만', shared: '' },
  { key: 'people', icon: 'user', label: '직원 선택', shared: '직원 공유' },
  { key: 'teams', icon: 'team', label: '팀 선택', shared: '팀 공유' },
  { key: 'all', icon: 'globe', label: '전체', shared: '전체 공유' },
];
export const visibilityLabel = (key) => VISIBILITY.find((o) => o.key === key)?.label ?? '';
export const sharedLabel = (key) => VISIBILITY.find((o) => o.key === key)?.shared ?? '';
