# 2team_basic_project — TeamTalk (사내 협업 메신저)

KDT 풀스택 4회차 기본 프로젝트 2팀 · 주제: **실시간 채팅 웹 애플리케이션** (회사에서 쓰는 채팅)

팀원 시안(TeamTalk·화면 시안·WorkFlow Talk)과 필수 기능 베이스를 합친 **초안**이에요. 이 위에서 각자 기능을 맡아 보완해요.
- **메인 페이지 = 메신저** (`/`): 왼쪽 메뉴 · 가운데 대화/오늘/업무 · 오른쪽 정보·📁 드라이브 패널
- **드라이브·편집기 페이지** (`/drive`): 폴더 관리·편집기, 채팅은 오른쪽 아래 💬 팝업
- 화면마다 **실제**(서버와 연결) / **시연**(예시 데이터, 새로고침하면 처음으로) 표시가 있어요

> 원래 팀 저장소 README(과제 목표)는 맨 아래 [과제 목표](#과제-목표-팀-readme-원본)에 그대로 두었어요.

## 진행 상황

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | 폴더 구조, 서버·화면 뼈대, DB 테이블 | ✅ |
| 2 | 회원가입·로그인 (JWT) | ✅ |
| 3 | 채팅방 만들기·목록·입장 | ✅ |
| 4 | 실시간 메시지 + 저장·이전 대화 | ✅ |
| 5 | 읽음 숫자 + 안 읽은 개수 알림 | ✅ |
| 6 | 반응형 화면 | ✅ |
| 7 | 읽음 확인(누가 읽었는지), 메시지 수정·삭제, 반응(이모지), 프로필 동그라미 | ✅ |
| 8 | 내 프로필: 사진 올리기·지우기, 이름·부서 수정 (바꾸면 모두의 화면에 바로 반영) | ✅ |
| 9 | 공유 드라이브 기본: 폴더 트리, 파일 올리기(여러 개·끌어다 놓기)·내려받기·이름 바꾸기·옮기기, 휴지통, 활동 기록 / 부서 목록 | ✅ |
| 10 | 드라이브 권한: 폴더별 보기·편집·관리 (사람·부서·전체), 위 폴더에서 상속·끊기(🔒), 관리자 / 내려받기 서명 주소 | ✅ |
| 11 | 채팅 연결: 📎 파일 카드 메시지(드라이브에서 고르기·컴퓨터에서 올려서 공유, **여는 사람 권한**으로 🔒), 파일 알림(그 폴더를 볼 수 있는 사람에게만) | ✅ |
| 12 | AI 봇: 🤖 봇 1:1 방·단체방 `@봇`, 드라이브 문서에서 찾아 Claude 가 답 + 출처 카드, **볼 수 있는 문서만**(봇 허용 폴더), 키 없으면 찾은 문서만 | ✅ |
| 13 | **메인 메신저 초안**: TeamTalk식 3단 화면, 📁 물풍선 드라이브 패널(파일·폴더 끌어다 공유, 폴더 카드), 입력칸 `/` 명령 → 업무 카드(휴가·회의실·주간보고·공지), 업무 메뉴 6개(공지·결재/휴가·회의실·캘린더·주간보고·요청, 시연 데이터) — `client/src/workspace/` | 초안 |
| 🧪 | 편집기 시험판 A (이 초안에 포함, `/drive` 페이지): VS Code 같은 화면(왼쪽 폴더·파일 탐색기, 가운데 탭·좌우/위아래 최대 6칸 나누기), 글·사진·PDF·엑셀 편집, 워드·PPT·svg 보기 — `client/src/editors/README.md` | 시험 중 |

## 화면

**메인 화면은 메신저**(`/`), **드라이브·편집기는 다른 페이지**(`/drive`)예요. 위쪽 메뉴의 "메신저" / "📁 드라이브 · 편집기"로 오가요.

### 메인 (메신저) — `client/src/workspace/`

| 위치 | 내용 | 상태 |
|---|---|---|
| 왼쪽 | 🏠 오늘 · 🤖 AI 봇 · 📁 드라이브 · 업무 메뉴 · 채널(만들기·참여·안 읽은 수) · 1:1 대화 · 내 상태 | 채널·봇 실제, 1:1·검색·상태는 화면만 |
| 가운데 "오늘" (`/`) | 안 읽은 메시지·결재 대기·공지·오늘 일정 요약 | 안 읽은 메시지 실제, 나머지 시연 |
| 가운데 대화 (`/rooms/:id`) | 실시간 채팅 (아래 메시지 설명과 같음) | 실제 |
| 오른쪽 패널 | ℹ️ 정보(참여자·공유된 자료) / 📁 드라이브. 패널을 닫으면 대화 오른쪽 아래에 📁 **물풍선** → 누르면 패널이 옆에 붙어 열려 메시지를 가리지 않음 | 실제 |
| 드라이브 패널 | 파일·폴더를 **대화창으로 끌어다 놓으면 카드**로 공유 (휴대폰은 "공유" 버튼). 폴더 카드도 파일 카드처럼 **여는 사람 권한**으로 확인 | 실제 |
| 입력칸 `/` | `/휴가` `/회의실` `/주간보고` `/공지` → 입력창 → **업무 카드 메시지**, `/봇` → `@봇 ` | 카드는 실제 메시지 |
| 업무 메뉴 (`/w/:메뉴`) | 공지(읽음 확인) · 결재/휴가(결재선·승인/반려, 남은 연차) · 회의실 예약(시간표) · 캘린더(월) · 주간보고(제출 현황) · 요청(공문 수신·발신) | 시연. "채팅방에 알리기"를 고르면 진짜 카드 |

`/회의실`로 예약하면 회의실 시간표·캘린더·오늘 일정에, `/휴가`로 신청하면 결재함·캘린더에 같이 보여요 (시연 데이터, `workspace/demoData.js`).

### 드라이브 · 편집기 페이지 / 채팅 팝업


| | 넓은 화면 (768px 이상) | 좁은 화면 (모바일) |
|---|---|---|
| 드라이브 (`/drive`, 첫 화면) | 왼쪽 폴더 트리 + 가운데 파일 목록 | 파일 목록만 (위쪽 경로 › 로 이동) |
| 채팅 팝업 | 오른쪽 아래 380px 창: 방 목록 ↔ 대화 (← 로 목록, — 로 내리기) | 화면 전체로 열림 |

- 채팅 팝업은 페이지를 옮겨도 유지되고, 새로고침해도 열림 상태·보던 방을 기억해요 (브라우저 저장)
- 💬 버튼의 빨간 배지 = 안 읽은 메시지 수, 방 목록의 배지 = 방별 안 읽은 수
- 메시지: 내 글은 오른쪽(파란색), 남의 글은 왼쪽(이름·부서), 입장·퇴장 안내는 가운데
- 메시지 옆 노란 숫자 = 아직 안 읽은 사람 수
- 팝업에 떠 있지 않은 방에 새 메시지가 오면 💬 버튼 위에 알림 (누르면 팝업이 그 방으로 열림)
- 노란 숫자를 누르면 **읽은 사람** 창 (프로필 + 이름·부서)
- **드라이브** (`/drive`): 왼쪽 폴더 트리, 가운데 파일 목록. 파일 이름을 누르면 내려받기, 행을 우클릭(또는 ⋯)하면 내려받기·이름 바꾸기·옮기기·휴지통으로. 파일을 끌어다 놓으면 그 폴더에 올라감 (한 번에 20개, 하나 50MB까지, 실행 파일 금지). 휴지통에서 복원·영구 삭제. **폴더 권한(10단계)**: 내가 볼 수 있는 폴더만 보이고, 등급(보기·편집·관리)에 따라 버튼·메뉴가 달라짐. 관리 권한이 있으면 🔐 권한 설정 창에서 사람·부서·전체에게 등급을 주고, "위 폴더 권한 이어받기"를 끄면 🔒 (그 목록에 있는 사람만). 맨 위 폴더는 관리자만 만듦
- 부서는 목록에서 고름 (회원가입·프로필). 10단계 폴더 권한의 기준
- 상단 오른쪽 내 이름을 누르면 **내 프로필** (`/profile`): 사진 올리기·지우기, 이름·부서 수정. 사진은 화면에서 가운데를 정사각형으로 잘라 256px JPEG로 줄여 올림
- 프로필: 사진이 없으면 이름 첫 글자 + 사람마다 정해진 색 (`components/users/Avatar.jsx`). 같은 사람이 5분 안에 이어 보낸 글은 프로필·이름을 한 번만
- 메시지 메뉴: **PC는 말풍선 우클릭**(그 자리에 뜸), **휴대폰은 탭**(말풍선 아래에 뜸). 반응 6개(👍 ❤️ 😂 😮 😢 🙏) · 읽음 확인 · 복사 · (내 글만) 수정 · 삭제. 다른 곳을 누르거나 Esc·스크롤하면 닫힘. 마우스 왼쪽 클릭은 글자 선택용
- 반응 칩을 누르면 같은 반응 추가/취소
- 움직임: 새 메시지·메뉴·반응·읽은 사람 창·알림이 슬라이드로 나타남, 참여자 목록(👥)은 열고 닫을 때 높이가 부드럽게 바뀜, 채팅 팝업은 아래에서 떠오르고 방 ↔ 목록은 옆으로 밀려 들어옴. 시스템의 "동작 줄이기"를 켜면 효과 없음
- 수정한 글은 "(수정됨)", 지운 글은 "삭제된 메시지예요."로 자리가 남아요

## 기술

| 영역 | 기술 |
|---|---|
| 화면 | React 19 (Vite), React Router, socket.io-client |
| 서버 | Node.js + Express 5 (REST API) |
| 실시간 | **WebSocket** — Socket.IO 4 로 구현 (Express와 같은 서버·포트 3000) → [아래 설명](#백엔드-및-통신-rest-api--websocket) |
| DB | MySQL 8.4 (mysql2) |
| 로그인 | JWT + bcryptjs (토큰은 브라우저 localStorage에 저장) |

## 백엔드 및 통신 (REST API + WebSocket)

과제 목표 3번 "백엔드 및 통신"을 이렇게 구현했어요. 서버 하나(Node.js, 포트 3000)가 **REST API**와 **WebSocket 서버**를 같이 맡아요.

| 과제 항목 | 구현 | 위치 |
|---|---|---|
| Node.js REST API 구축 | Express 5. 로그인·회원가입, 채팅방, 지난 메시지, 사용자·프로필, 부서, 공유 드라이브, AI 봇 | `server/src/modules/<기능>/*.routes.js` · [REST API 문서](docs/REST-API.md) |
| **WebSocket 서버 구현** | Socket.IO 4 서버를 Express 와 같은 http 서버에 붙임. 실시간 메시지, 읽음 표시, 알림, 반응·수정·삭제, 드라이브 변경 알림 | `server/src/socket/` · [소켓 이벤트 문서](docs/소켓-이벤트.md) |
| 데이터베이스 연동 및 메시지 저장 | MySQL 8.4 (mysql2). 소켓으로 받은 메시지를 **DB 에 먼저 저장한 뒤** 방 사람들에게 보냄 | `server/src/db.js` · `db/schema.sql` |

### 무엇을 REST 로, 무엇을 WebSocket 으로?

| | REST API (HTTP) | WebSocket (Socket.IO) |
|---|---|---|
| 방식 | 화면이 물어보면 서버가 한 번 답함 | 연결을 계속 열어 두고 **서버가 먼저** 보낼 수 있음 |
| 맡는 일 | 로그인, 방 목록·만들기, **지난 메시지 불러오기**, 파일 올리기·내려받기, 프로필 | **새 메시지 보내기·받기**, 읽음 숫자, 새 메시지 알림, 반응, 수정·삭제, 드라이브 변경 알림 |
| 예 | `GET /api/rooms/3/messages` | 보내기 `message:send` → 서버가 저장 → 방 사람 모두에게 `message:new` |

### Socket.IO 와 WebSocket 의 관계

- **Socket.IO 는 WebSocket 위에 만든 라이브러리**예요. 실제 메시지는 WebSocket 연결로 오가고, Socket.IO 가 그 위에 자동 재연결, 방(room) 단위로 보내기, 응답 확인(ack)을 더해 줘요.
- 연결 순서 (Socket.IO 기본 동작, 우리 서버에서 확인함):

```text
① HTTP 롱폴링으로 먼저 연결   GET /socket.io/?EIO=4&transport=polling      → 연결 번호(sid) 받음
② WebSocket 으로 업그레이드    GET /socket.io/?EIO=4&transport=websocket&sid=…  (Upgrade: websocket)
                               ← 101 Switching Protocols
③ 이후 모든 실시간 메시지는 WebSocket 으로만 (폴링은 닫힘)
   WebSocket 이 막힌 네트워크면 폴링으로 계속 동작 (채팅이 끊기지 않게)
```

- 확인하는 법: 브라우저 개발자 도구 → **Network → WS** 탭 → `socket.io/?…transport=websocket` (상태 101) → **Messages** 에서 `message:send`, `message:new` 가 오가는 것을 볼 수 있어요.
- 참고: Socket.IO 는 자기 형식으로 메시지를 감싸서, 일반 WebSocket 클라이언트(`new WebSocket(…)`)로는 바로 붙을 수 없고 `socket.io-client` 로 연결해요.

### 메시지 하나가 가는 길

```text
[보내는 화면] --(WebSocket) message:send--> [서버] 로그인·방 참여 확인 → MySQL messages 에 저장
                                              ├─(WebSocket) message:new ──────> 그 방을 보고 있는 화면들
                                              └─(WebSocket) notify:message ───> 방 참여자 (안 읽은 수 +1, 알림)
[다른 화면] 방을 보고 읽으면 --(WebSocket) message:read--> 서버가 책갈피 저장 → read:update 로 읽음 숫자 갱신
[새로고침·재연결] --(REST) GET /api/rooms/:id/messages--> DB 에서 지난 메시지 불러오기
```

- 연결할 때 로그인 표(JWT)를 함께 보내고, 서버가 확인한 뒤에만 연결돼요 (`server/src/socket/index.js`).

## 폴더 구조

```text
client/                 React 화면 (localhost:5173)
  src/pages/            화면 단위 (드라이브, 로그인, 가입, 프로필, 상태)
  src/chat/             채팅 팝업 (ChatWidget, 방 목록 RoomList, 대화 ChatRoom, 팝업 상태 ChatWidgetProvider)
  src/components/drive/ 드라이브 부품 (폴더 트리, 이름·옮기기 창)
  src/components/common/ 공용 부품 (떠 있는 메뉴 ContextMenu, 가운데 창 Dialog)
  src/components/messages/  메시지 목록·입력, 종류별 메시지 그리기(MessageItem)
  src/features/         추가 기능 화면을 기능별 폴더로
  src/lib/api.js        REST API 호출 도우미
  src/lib/socket.js     소켓 연결 (앱 전체에서 하나)
  src/auth/             로그인 상태(AuthProvider, useAuth), 로그인 필요한 화면 보호(RequireAuth)
  src/notifications/    안 읽은 개수(UnreadProvider, useUnread), 새 메시지 토스트
server/                 Express + Socket.IO (localhost:3000)
  src/modules/<기능>/   기능별 API (health, auth, rooms, messages …)
  src/middleware/       requireAuth (로그인 확인)
  uploads/              올린 파일 (프로필 사진). GitHub에 올리지 않음, 처음 올릴 때 자동으로 생김
  storage/files/        드라이브 파일 (무작위 이름). GitHub에 올리지 않음, 주소로 바로 열 수 없고 API로만 내려받음
  scripts/              테스트 데이터 스크립트
  src/socket/           소켓 이벤트 (io.js: API 코드에서도 소켓 알림을 보낼 때)
  src/db.js             MySQL 연결 풀
db/schema.sql           테이블 (⚠️ 실행하면 기존 데이터 삭제)
db/seed.sql             기본 데이터 (기본 채팅방 2개)
db/migrations/          이미 만든 DB에 바뀐 점만 반영 (데이터 유지, npm run db:migrate 로 실행)
docs/                   API·소켓 이벤트 약속 문서 → [REST API](docs/REST-API.md), [소켓 이벤트](docs/소켓-이벤트.md)
```

## 실행 방법

### 1) 준비물
- Node.js 20 이상
- MySQL 8.4 (수업 때 설치한 것) + DBeaver (선택)

### 2) DB 만들기
DBeaver에서 `db/schema.sql` → `db/seed.sql` 순서로 전체 실행하거나, 터미널에서:

```bash
mysql -u root -p < db/schema.sql
mysql -u root -p < db/seed.sql
```

**이미 DB를 쓰고 있다면** (`schema.sql`을 다시 실행하면 데이터가 지워지니 하지 말고) 서버 폴더에서:

```bash
cd server
npm run db:migrate -- --status   # 무엇을 했고 무엇이 남았는지
npm run db:migrate               # 아직 안 한 DB 변경만 번호 순서대로 실행 (데이터 유지)
```

> 예전에 `db/migrations/` 파일을 **손으로** 실행했다면 기록이 없어서 다시 실행하려다 실패해요 (안내 문구가 나옴). 그때는 손으로 한 마지막 번호까지 "한 것"으로 표시만 하세요: `npm run db:migrate -- --baseline 009`

### 3) 서버
```bash
cd server
cp .env.example .env      # Windows: copy .env.example .env
# .env 의 DB_USER / DB_PASSWORD 를 내 MySQL 계정으로 고친다 (root 써도 됨)
# (선택) AI 봇 답을 켜려면 .env 에 ANTHROPIC_API_KEY (없으면 봇이 찾은 문서만 보여 줌). 키는 GitHub 에 올리지 않기
npm install
npm run seed:users        # 테스트 계정 4개 (아래 표)
npm run dev               # http://localhost:3000/api/health
```

| 테스트 계정 | 비밀번호 | 이름 · 부서 | 드라이브에서 |
|---|---|---|---|
| `test1` | `test1234` | 김테스트 · 개발팀 | 개발팀 폴더 **관리** (팀장 역할), 공통 보기 |
| `test2` | `test1234` | 이테스트 · 디자인팀 | 디자인팀 편집, 공통 보기 |
| `test3` | `test1234` | 박테스트 · 인사팀 | 인사팀 🔒 편집 (다른 팀은 못 봄), 공통 보기 |
| `admin` | `test1234` | 관리자 · 경영지원팀 | **모든 폴더 관리**, 맨 위 폴더 만들기 |

(개발용 계정이에요. 실제 서비스에서는 쓰지 않아요.)

### 4) 화면 (새 터미널)
```bash
cd client
npm install
npm run dev               # http://localhost:5173
```

첫 화면에 **서버 ✅ / DB ✅**가 보이고, 로그인하면 **소켓 ✅ 연결**까지 보이면 준비 끝이에요.

## 추가 기능 붙이는 법

| 어디 | 어떻게 |
|---|---|
| 서버 API | `server/src/modules/<기능>/` 폴더를 만들고 `app.js`에 `app.use('/api/<기능>', …)` 한 줄 추가 |
| 화면 | `client/src/features/<기능>/` 에 컴포넌트, 필요하면 `App.jsx`에 Route 추가 |
| 새 메시지 종류 | `MessageItem.jsx`의 `RENDERERS` 표에 `type: 컴포넌트` 한 줄 추가 (예: `bot: BotMessage`) |
| DB | 새 테이블은 따로 만들고, 기존 테이블의 **확장 칸**을 활용 |

**확장 칸** (처음부터 넣어 둔 칸)

| 칸 | 지금 | 이렇게 쓸 수 있어요 |
|---|---|---|
| `users.role` | `user` | `admin`(관리자), `bot`(챗봇 계정) |
| `users.department` | 부서 | 부서별 방, 조직도 |
| `rooms.type` | `group` | `direct`(1:1), `notice`(공지방) |
| `messages.type` + `metadata` | `text` | `vacation`(휴가 신청 카드), `report`(주간보고), `reservation`(회의실 예약) — 추가 데이터는 `metadata` JSON에 |

## 자주 나는 오류

| 증상 | 확인할 것 |
|---|---|
| DB ❌ `ER_ACCESS_DENIED_ERROR` | `server/.env`의 DB 사용자·비밀번호 |
| 서버가 `JWT_SECRET … 넣어 주세요`로 안 켜짐 | `server/.env`에 `JWT_SECRET`(16자 이상 아무 긴 문자열)이 있는지 — 없으면 일부러 안 켜짐 (로그인 위조 방지) |
| 로그인할 때 `로그인 시도가 너무 많아요` (429) | 15분 안에 같은 아이디로 10번(같은 곳 전체 50번) 틀림 → 기다리거나, 개발 중이면 서버를 다시 켜면 초기화 |
| DB ❌ `Unknown column` / `doesn't exist` (기능을 새로 받은 뒤) | `cd server && npm run db:migrate` 로 DB 변경 반영 |
| DB ❌ `ER_BAD_DB_ERROR` / `ER_NO_SUCH_TABLE` | `db/schema.sql`을 실행했는지 |
| 서버 ❌ `요청 실패 (500/504)` | 서버(`npm run dev`)가 켜져 있는지, 포트 3000 |
| 소켓이 계속 "연결 중…" | 서버가 켜져 있는지, 화면을 5173으로 열었는지 |
| 소켓 ❌ `unauthorized` | 로그인 토큰이 없거나 만료 → 로그아웃 후 다시 로그인 |
| 서버를 다시 켜면 모두 로그아웃됨 | `.env`의 `JWT_SECRET`이 없거나 바뀜 → 값을 채워 고정 |

## 과제 목표 (팀 README 원본)

## 2팀의 프로젝트입니다

### 실시간 채팅 웹 애플리케이션 개발
1. 기능 설계 및 구현
 - 사용자 인증 및 채팅룸 생성
 - 실시간 메시지 전송 기능 구현
 - 읽음 표시 및 알림 기능 구현

2. 프론트엔드 개발
 - React 기반 UI 컴포넌트 설계
 - 반응형 디자인 및 상태 관리 구현
 - 실시간 업데이트 및 인터렉션 최적화

3. 백엔드 및 통신
 - Node.js Rest API구축
 - WebSocket 서버 구현
 - 데이터베이스 연동 및 메시지 저장

 #### 프로젝트에 필요한 부분이 있다고 생각한다면 디스코드 채팅 활용
