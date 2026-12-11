// 권한 단계 (2026-12-11 팀 결정)
//   owner  최종 관리자: 관리자가 하는 일 전부 + 관리자 지정 · 해제, 약관 · 비밀번호 정책, 사용자 차단
//   admin  관리자(운영자): 사람 관리(부서 · 직책 · 임시 비밀번호), 부서 관리, 회의실 관리, 전체 공지 …
//   user   일반 직원 / bot  AI 봇 계정 (로그인 못 함)
// 팀장 · 사원은 권한 단계가 아니라 직책(users.position) — 결재선 · 주간보고 확인에 쓰임
// "관리자 이상"인지는 꼭 isAdmin · ADMIN_ROLES_SQL 로 확인 (role === 'admin' 으로 보면 최종 관리자가 빠짐)
export const ROLES = ['user', 'admin', 'owner'];
export const isAdmin = (user) => user?.role === 'admin' || user?.role === 'owner';
export const isOwner = (user) => user?.role === 'owner';
export const ADMIN_ROLES_SQL = "('admin', 'owner')"; // SQL: role IN ${ADMIN_ROLES_SQL}
