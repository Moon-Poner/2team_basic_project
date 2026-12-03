import { fileURLToPath } from 'node:url';

// 로그인 표(JWT)에 서명하는 비밀 값. 없으면 서버를 켜지 않는다
// (예전처럼 공개된 기본값을 쓰면 누구나 아무 사람으로 로그인 표를 위조할 수 있다)
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16) {
  throw new Error('server/.env 에 JWT_SECRET(16자 이상 아무 긴 문자열)을 넣어 주세요. → .env.example 참고');
}

// 환경 변수(.env)를 한곳에서 읽는다. 값이 없으면 개발용 기본값을 쓴다.
export const config = {
  port: Number(process.env.PORT ?? 3000),
  clientOrigin: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173',
  db: {
    host: process.env.DB_HOST ?? 'localhost',
    port: Number(process.env.DB_PORT ?? 3306),
    user: process.env.DB_USER ?? 'root',
    password: process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME ?? 'team_chat',
  },
  jwtSecret: process.env.JWT_SECRET,
  // 올린 파일(프로필 사진 등)을 저장하는 폴더: server/uploads (GitHub에 올리지 않음)
  uploadsDir: process.env.UPLOADS_DIR ?? fileURLToPath(new URL('../uploads', import.meta.url)),
  // 공유 드라이브 파일 저장 폴더: server/storage/files (GitHub에 올리지 않음, 주소로 바로 열 수 없음)
  storageDir: process.env.STORAGE_DIR ?? fileURLToPath(new URL('../storage/files', import.meta.url)),
  maxFileMb: Number(process.env.MAX_FILE_MB ?? 50), // 드라이브 파일 하나 최대 크기
  // 12단계 AI 봇. 키가 없으면 AI 없이 "찾은 문서"만 보여 준다. 키는 이 .env 에만 (화면 코드·GitHub 금지)
  bot: {
    apiKey: process.env.ANTHROPIC_API_KEY || null,
    model: process.env.BOT_MODEL || 'claude-opus-5-5',
    effort: process.env.BOT_EFFORT || 'low', // low / medium / high — 높을수록 깊게 생각하지만 느리고 비쌈
  },
  // 구글 캘린더 연동. 클라이언트 ID·비밀번호는 Google Cloud 콘솔에서 발급해 이 .env 에만 (화면 코드·GitHub 금지)
  // 둘 중 하나라도 없으면 연동 버튼이 "설정 필요"로 보이고 나머지 기능은 그대로 돈다
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID || null,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || null,
    // 구글이 로그인 뒤 돌려보낼 주소. 콘솔의 "승인된 리디렉션 URI"와 글자 하나까지 같아야 한다
    // 기본값은 Vite(5173)를 거쳐 서버로 오는 주소 → 구글은 http 주소로는 localhost 만 허용한다
    redirectUri: process.env.GOOGLE_REDIRECT_URI || `${process.env.CLIENT_ORIGIN ?? 'http://localhost:5173'}/api/google/callback`,
    timeZone: process.env.GOOGLE_TIME_ZONE || 'Asia/Seoul',
    // DB 에 넣는 구글 연결 정보(refresh token)를 잠그는 열쇠의 재료. 비우면 JWT_SECRET 으로 만든다
    tokenKey: process.env.GOOGLE_TOKEN_KEY || process.env.JWT_SECRET,
  },
};
