-- 구글 캘린더 연동: 사람마다 연결한 구글 계정 하나
-- npm run db:migrate 로 실행. 새로 설치하면 schema.sql 에 들어 있다.
USE team_chat;

-- refresh_token: 구글이 준 "다시 받기 표". 이걸로 1시간짜리 출입증(access token)을 계속 새로 받는다
-- 그대로 두면 DB 를 본 사람이 남의 캘린더를 열 수 있어서 서버에서 잠가(AES-256-GCM) 넣는다
CREATE TABLE google_accounts (
  user_id        INT PRIMARY KEY,
  google_email   VARCHAR(255) NULL,                       -- 어느 구글 계정인지 화면에 보여 주기용
  refresh_token  TEXT NOT NULL,                           -- 잠근 값 (iv.tag.내용, base64)
  scope          VARCHAR(500) NOT NULL,                   -- 허락받은 범위
  connected_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
