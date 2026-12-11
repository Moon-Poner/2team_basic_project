-- 관리자 작업 기록 (2026-12-11, 관리자 페이지 '로그' 탭) — 누가 언제 무엇을 바꿨는지
--   actor_name: 그때 이름을 같이 남김 (사람이 지워져도 기록은 읽히게)
--   action: role · position · department · temp_password · dept_create · dept_rename · dept_order · dept_delete · cleanup
--   target: 대상 (사람 "김테스트 (@test1)" · 부서 이름 · 정리 작업 이름), detail: "일반 → 관리자" 처럼 바뀐 내용
CREATE TABLE admin_audit (
  id          INTEGER PRIMARY KEY,
  actor_id    INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
  actor_name  TEXT NOT NULL,
  action      TEXT NOT NULL,
  target      TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now', '+9 hours'))
);
CREATE INDEX idx_admin_audit_time ON admin_audit (id);
