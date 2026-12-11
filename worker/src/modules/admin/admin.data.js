import { pool } from '../../lib/db.js';
import { limits } from '../../lib/r2Guard.js';

// 관리자 페이지 '데이터' 탭 (최종 관리자만, 2026-12-11) — 현황 + 보기 + 정해 둔 정리
//   보기는 읽기 전용. 비밀번호 해시 · 토큰 · 서명 이미지 같은 칸은 가려서 보냄
//   고치기 · 지우기는 각 기능 화면에서 (연결된 데이터가 어긋나지 않게). 여기서는 아래 CLEANUPS 만

// 표마다 화면에 보일 이름 · 묶음. 목록에 없는 새 표는 '기타'로 (이름은 표 이름 그대로)
const TABLES = {
  users: ['사람', '계정'],
  departments: ['부서', '계정'],
  positions: ['직책', '계정'],
  password_reset_requests: ['비밀번호 찾기 요청', '계정'],
  admin_audit: ['관리자 작업 기록', '계정'],
  user_signatures: ['결재 서명', '계정'],
  rooms: ['채팅방', '채팅'],
  room_members: ['채팅방 참여자', '채팅'],
  messages: ['메시지', '채팅'],
  message_reactions: ['메시지 반응', '채팅'],
  folders: ['폴더', '드라이브'],
  files: ['파일', '드라이브'],
  file_activity: ['드라이브 활동', '드라이브'],
  folder_permissions: ['폴더 권한', '드라이브'],
  google_files: ['구글 문서 연결', '드라이브'],
  bot_index: ['AI 봇 문서 목록', 'AI 봇'],
  file_chunks: ['AI 봇 문서 조각', 'AI 봇'],
  notices: ['공지', '업무'],
  notice_reads: ['공지 읽음', '업무'],
  notice_files: ['공지 첨부', '업무'],
  notice_stars: ['공지 중요 표시', '업무'],
  approval_docs: ['결재 문서', '업무'],
  approval_lines: ['결재선', '업무'],
  approval_history: ['결재 처리 이력', '업무'],
  approval_rules: ['전결 규칙', '업무'],
  official_docs: ['공문', '업무'],
  official_doc_files: ['공문 첨부', '업무'],
  official_doc_notes: ['공문 기록', '업무'],
  meeting_rooms: ['회의실', '업무'],
  meeting_bookings: ['회의실 예약', '업무'],
  meeting_attendees: ['회의 참석자', '업무'],
  weekly_reports: ['주간보고', '업무'],
  report_reminders: ['주간보고 알림', '업무'],
  calendar_events: ['캘린더 일정', '캘린더'],
  calendar_event_users: ['일정 공유(사람)', '캘린더'],
  calendar_event_departments: ['일정 공유(부서)', '캘린더'],
  calendar_feeds: ['구글 캘린더 주소', '캘린더'],
  google_accounts: ['구글 계정 연결', '캘린더'],
  r2_usage: ['저장소 쓰기 횟수', '시스템'],
};
const AREAS = ['계정', '채팅', '드라이브', '업무', '캘린더', 'AI 봇', '시스템', '기타'];
// 가릴 칸: 비밀(해시 · 토큰 · 비밀 주소)은 '•••', 본인에게만 보이는 연락처(핸드폰 · 구글 메일)는 '(본인만)', 서명 이미지는 '(이미지)'
const SECRET = /(password_hash|_hash$|token|secret|refresh|code_verifier|ical_url|feed_url|^url$)/i;
const PRIVATE = /^(mobile_phone|google_email)$/i;
const IMAGE = /(signature|image|avatar_data)/i;

// 보여 줄 표 이름들 (DB 에서 직접 읽음 — 새 표도 자동으로). 내부 표 · 검색용 보조 표는 뺌
async function tableNames() {
  const [rows] = await pool.query(
    "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%'",
  );
  const virtual = rows.filter((r) => /^CREATE VIRTUAL/i.test(r.sql ?? '')).map((r) => r.name);
  return rows.map((r) => r.name).filter((n) => !virtual.includes(n) && !virtual.some((v) => n.startsWith(`${v}_`)));
}

// GET /api/admin/data → { db: { bytes }, storage: { bytes, maxBytes, writesToday, maxWritesPerDay }, tables: [{ name, label, area, rows }] }
export async function dataOverview() {
  const names = await tableNames();
  const tables = [];
  let dbBytes = null;
  // 표마다 COUNT 를 한 번에: 한 줄에 표마다 칸 하나 (표가 40개쯤이라 하나씩 물으면 40번 왕복,
  //   UNION ALL 로 이으면 D1 의 'too many terms in compound SELECT' 제한에 걸림)
  const [[row], meta] = await pool.query(`SELECT ${names.map((name, i) => `(SELECT COUNT(*) FROM "${name}") AS c${i}`).join(', ')}`);
  dbBytes = meta?.size_after ?? null; // D1 이 쿼리마다 DB 크기를 알려 줌 (PRAGMA page_count 는 막혀 있음)
  names.forEach((name, i) => {
    const [label, area] = TABLES[name] ?? [name, '기타'];
    tables.push({ name, label, area, rows: Number(row[`c${i}`]) });
  });
  tables.sort((a, b) => AREAS.indexOf(a.area) - AREAS.indexOf(b.area) || a.label.localeCompare(b.label));
  const [[used]] = await pool.query(
    "SELECT (SELECT COALESCE(SUM(size_bytes), 0) FROM files) AS fileBytes, (SELECT COUNT(*) FROM files) AS files, (SELECT COUNT(*) FROM files WHERE deleted_at IS NOT NULL) AS trashed, (SELECT COALESCE(writes, 0) FROM r2_usage WHERE day = ?) AS writes",
    [new Date().toISOString().slice(0, 10)],
  );
  const { maxBytes, maxWritesPerDay } = limits();
  return {
    db: { bytes: dbBytes },
    storage: { bytes: Number(used.fileBytes), files: Number(used.files), trashed: Number(used.trashed), maxBytes, writesToday: Number(used.writes ?? 0), maxWritesPerDay },
    tables,
  };
}

// GET /api/admin/data/tables/:name?offset&limit&q → { table, label, columns: [{ name, type, hidden }], rows: [[…]], total, offset, limit }
// 최근에 들어온 줄부터 (rowid 큰 것부터). q: 가리지 않는 칸에서 글자 찾기
export async function tableRows(name, { offset = 0, limit = 30, q = '' } = {}) {
  if (!(await tableNames()).includes(name)) return null;
  const [info] = await pool.query(`PRAGMA table_info("${name}")`);
  const columns = info.map((c) => ({ name: c.name, type: c.type || '', hidden: SECRET.test(c.name) ? 'secret' : PRIVATE.test(c.name) ? 'private' : IMAGE.test(c.name) ? 'image' : null }));
  const searchable = columns.filter((c) => !c.hidden);
  const word = String(q ?? '').trim().slice(0, 50);
  const where = word && searchable.length ? `WHERE ${searchable.map((c) => `CAST("${c.name}" AS TEXT) LIKE ?`).join(' OR ')}` : '';
  const args = where ? searchable.map(() => `%${word}%`) : [];
  if (args.length > 90) return { error: '칸이 너무 많아 찾기를 할 수 없어요.' }; // D1 은 값 100개까지
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM "${name}" ${where}`, args);
  const [rows] = await pool.query(`SELECT * FROM "${name}" ${where} ORDER BY rowid DESC LIMIT ? OFFSET ?`, [...args, limit, offset]);
  const cell = (c, v) => {
    if (v == null) return null;
    if (c.hidden === 'secret') return '•••';
    if (c.hidden === 'private') return '(본인만)';
    if (c.hidden === 'image') return '(이미지)';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return s.length > 200 ? `${s.slice(0, 200)}…` : s;
  };
  return {
    table: name,
    label: TABLES[name]?.[0] ?? name,
    columns,
    rows: rows.map((r) => columns.map((c) => cell(c, r[c.name]))),
    total: Number(total),
    offset,
    limit,
  };
}

// ── 정리 작업 (정해 둔 것만) ── count: 지울 줄 수 SQL, run: 지우는 SQL
//   드라이브 활동 중 '휴지통으로 보냄' 기록은 남김 — 구글 문서를 되살릴 때 그 기록을 씀 (googleFiles.js)
export const CLEANUPS = [
  {
    key: 'resolved-resets',
    label: '처리된 비밀번호 찾기 요청',
    desc: '임시 비밀번호를 만들어 준(처리한) 요청 기록',
    where: 'FROM password_reset_requests WHERE resolved_at IS NOT NULL',
  },
  {
    key: 'old-drive-activity',
    label: '90일 지난 드라이브 활동 기록',
    desc: "올리기 · 이름 바꾸기 · 옮기기 등 (휴지통 관련 기록은 남김)",
    where: "FROM file_activity WHERE created_at < datetime('now', '+9 hours', '-90 days') AND action NOT IN ('delete', 'google_trash', 'google_delete')",
  },
  {
    key: 'old-bookings',
    label: '180일 지난 회의실 예약',
    desc: '끝난 지 반년이 넘은 예약과 그 참석자 기록',
    where: "FROM meeting_bookings WHERE date < date('now', '+9 hours', '-180 days')",
  },
  {
    key: 'old-r2-usage',
    label: '두 달 지난 저장소 쓰기 횟수',
    desc: '하루마다 센 R2 쓰기 횟수 (오늘 · 최근 기록은 남김)',
    where: "FROM r2_usage WHERE day < date('now', '-62 days')",
  },
];

export async function cleanupList() {
  const out = [];
  for (const c of CLEANUPS) {
    const [[row]] = await pool.query(`SELECT COUNT(*) AS n ${c.where}`);
    out.push({ key: c.key, label: c.label, desc: c.desc, count: Number(row.n) });
  }
  return out;
}

export async function runCleanup(key) {
  const c = CLEANUPS.find((x) => x.key === key);
  if (!c) return null;
  const [res] = await pool.query(`DELETE ${c.where}`);
  return { label: c.label, deleted: Number(res.affectedRows ?? 0) };
}
