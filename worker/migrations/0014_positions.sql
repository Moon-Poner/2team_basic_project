-- 직책 목록 (2026-12-11): 회사마다 직책이 달라서 최종 관리자가 관리 (관리자 페이지 '조직' 탭)
--   positions.name  직책 이름 (사원 · 대리 · 과장 · 파트장 …)
--   positions.level 그 직책이 결재 · 주간보고에서 어떤 쪽인지: '사원' 팀원 / '팀장' 팀장급
--                   (결재선 자동 채움 · 전결 규칙 · 주간보고 확인은 예전처럼 users.position(사원 · 팀장)으로 판단)
--   users.title     사람의 직책 이름 (positions.name, 이름을 바꾸면 같이 바뀜). 사람에게 직책을 주면 서버가
--                   users.position 도 그 직책의 level 로 맞춤 → 기존 로직은 그대로
-- users.position 에 걸린 CHECK('사원','팀장')는 표를 새로 만들어야 풀려서 그대로 두고 칸을 하나 더 씀
CREATE TABLE positions (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  level       TEXT NOT NULL DEFAULT '사원' CHECK (level IN ('사원', '팀장')),
  sort_order  INTEGER NOT NULL DEFAULT 0
);
INSERT INTO positions (name, level, sort_order) VALUES ('사원', '사원', 1), ('팀장', '팀장', 2);

ALTER TABLE users ADD COLUMN title TEXT NULL REFERENCES positions(name) ON UPDATE CASCADE ON DELETE SET NULL;
UPDATE users SET title = position WHERE position IN ('사원', '팀장');
