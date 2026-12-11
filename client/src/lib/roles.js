// 권한 단계 (서버 worker/src/lib/roles.js 와 같게, 2026-12-11 팀 결정)
//   owner 최종 관리자 · admin 관리자(운영자) · user 일반. 팀장 · 사원은 권한이 아니라 직책(position)
// "관리자 이상"인지는 꼭 isAdmin 으로 (role === 'admin' 으로 보면 최종 관리자가 빠짐)
export const isAdmin = (user) => user?.role === 'admin' || user?.role === 'owner';
export const isOwner = (user) => user?.role === 'owner';
export const ROLE_LABEL = { owner: '최종 관리자', admin: '관리자', user: '일반' };
export const roleLabel = (role) => ROLE_LABEL[role] ?? '';
