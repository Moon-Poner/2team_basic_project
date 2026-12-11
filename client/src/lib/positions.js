// 직책 (2026-12-11, 서버 0014_positions.sql)
//   title    화면에 보이는 직책 이름 (대리 · 과장 … 최종 관리자가 관리하는 목록)
//   position 팀원 · 팀장급 ('사원' | '팀장') — 결재선 자동 채움 · 전결 · 주간보고 확인은 이걸로 판단
export const titleOf = (p) => p?.title ?? p?.position ?? '';
export const isLead = (p) => p?.position === '팀장';
export const LEVEL_LABEL = { 사원: '팀원', 팀장: '팀장급' };
