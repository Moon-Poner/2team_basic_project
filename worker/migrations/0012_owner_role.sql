-- 권한 3단계 (2026-12-11 팀 결정): owner 최종 관리자 / admin 관리자(운영자) / user 일반 (+ bot)
--   users.role 은 CHECK 가 없는 글자 칸이라 칸은 그대로, 값만 'owner' 가 새로 생김 (설명: worker/src/lib/roles.js)
--   최종 관리자: 관리자가 하는 일 전부 + 관리자 지정 · 해제(PUT /api/admin/users/:id/role), 약관 · 정책, 사용자 차단
--   지금 있는 관리자 중 가장 먼저 만든 한 명을 최종 관리자로 (관리자가 없으면 아무도 안 바뀜 → 서버 D1 콘솔에서 지정)
UPDATE users SET role = 'owner'
WHERE id = (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1)
  AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'owner');
