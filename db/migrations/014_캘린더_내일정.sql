-- 캘린더: 내 일정 (추가·수정·삭제, 색, 공개 범위)
-- npm run db:migrate 로 실행. 새로 설치하면 schema.sql 에 들어 있다.
USE team_chat;

-- 일정. 공개 범위: private(나만) / people(고른 직원) / teams(고른 팀) / all(전체). 고치기·지우기는 만든 사람만
-- 종일 일정은 여러 날 가능, 시간 일정은 하루 안에서만
CREATE TABLE calendar_events (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  user_id     INT NOT NULL,
  title       VARCHAR(100) NOT NULL,
  start_date  DATE NOT NULL,
  end_date    DATE NOT NULL,                              -- 마지막 날 (포함). 하루짜리면 start_date 와 같음
  all_day     BOOLEAN NOT NULL DEFAULT TRUE,
  start_time  CHAR(5) NULL,                               -- 'HH:MM' (종일이면 NULL)
  end_time    CHAR(5) NULL,
  color       VARCHAR(10) NOT NULL DEFAULT 'blue',        -- 정해진 색 이름 (red·orange·…·gray)
  memo        VARCHAR(500) NOT NULL DEFAULT '',
  visibility  VARCHAR(10) NOT NULL DEFAULT 'private',    -- private / people / teams / all
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  KEY idx_cal_user_range (user_id, start_date, end_date),
  KEY idx_cal_shared_range (visibility, start_date, end_date)
);

-- 공개 범위 "직원 선택": 이 일정을 볼 수 있는 직원
CREATE TABLE calendar_event_users (
  event_id  INT NOT NULL,
  user_id   INT NOT NULL,
  PRIMARY KEY (event_id, user_id),
  KEY idx_ceu_user (user_id),
  FOREIGN KEY (event_id) REFERENCES calendar_events(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 공개 범위 "팀 선택": 이 일정을 볼 수 있는 팀(부서). 부서 이름이 바뀌면 같이 바뀌고, 부서가 없어지면 빠짐
CREATE TABLE calendar_event_departments (
  event_id    INT NOT NULL,
  department  VARCHAR(50) NOT NULL,
  PRIMARY KEY (event_id, department),
  KEY idx_ced_department (department),
  FOREIGN KEY (event_id) REFERENCES calendar_events(id) ON DELETE CASCADE,
  FOREIGN KEY (department) REFERENCES departments(name) ON UPDATE CASCADE ON DELETE CASCADE
);
