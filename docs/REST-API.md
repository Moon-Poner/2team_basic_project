# REST API

- 주소 앞부분: `/api` (화면에서는 `api('/auth/login', …)`처럼 `/api` 뒤만 쓴다)
- 로그인이 필요한 API는 헤더 `Authorization: Bearer <토큰>`
- 오류 응답은 모두 `{ "message": "사람이 읽는 설명" }`

| 메서드 | 주소 | 로그인 | 보내는 값 | 받는 값 | 오류 |
|---|---|---|---|---|---|
| GET | `/api/health` | — | — | `{ ok, db, rooms, time }` | 503 `{ ok: false, db: false, message }` (오류 내용은 서버 로그에만) |
| POST | `/api/auth/signup` | — | `{ username, password, nickname, department? }` | `201 { token, user }` | 400 입력 규칙, 409 아이디 중복 |
| POST | `/api/auth/login` | — | `{ username, password }` | `{ token, user }` | 401 아이디·비밀번호 틀림 |
| GET | `/api/auth/me` | ✅ | — | `{ user }` | 401 토큰 없음·만료 (화면은 401 일 때만 로그아웃, 500·네트워크 오류면 3초 뒤 다시 시도) |
| GET | `/api/users` | ✅ | — | `{ users: [{ id, nickname, department, role, avatarUrl }] }` (권한 줄 사람 고르기용, 공개 정보만) | — |
| PATCH | `/api/users/me` | ✅ | `{ nickname?, department? }` 보낸 칸만 바뀜 (`department: null` = 부서 없음) | `{ user }` + 소켓 `user:updated` | 400 입력 규칙·바꿀 내용 없음 |
| PUT | `/api/users/me/avatar` | ✅ | 본문 = 이미지 파일 그대로, `Content-Type: image/jpeg \| image/png \| image/webp` (2MB 이하) | `{ user }` + 소켓 `user:updated` | 400 사진이 아님, 413 너무 큼 |
| DELETE | `/api/users/me/avatar` | ✅ | — | `{ user }` (`avatarUrl: null`) + 소켓 `user:updated` | — |
| GET | `/api/departments` | — | — | `{ departments: [{ id, name }] }` | — |
| GET | `/api/rooms` | ✅ | — | `{ rooms: [{ id, name, type, createdAt, memberCount, joined, unreadCount }] }` — 단체방 전부 + 내 봇 1:1 방(`type: 'bot'`, 맨 위) | — |
| POST | `/api/rooms` | ✅ | `{ name }` (1~30자) | `201 { room }` + 소켓 `room:created` | 400 이름 규칙 |
| GET | `/api/rooms/:roomId` | ✅ | — | `{ room, members: [{ id, nickname, department, role, avatarUrl, joinedAt, lastReadMessageId }], joined }` | 404 없는 방 |
| POST | `/api/rooms/:roomId/join` | ✅ | — | `{ joined: true, isNew }` + 처음이면 소켓 `room:members` | 404 |
| POST | `/api/rooms/:roomId/leave` | ✅ | — | `{ left }` + 소켓 `room:members` | 400 봇 방, 404 |
| POST | `/api/bot/room` | ✅ | — | `{ room }` 내 봇 1:1 방 (없으면 만들고 봇 인사말) — 12단계 | — |
| GET | `/api/bot/status` | ✅ | — | `{ ai, model, files }` AI 키가 있는지, 봇이 읽어 둔 파일 수 | — |
| GET | `/api/rooms/:roomId/messages?before=&after=&limit=` | ✅ 참여자만 | `before`: 이 id보다 이전 (이전 대화 불러오기) / `after`: 이 id보다 뒤 (다시 연결됐을 때 빈틈 채우기) / 둘 다 없으면 최근. `limit` 1~100 (기본 50). 정수가 아닌 값은 무시 | `{ messages, hasMore }` (오래된 것 → 최근 순) | 403 참여 안 함, 404 |

## user 모양

```json
{ "id": 1, "username": "test1", "nickname": "김테스트", "department": "개발팀", "role": "user",
  "avatarUrl": "/uploads/avatars/1-3f9a0c2b7d1e.jpg", "createdAt": "2026-11-27 12:56:34" }
```

## 입력 규칙
- `username`: 영어 소문자·숫자·`_` 4~20자, 중복 불가
- `password`: 6자 이상 (DB에는 bcrypt로 암호화해서 저장)
- `nickname`: 1~20자 · `department`: 선택, 50자 이하 (회원가입·프로필 수정 공통, `modules/users/users.rules.js`)

## 공유 드라이브 API (9·10단계, 서명 주소 내려받기 말고는 모두 로그인 필요)

| 메서드 | 주소 | 보내는 값 | 받는 값 | 오류 |
|---|---|---|---|---|
| GET | `/api/drive/tree` | — | `{ canCreateRoot, folders: [{ id, parentId, name, locked, level }] }` (내가 볼 수 있는 것만, 위 폴더를 못 보면 parentId=null 로 맨 위에) | — |
| GET | `/api/drive/folders/:id/contents` | `:id` = 폴더 id 또는 `root` | `{ folder, path, folders, files, myLevel, canCreateHere }` (보기) | 404 못 봄 |
| GET | `/api/drive/folders/:id/permissions` | — | `{ folder: { inherit, botEnabled, … }, grants, inherited, myLevel }` (관리) | 403, 404 |
| PUT | `/api/drive/folders/:id/permissions` | `{ inherit, botEnabled, grants: [{ type: 'user'\|'department'\|'all', userId?, department?, level: 'view'\|'edit'\|'manage' }] }` 통째로 바꿈 | 위와 같음 | 400 내 관리 권한이 없어짐·없는 사람/부서, 403 |
| POST | `/api/drive/folders` | `{ parentId: null\|id, name }` (1~100자, `/ \` 금지, 같은 위치 같은 이름 금지) | `201 { folder }` | 400 이름 규칙, 404 위 폴더 없음, 409 이름 겹침 |
| PATCH | `/api/drive/folders/:id` | `{ name?, parentId? }` (`parentId: null` = 맨 위로) | `{ folder }` | 400 자기 안으로 옮기기, 404, 409 이름 겹침 |
| DELETE | `/api/drive/folders/:id` | — | `{ ok }` → 휴지통 (아래 폴더·파일도 같이 숨겨짐) | 404 |
| POST | `/api/drive/folders/:id/files` | multipart, 칸 이름 `files` (최대 20개, 하나 50MB) | `201 { files: [{ id, name, size }] }` | 400 실행 파일, 404 폴더 없음(올리는 중 휴지통 포함, 이미 쓴 파일은 지움), 413 너무 큼 |
| GET | `/api/drive/files/:id` | — | `{ file: { id, name, size, updatedAt, folderId, folderName } }` (보기) — 채팅 파일 카드 (11단계). **보는 사람 권한**으로 확인 | 404 (못 보거나 지워짐 → 화면은 🔒) |
| POST | `/api/drive/files/:id/link` | `{ inline? }` | `{ url: '/api/drive/download/<표>', expiresIn: 60 }` (보기) | 404 |
| PUT | `/api/drive/files/:id/content` 🧪 | multipart `baseVersion`, `file` | `{ file: { id, size, updatedAt, version } }` (편집) — 편집기 시험판 A. `baseVersion` 은 내려받기 응답 머리글 `X-File-Version` | 400·403·404·409(누가 먼저 저장)·413 |
| GET | `/api/drive/download/:token` | — (로그인 헤더 없이) | 파일 (`attachment`, `nosniff`, `no-store`, `CSP sandbox`). `inline` 이면 그림·PDF·글만 원래 형식, 나머지는 `application/octet-stream`. 🧪 머리글 `X-File-Version`(내용 판 — 편집기가 저장할 때 씀). 받는 순간 권한을 다시 확인, 다 보낸 뒤 기록 (`inline` 은 화면 안에서 보기라 기록 안 함) | 410 만료·잘못된 표, 404 권한 없어짐·파일 없음 |
| PATCH | `/api/drive/files/:id` | `{ name?, folderId? }` | `{ file }` | 400 이름 규칙·실행 파일 확장자로 바꾸기, 404 |
| DELETE | `/api/drive/files/:id` | — | `{ ok }` → 휴지통 | 404 |
| GET | `/api/drive/trash` | — | `{ folders, files }` (직접 지운 것만, `from` = 원래 위치) | — |
| POST | `/api/drive/trash/folders\|files/:id/restore` | — | `{ ok }` | 409 위 폴더가 휴지통에 있음·이름 겹침 |
| DELETE | `/api/drive/trash/folders\|files/:id` | — | `{ ok }` 영구 삭제 (폴더면 아래 전부, 디스크 파일까지) | 404 휴지통에 없음 |

- file 모양: `{ id, folderId, name, mimeType, size, createdAt, updatedAt, uploadedBy: { id, nickname } }`
- 바뀔 때마다 소켓 `drive:changed` (내용 없음 — 못 보는 폴더 정보가 새지 않게) → 화면이 다시 불러와서 각자 볼 수 있는 것만 받음
- 모든 동작은 `file_activity` 표에 기록 (누가, 무엇을, 언제)
- 파일은 `server/storage/files/<무작위 32자>`에 저장하고 원래 이름은 DB에만 둔다
- 실행 파일(exe·msi·bat·cmd·ps1·vbs·js·hta·lnk·reg·jar·apk·dmg·sh 등)은 **올리기와 이름 바꾸기 둘 다** 막는다. 끝의 점·공백은 지운다(`a.exe.` 우회 방지), 이름은 NFC로 맞춘다
- 폴더 트리를 바꾸는 작업(만들기·옮기기·휴지통·복원·영구 삭제)은 DB 이름 잠금(`GET_LOCK`)으로 한 번에 하나씩 → 이름 중복·순환 방지
- 영구 삭제는 파일 → 가장 깊은 폴더부터 한 단계씩 지운다 (MySQL CASCADE 15단계 제한 때문)
- **권한 (10단계)**: 등급 view 보기 < edit 편집 < manage 관리, 대상 사람·부서·전체. 이 폴더부터 위로 올라가며 나에게 해당하는 줄 중 가장 높은 등급 (상속을 끊은 폴더 🔒 에서 멈춤). 관리자(role=admin)는 어디서나 관리
  - 보기: 목록·내려받기 / 편집: + 올리기·폴더 만들기·이름 바꾸기·옮기기(옮길 곳도 편집)·휴지통·복원 / 관리: + 권한 바꾸기·영구 삭제
  - 볼 수 없는 폴더·파일은 **404** (있는지도 알려 주지 않음), 등급이 모자라면 **403**
  - 맨 위 폴더 만들기·맨 위로 옮기기는 관리자만. 폴더를 만든 사람은 그 폴더의 관리자가 된다
  - 휴지통은 그 자리에 편집 권한이 있는 것만 보이고, `canPurge` = 관리 권한
  - 권한 계산·확인은 모두 `server/src/modules/drive/permissions.js` (`rankIn`, `assertCan`)

## 프로필 사진 규칙
- `avatarUrl`: 없으면 `null` → 화면은 이름 첫 글자 + id별 색으로 그림
- 서버는 파일 앞부분(매직 넘버)으로 JPG·PNG·WEBP인지 확인한다. 파일 이름·`Content-Type`은 믿지 않는다
- 파일 이름은 서버가 정한다 (`<사용자 id>-<무작위>.jpg`). 바꿀 때마다 주소가 달라져 브라우저 캐시 문제가 없고, 예전 파일은 지운다
- 저장 위치 `server/uploads/avatars/`, 주소 `/uploads/avatars/…` (개발 중엔 Vite 프록시가 서버로 넘김). `X-Content-Type-Options: nosniff`로 내려준다

## message 모양

```json
{
  "id": 3, "roomId": 2, "type": "text", "content": "안녕하세요 👋", "metadata": null,
  "createdAt": "2026-11-27 13:19:58",
  "editedAt": null, "deletedAt": null,
  "reactions": [{ "emoji": "👍", "userIds": [2, 3] }],
  "user": { "id": 1, "nickname": "김테스트", "department": "개발팀", "role": "user", "avatarUrl": null }
}
```

- `type`: `text` 일반 글, `system` 입장·퇴장 안내 (`user`가 `null`), `file` 파일 카드(11단계, `metadata: { fileId }`), `bot` 봇 답(12단계). 확장: `vacation` 등 + `metadata`
- `bot`: `user` 는 봇 계정(`role: 'bot'`), `metadata: { sources: [파일 id…], mode, replyTo }` — `mode`: `ai` AI 답 / `search` AI 키 없이 찾은 문서만 / `none` 못 찾음 / `notice` 안내 / `hello` 인사. 출처 카드는 보는 사람 권한으로 다시 확인 (못 보면 🔒)
- `editedAt`: 수정했으면 시각 (화면에 "(수정됨)")
- `deletedAt`: 지웠으면 시각. 이때 `content`는 `""`, `metadata`·`reactions`는 비어 있음 (행은 남겨서 읽음 책갈피·순서가 안 꼬임)
- `reactions`: 반응별로 누른 사람 id, 먼저 누른 순서. 쓸 수 있는 반응은 👍 ❤️ 😂 😮 😢 🙏 (서버 `REACTION_EMOJIS`와 화면 `reactions.js`가 같아야 함)
- 메시지 보내기·수정·삭제·반응은 REST가 아니라 소켓 ([소켓 이벤트](소켓-이벤트.md))

## 채팅방 규칙
- 공개 그룹 방(`type = 'group'`): 목록에 모든 그룹 방이 보이고, 방에 들어가면 자동으로 참여돼요.
- 봇 1:1 방(`type = 'bot'`, 12단계): 사람마다 하나, 주인만 보임 (남의 봇 방은 404). 나갈 수 없어요.
- 방을 만든 사람은 자동으로 참여해요 (방 만들기 + 참여를 트랜잭션으로 묶음).
- 처음 참여하거나 나가면 `system` 메시지("○○님이 들어왔어요.")가 저장되고 방에 전달돼요.

## 읽음·안 읽은 개수 규칙
- 방 참여자마다 **책갈피** `room_members.last_read_message_id` = 어디까지 읽었는지 (메시지 id)
- **안 읽은 개수** (방 목록 배지) = 내 책갈피보다 뒤에 온, 남이 보낸 일반 메시지 수 (`system`·지운 글 제외, 보낸 사람이 탈퇴한 글은 포함)
- **메시지 옆 숫자** (카톡식) = 보낸 사람을 뺀 참여자 중 책갈피가 그 메시지보다 앞인 사람 수 → 화면에서 `members`로 계산
- 처음 참여하면 책갈피 = 그 방의 마지막 메시지 → 들어오기 전 메시지는 "안 읽음"으로 세지 않음
- 메시지를 보내면 보낸 사람의 책갈피도 그 메시지로 이동
- **읽은 사람 창** = 보낸 사람을 뺀 참여자 중 책갈피가 그 메시지 이상인 사람. 메시지가 온 뒤 들어온 사람(`joinedAt`이 더 늦음)은 뺀다 (서버 요청 없이 화면의 `members`로 계산)

## AI 봇 규칙 (12단계)
- 질문: 봇 1:1 방의 모든 글, 단체방에서 `@봇 …` 으로 시작하는 글 (`message:send` 그대로). 답은 봇이 `type: 'bot'` 메시지로 방에 보냄
- 읽는 문서: **봇 허용 폴더**(폴더 권한 창의 스위치, 하위 폴더도 포함·🔒 상속 끊은 폴더는 따로) 중
  - 봇 1:1 방 → **묻는 사람이 볼 수 있는** 폴더
  - 단체방 → **모든 직원이 볼 수 있는**(전체 보기 권한) 폴더만 (단체방은 누구나 들어와 지난 대화를 볼 수 있어서)
- 찾기: 파일에서 글자를 뽑아(txt·md·csv·json·pdf·docx·xlsx·pptx) 800자 조각으로 `file_chunks` 에 저장 → MySQL 전문 검색(ngram). 드라이브가 바뀔 때마다·서버를 켤 때 맞춤 (봇 허용을 끄거나 휴지통에 넣으면 조각도 지움)
- 답: 찾은 조각 최대 6개 + 질문을 Claude 에게 (`server/.env` 의 `ANTHROPIC_API_KEY`, `BOT_MODEL`, `BOT_EFFORT`). 문서에 없는 내용은 "찾지 못했어요". 출처는 Claude 인용(citations)으로 실제 쓴 문서만
- 키가 없으면 AI 없이 찾은 문서 앞부분만 보여 줌
- 사람마다 10분에 20번, 한 번에 하나씩. 외부 전송: 질문과 찾은 조각만 Anthropic 으로 감

## 구글 캘린더 연동 API (`/api/google`, 콜백 말고는 모두 로그인 필요)
사람마다 **자기 구글 캘린더**를 연결해요. 연결 방법 두 가지:

| 방법 | 조건 | 할 수 있는 것 |
|---|---|---|
| ① **주소로 연결** (ical) | 언제나 (설정 필요 없음) | 내 구글 일정 **보기**. TeamTalk 일정은 "Google 캘린더에 추가" 링크(구글 화면에서 본인이 저장) |
| ② **구글 계정으로 연결** (oauth) | 서버 `.env` 에 `GOOGLE_CLIENT_ID`·`GOOGLE_CLIENT_SECRET` 이 있을 때만. 없으면 화면에 "현재 이용 불가" | 보기 + 회의실 예약·휴가를 **바로 추가** |

둘 다 연결돼 있으면 ② 를 써요.

| 요청 | 하는 일 | 응답 |
|---|---|---|
| `GET /api/google/status` | 연결 상태 | `{ configured, connected, mode: 'oauth'·'ical'·null, canAdd, email, connectedAt }` |
| `PUT /api/google/ical` | ① 주소로 연결 `{ url }` (한 번 받아 읽어 보고 저장) | `{ ok: true }` |
| `GET /api/google/auth-url` | ② 구글 허락 화면 주소 (설정 없으면 503) | `{ url }` |
| `GET /api/google/callback?code&state` | ② 구글이 돌려보내는 곳 (로그인 표 없음, `state` 로 사람 확인) | `/w/calendar?google=connected·denied·scope·expired·error` 로 이동 |
| `DELETE /api/google` | 연결 끊기 (두 방법 모두, ② 는 구글 쪽 허락도 취소) | `{ ok: true }` |
| `GET /api/google/events?from=YYYY-MM-DD&to=YYYY-MM-DD` | 내 일정 (최대 62일) | `{ mode, events: [{ id, date, time('HH:MM'·'종일'), end, title, location, link, allDay, fromTeamTalk }] }` |
| `POST /api/google/events` | ② 만: 일정 추가 `{ title, date, allDay, endDate }` 또는 `{ title, date, start, end }` (+ `location`, `description`) | `201 { event }` |

- 오류는 `{ message, code }`. `google_reconnect`(409) 다시 연결 / `google_not_connected`(409) / `google_not_configured`(503, ② 설정 없음) / `feed_not_found`·`feed_invalid`(400, 주소 문제) / `google_unreachable`(502)
- ① 주소: `https://calendar.google.com/calendar/ical/…/private-…/basic.ics` 모양만 받아요 (서버가 그 주소로 요청을 보내므로 다른 주소는 거절 — SSRF 막기). 넘겨주기 안 따라감, 5MB 까지, 5분 동안 다시 받지 않음. 반복 일정·빠진 날·바뀐 회차는 `node-ical` 로 펼쳐요
- ① 주소는 아는 사람 누구나 그 캘린더를 볼 수 있는 값이라 `calendar_feeds` 표에 **잠가서** 저장하고 화면으로 돌려주지 않아요
- ② 허락 범위: `openid email` + `calendar.events` (일정 보기·추가만). refresh token 은 `google_accounts` 표에 잠가서(AES-256-GCM, 열쇠는 `GOOGLE_TOKEN_KEY` 또는 `JWT_SECRET` 에서 만듦), access token 은 서버 메모리에만
- ② `state` 는 로그인 표와 다른 열쇠로 서명 (10분). 주소창에 남아도 로그인 표로 쓸 수 없음
- ② 구글 앱이 "테스트" 상태면 콘솔에 등록한 **테스트 사용자**만 연결할 수 있고 **7일 뒤 만료**돼요

## 캘린더 API (`/api/calendar`, 모두 로그인 필요)
| 요청 | 하는 일 | 응답 |
|---|---|---|
| `GET /api/calendar/events?from=YYYY-MM-DD&to=YYYY-MM-DD` | 그 기간에 걸친 일정 (최대 62일): 내 일정 + 나에게 공개된 남의 일정 | `{ events: [{ id, title, date, endDate, allDay, start, end, color, memo, visibility, owner: { id, nickname, department }, mine, updatedAt, (내 일정만) shareUsers: [{ id, nickname, department }], shareTeams: [부서 이름] }] }` |
| `POST /api/calendar/events` | 일정 추가 | `201 { event }` |
| `PATCH /api/calendar/events/:id` | 일정 수정 (전체를 다시 보냄) | `{ event }` |
| `DELETE /api/calendar/events/:id` | 일정 삭제 | `{ ok: true }` |

- 일정 보내는 값: `{ title(1~100자), date, allDay, endDate(종일, 포함·최대 1년) | start·end('HH:MM', 하루 안), color, memo(500자), visibility, shareUsers?, shareTeams? }`
- 공개 범위 `visibility`: `private`(나만, 기본) / `people`(고른 직원, `shareUsers: [id]` 1~50명, 나 자신·봇 제외) / `teams`(고른 팀에 **지금** 속한 사람, `shareTeams: [부서 이름]` 1~20개) / `all`(전체). 표: `calendar_event_users`·`calendar_event_departments`
- 남의 일정은 `mine: false` 로 오고 화면에서 보기만 돼요. 누구에게 공개했는지(`shareUsers`·`shareTeams`)는 만든 사람에게만 보내요
- 색: `red orange yellow green teal sky blue purple pink brown gray` 중 하나 (기본 blue). 목록은 서버 `modules/calendar/calendar.rules.js` 와 화면 `calendar/calendarOptions.js` 에 같이 있음 (바꿀 때 둘 다)
- 고치기·지우기는 공개 범위와 상관없이 **만든 사람만** (남의 일정은 404). 한 사람당 일정 5000개까지
- 실시간: 바뀌면 볼 수 있는 사람들에게 소켓 `calendar:changed` → 새로고침 없이 반영 ([소켓 이벤트](소켓-이벤트.md)). 구글 주소 연결 일정은 서버가 5분마다 다시 받음
- 화면: 캘린더에서 날짜 칸을 누르면 그날 창(그날 일정 · 추가), 내 일정을 누르면 수정 창(삭제는 한 번 더 확인). 남의 공유 일정은 "이름 · 제목"으로 연하게. 홈 "오늘 일정"에도 보임. 새 일정 창에서 "내 Google 캘린더에도 추가" (구글 계정 연결이면 바로, 주소 연결이면 저장 뒤 추가 링크)
- **AI 봇에서 쓰기**: 실제 처리는 `modules/calendar/calendar.service.js` 의 `listEvents / getEvent / createEvent / updateEvent / deleteEvent(userId, …)`. REST 와 같은 함수라 봇 도구(tool)로 그대로 연결하면 돼요. `userId` 는 **질문한 사람**으로 넘겨서 봇도 그 사람이 볼 수 있는 일정만 보고 그 사람 일정만 고치게 하고, 수정·삭제는 봇이 바로 하지 말고 "확인 카드 → 사람이 누르면 실행"으로
