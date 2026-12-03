-- 구글 캘린더 "주소로 연결": 사람마다 iCal 비공개 주소 하나 (보기만, 구글 콘솔 설정 없이 쓰는 방법)
-- npm run db:migrate 로 실행. 새로 설치하면 schema.sql 에 들어 있다.
USE team_chat;

-- 비공개 주소는 아는 사람 누구나 그 캘린더 전체를 볼 수 있는 "비밀번호" 같은 값이라 서버에서 잠가(AES-256-GCM) 넣는다
CREATE TABLE calendar_feeds (
  user_id       INT PRIMARY KEY,
  url           TEXT NOT NULL,                            -- 잠근 값 (iv.tag.내용, base64)
  connected_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
