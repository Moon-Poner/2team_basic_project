import { pool, batch, queryIn } from '../../lib/db.js';
import { getIo } from '../../realtime/io.js';
import { findFile } from '../drive/drive.service.js';
import { cleanNotice, badRequest, forbidden, notFound, REMIND_GAP_MIN } from './notices.rules.js';
import { checkRange } from '../calendar/calendar.rules.js';
import { isAdmin, ADMIN_ROLES_SQL } from '../../lib/roles.js';

// 공지 다루기. 화면(REST, notices.routes.js)과 봇 도구(bot/tools/notices.js)가 같은 함수를 쓴다.
// 모든 함수는 "누가 하는지(user)"를 받는다 → 봇도 묻는 사람 권한을 넘지 못함
//   listNotices(user, { q, offset, limit }) → { notices, total, unread, canWrite }  (검색·페이지)
//   listNoticeEvents(user, from, to) → 캘린더에 띄울 일시 있는 공지 (내가 대상·내가 쓴 것)
//   getNotice(user, id)            → notice (+ 고칠 수 있으면 readers: { read, unread })
//   createNotice(user, input)      → notice     전체 공지는 관리자만, 부서 공지는 그 부서 사람 (관리자는 아무 부서)
//   updateNotice(user, id, input)  → notice     쓴 사람·관리자만
//   deleteNotice(user, id)         → true       쓴 사람·관리자만
//   markRead(user, id)             → true       공지를 열면 화면이 부름
//   remindUnread(user, id)         → { sent }   안 읽은 사람에게 다시 알림 (쓴 사람·관리자, 10분에 한 번)
// notice = { id, scope, department, title, body, must, pinned, eventDate, eventStart, eventEnd, author: { id, nickname, department }, createdAt, updatedAt,
//            forMe(내가 대상인지), read(내가 읽었나), readCount, total, fileIds, canEdit }
//
// 보이는 범위: 전체 공지 = 모두, 부서 공지 = 그 부서 사람 + 쓴 사람 + 관리자
// 읽음 수·전체 수는 "대상(전체 직원 또는 그 부서)" 기준. 누가 안 읽었는지 이름은 고칠 수 있는 사람(쓴 사람·관리자)에게만
// 첨부는 파일 id 만 내보냄 → 화면의 파일 카드가 보는 사람 권한으로 다시 확인 (못 보면 🔒)

const PEOPLE = `role != 'bot'`; // 공지 대상에 봇 계정은 빼고

const SELECT = `SELECT n.id, n.scope, n.department, n.title, n.body, n.must, n.pinned, n.author_id AS authorId,
  n.created_at AS createdAt, n.updated_at AS updatedAt, n.reminded_at AS remindedAt,
  n.event_date AS eventDate, n.event_start AS eventStart, n.event_end AS eventEnd,
  a.nickname AS authorName, a.department AS authorDept
  FROM notices n LEFT JOIN users a ON a.id = n.author_id`;

// 나에게 보이는 공지 조건 [sql, params]
function visible(user) {
  if (isAdmin(user)) return ['1 = 1', []];
  return [`(n.scope = 'all' OR (n.scope = 'department' AND n.department = ?) OR n.author_id = ?)`, [user.department ?? '', user.id]];
}

const forUser = (user, n) => (n.scope === 'all' ? user.role !== 'bot' : Boolean(user.department) && user.department === n.department);
const canEditOf = (user, n) => isAdmin(user) || n.authorId === user.id;

// 공지 줄 + 읽음 수·내 읽음·첨부를 붙여 내보내는 모양으로
async function decorate(user, rows) {
  if (!rows.length) return [];
  const ids = rows.map((n) => n.id);
  // 서로 기다릴 필요 없는 질의라 한꺼번에 (예전엔 6번을 차례로 기다려서 배포 환경에서 질의마다 약 0.05초씩 쌓였다)
  const [[[all]], [depts], reads, mine, stars, files] = await Promise.all([
    pool.query(`SELECT COUNT(*) AS n FROM users WHERE ${PEOPLE}`),
    pool.query(`SELECT department, COUNT(*) AS n FROM users WHERE ${PEOPLE} AND department IS NOT NULL GROUP BY department`),
    // 대상인 사람의 읽음만 셈 (관리자가 남의 부서 공지를 열어 본 것은 빼고)
    queryIn(
      `SELECT r.notice_id AS id, COUNT(*) AS n FROM notice_reads r
         JOIN users u ON u.id = r.user_id JOIN notices n ON n.id = r.notice_id
        WHERE r.notice_id IN (?) AND u.${PEOPLE} AND (n.scope = 'all' OR u.department = n.department)
        GROUP BY r.notice_id`,
      ids,
    ),
    queryIn('SELECT notice_id AS id FROM notice_reads WHERE user_id = ? AND notice_id IN (?)', ids, [user.id]),
    queryIn('SELECT notice_id AS id FROM notice_stars WHERE user_id = ? AND notice_id IN (?)', ids, [user.id]),
    queryIn('SELECT notice_id AS id, file_id AS fileId FROM notice_files WHERE notice_id IN (?) ORDER BY sort_order, file_id', ids),
  ]);
  const deptTotal = new Map(depts.map((d) => [d.department, d.n]));
  const readCount = new Map(reads.map((r) => [r.id, r.n]));
  const myRead = new Set(mine.map((r) => r.id));
  const myStar = new Set(stars.map((r) => r.id));
  return rows.map((n) => ({
    id: n.id,
    scope: n.scope,
    department: n.department,
    title: n.title,
    body: n.body,
    must: Boolean(n.must),
    pinned: Boolean(n.pinned),
    eventDate: n.eventDate ?? null,
    eventStart: n.eventStart ?? null,
    eventEnd: n.eventEnd ?? null,
    author: n.authorId ? { id: n.authorId, nickname: n.authorName, department: n.authorDept } : null,
    createdAt: n.createdAt,
    updatedAt: n.updatedAt,
    remindedAt: n.remindedAt,
    forMe: forUser(user, n),
    read: myRead.has(n.id),
    starred: myStar.has(n.id),
    readCount: readCount.get(n.id) ?? 0,
    total: n.scope === 'all' ? all.n : (deptTotal.get(n.department) ?? 0),
    fileIds: files.filter((f) => f.id === n.id).map((f) => f.fileId),
    canEdit: canEditOf(user, n),
  }));
}

async function rowOf(id) {
  const [[row]] = await pool.query(`${SELECT} WHERE n.id = ?`, [id]);
  return row ?? null;
}

// 보이는 공지 한 줄 (없거나 못 보면 404 — 있는지조차 알리지 않음)
async function visibleRow(user, id) {
  const [where, params] = visible(user);
  const [[row]] = await pool.query(`${SELECT} WHERE n.id = ? AND ${where}`, [id, ...params]);
  if (!row) throw notFound();
  return row;
}

// 쓸 수 있는 곳: 관리자 = 전체 + 모든 부서, 나머지 = 내 부서만
export async function writeOptions(user) {
  if (isAdmin(user)) {
    const [rows] = await pool.query('SELECT name FROM departments ORDER BY sort_order, name');
    return { all: true, departments: rows.map((r) => r.name) };
  }
  return { all: false, departments: user.department ? [user.department] : [] };
}

// ── 실시간 ──
// 대상(+ 쓴 사람 + 관리자)에게 "다시 불러와"만 → 화면이 자기 권한으로 다시 받으니 볼 수 없는 공지가 새지 않음
async function audienceRooms(n) {
  if (!n) return [];
  if (n.scope === 'all') return 'all';
  const [rows] = await pool.query(`SELECT id FROM users WHERE ${PEOPLE} AND (department = ? OR role IN ${ADMIN_ROLES_SQL} OR id = ?)`, [n.department, n.authorId ?? 0]);
  return rows.map((r) => `user:${r.id}`);
}

async function announce(event, data, ...notices) {
  const io = getIo();
  const targets = await Promise.all(notices.map(audienceRooms));
  if (targets.includes('all')) return io.emit(event, data);
  const rooms = [...new Set(targets.flat())];
  if (rooms.length) io.to(rooms).emit(event, data);
}

// 새 공지: 대상에게 알림(토스트). 쓴 사람은 빼고 (전체 공지는 모두에게 보내고 화면이 by.id 가 나면 무시)
async function announceNew(user, n) {
  const io = getIo();
  const data = { id: n.id, title: n.title, must: Boolean(n.must), scope: n.scope, department: n.department, by: { id: user.id, nickname: user.nickname } };
  if (n.scope === 'all') return io.emit('notice:new', data);
  const [rows] = await pool.query(`SELECT id FROM users WHERE ${PEOPLE} AND department = ? AND id != ?`, [n.department, user.id]);
  if (rows.length) io.to(rows.map((r) => `user:${r.id}`)).emit('notice:new', data);
}

// ── 쓰기 권한·값 확인 ──
// before: 고칠 때 원래 공지 — 쓴 사람이 다른 부서로 옮긴 뒤에도 원래 부서 공지는 그대로 고칠 수 있게
async function checkTarget(user, v, before = null) {
  if (v.scope === 'all') {
    if (!isAdmin(user)) throw forbidden('전체 공지는 관리자만 쓸 수 있어요. 부서 공지로 써 주세요.');
    return v;
  }
  if (!isAdmin(user)) {
    if (before?.scope === 'department' && (!v.department || v.department === before.department)) return { ...v, department: before.department };
    if (!user.department) throw forbidden('부서가 없어서 부서 공지를 쓸 수 없어요. 프로필에서 부서를 정해 주세요.');
    if (v.department && v.department !== user.department) throw forbidden('내 부서에만 공지를 쓸 수 있어요.');
    return { ...v, department: user.department };
  }
  if (!v.department) throw badRequest('공지할 부서를 골라 주세요.');
  const [[dept]] = await pool.query('SELECT 1 AS ok FROM departments WHERE name = ?', [v.department]);
  if (!dept) throw badRequest('없는 부서예요.');
  return v;
}

// 새로 붙인 파일은 쓰는 사람이 볼 수 있는 파일만
async function checkFiles(user, fileIds, keep = []) {
  for (const id of fileIds) {
    if (keep.includes(id)) continue;
    try {
      await findFile(user, id, 'view');
    } catch {
      throw badRequest('첨부할 수 없는 파일이 있어요. 내가 볼 수 있는 드라이브 파일만 붙일 수 있어요.');
    }
  }
}

const fileRows = (noticeId, fileIds) => fileIds.map((fid, i) => ['INSERT INTO notice_files (notice_id, file_id, sort_order) VALUES (?, ?, ?)', [noticeId, fid, i]]);

// ── 읽기 ──
// opts = { q, offset, limit } — q: 제목·내용·쓴 사람 이름에 든 글자 (공지 목록 패널의 검색·페이지)
// → { notices, total(조건에 맞는 전체 수), unread(내가 대상인데 안 읽은 전체 수), canWrite }
export async function listNotices(user, { q = '', offset = 0, limit = 100 } = {}) {
  const [where, params] = visible(user);
  const conds = [where];
  const args = [...params];
  const words = String(q ?? '').trim().slice(0, 50).split(/\s+/).filter(Boolean).slice(0, 5);
  for (const w of words) {
    const like = `%${w.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    conds.push(`(n.title LIKE ? ESCAPE '\\' OR n.body LIKE ? ESCAPE '\\' OR a.nickname LIKE ? ESCAPE '\\')`);
    args.push(like, like, like);
  }
  const whereAll = conds.join(' AND ');
  const size = Math.min(Math.max(Number(limit) || 100, 1), 100);
  const from = Math.max(Number(offset) || 0, 0);
  // 목록 · 전체 수 · 안 읽은 수 · 쓸 수 있는 곳은 서로 기다릴 필요가 없어 한꺼번에 (그다음 목록에 읽음 · 첨부 붙이기)
  const [[rows], [[{ total }]], [[{ unread }]], canWrite] = await Promise.all([
    pool.query(`${SELECT} WHERE ${whereAll} ORDER BY n.pinned DESC, n.created_at DESC, n.id DESC LIMIT ? OFFSET ?`, [...args, size, from]),
    pool.query(`SELECT COUNT(*) AS total FROM notices n LEFT JOIN users a ON a.id = n.author_id WHERE ${whereAll}`, args),
    // 안 읽은 수는 검색과 상관없이 "내가 대상인 공지" 전체에서
    user.role === 'bot'
      ? [[{ unread: 0 }]]
      : pool.query(
          `SELECT COUNT(*) AS unread FROM notices n
            WHERE (n.scope = 'all' OR (n.scope = 'department' AND n.department = ?))
              AND NOT EXISTS (SELECT 1 FROM notice_reads r WHERE r.notice_id = n.id AND r.user_id = ?)`,
          [user.department ?? '', user.id],
        ),
    writeOptions(user),
  ]);
  return { notices: await decorate(user, rows), total, unread, canWrite };
}

// 캘린더용: from~to 에 일시가 있는 공지 중 내가 대상이거나 내가 쓴 것 (관리자도 남의 부서 공지는 캘린더에 안 띄움)
// → [{ id, title, scope, department, must, read, eventDate, eventStart, eventEnd }]
export async function listNoticeEvents(user, from, to) {
  checkRange(from, to);
  if (user.role === 'bot') return [];
  const [rows] = await pool.query(
    `SELECT n.id, n.title, n.scope, n.department, n.must, n.event_date AS eventDate, n.event_start AS eventStart, n.event_end AS eventEnd,
            EXISTS (SELECT 1 FROM notice_reads r WHERE r.notice_id = n.id AND r.user_id = ?) AS read
       FROM notices n
      WHERE n.event_date BETWEEN ? AND ?
        AND (n.scope = 'all' OR (n.scope = 'department' AND n.department = ?) OR n.author_id = ?)
      ORDER BY n.event_date, n.event_start, n.id LIMIT 500`,
    [user.id, from, to, user.department ?? '', user.id],
  );
  return rows.map((r) => ({ ...r, must: Boolean(r.must), read: Boolean(r.read) }));
}

export async function getNotice(user, id) {
  const row = await visibleRow(user, id);
  const [notice] = await decorate(user, [row]);
  if (notice.canEdit) {
    // 대상 전원과 읽은 시각 (봇 빼고)
    const [people] = await pool.query(
      `SELECT u.id, u.nickname, u.department, r.read_at AS readAt FROM users u
         LEFT JOIN notice_reads r ON r.user_id = u.id AND r.notice_id = ?
        WHERE u.${PEOPLE} AND (? = 'all' OR u.department = ?)
        ORDER BY u.nickname`,
      [id, row.scope, row.department ?? ''],
    );
    notice.readers = {
      read: people.filter((p) => p.readAt).sort((a, b) => b.readAt.localeCompare(a.readAt)),
      unread: people.filter((p) => !p.readAt).map(({ readAt, ...p }) => p),
    };
  }
  return notice;
}

// ── 쓰기 ──
export async function createNotice(user, input) {
  const v = await checkTarget(user, cleanNotice(input));
  await checkFiles(user, v.fileIds);
  const [r] = await pool.query(
    'INSERT INTO notices (scope, department, title, body, must, pinned, author_id, event_date, event_start, event_end) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [v.scope, v.department, v.title, v.body, v.must ? 1 : 0, v.pinned ? 1 : 0, user.id, v.eventDate, v.eventStart, v.eventEnd],
  );
  const id = r.insertId;
  // 첨부 + 쓴 사람은 읽은 것으로
  await batch([...fileRows(id, v.fileIds), ['INSERT OR IGNORE INTO notice_reads (notice_id, user_id) VALUES (?, ?)', [id, user.id]]]);
  const row = await rowOf(id);
  await announce('notice:changed', {}, row);
  await announceNew(user, row);
  return getNotice(user, id);
}

export async function updateNotice(user, id, input) {
  const before = await visibleRow(user, id);
  if (!canEditOf(user, before)) throw forbidden('쓴 사람과 관리자만 고칠 수 있어요.');
  // 대상 확인은 고치는 사람 기준. 단 원래 부서 공지는 쓴 사람이 부서를 옮겼어도 그 부서 그대로 고칠 수 있음
  const v = await checkTarget(user, cleanNotice(input), before);
  const [kept] = await pool.query('SELECT file_id AS id FROM notice_files WHERE notice_id = ? ORDER BY sort_order, file_id', [id]);
  await checkFiles(user, v.fileIds, kept.map((k) => k.id));
  // "수정됨"은 내용이 바뀔 때만 (고정만 켜고 끄는 건 수정이 아님)
  const edited =
    v.scope !== before.scope ||
    (v.department ?? null) !== (before.department ?? null) ||
    v.title !== before.title ||
    v.body !== before.body ||
    v.must !== Boolean(before.must) ||
    v.eventDate !== (before.eventDate ?? null) ||
    v.eventStart !== (before.eventStart ?? null) ||
    v.eventEnd !== (before.eventEnd ?? null) ||
    v.fileIds.join(',') !== kept.map((k) => k.id).join(',');
  await batch([
    [
      `UPDATE notices SET scope = ?, department = ?, title = ?, body = ?, must = ?, pinned = ?, event_date = ?, event_start = ?, event_end = ?${edited ? `, updated_at = datetime('now', '+9 hours')` : ''} WHERE id = ?`,
      [v.scope, v.department, v.title, v.body, v.must ? 1 : 0, v.pinned ? 1 : 0, v.eventDate, v.eventStart, v.eventEnd, id],
    ],
    ['DELETE FROM notice_files WHERE notice_id = ?', [id]],
    ...fileRows(id, v.fileIds),
  ]);
  const after = await rowOf(id);
  await announce('notice:changed', {}, before, after); // 대상을 줄였으면 빠진 사람 화면에서도 사라지게
  return getNotice(user, id);
}

export async function deleteNotice(user, id) {
  const before = await visibleRow(user, id);
  if (!canEditOf(user, before)) throw forbidden('쓴 사람과 관리자만 지울 수 있어요.');
  await pool.query('DELETE FROM notices WHERE id = ?', [id]);
  await announce('notice:changed', {}, before);
  return true;
}

export async function markRead(user, id) {
  const row = await visibleRow(user, id);
  const [r] = await pool.query('INSERT OR IGNORE INTO notice_reads (notice_id, user_id) VALUES (?, ?)', [id, user.id]);
  if (r.affectedRows) {
    // 내 다른 탭(안 읽은 수)과 쓴 사람·관리자(읽음 수)만 다시 불러오면 됨
    const [admins] = await pool.query(`SELECT id FROM users WHERE role IN ${ADMIN_ROLES_SQL}`);
    const rooms = new Set([`user:${user.id}`, ...admins.map((a) => `user:${a.id}`)]);
    if (row.authorId) rooms.add(`user:${row.authorId}`);
    getIo().to([...rooms]).emit('notice:changed', {});
  }
  return true;
}

// ★ 중요 표시 (나만 보는 표시, 볼 수 있는 공지면 누구나). on: true 켜기 / false 끄기
export async function setStar(user, id, on) {
  await visibleRow(user, id);
  if (on) await pool.query('INSERT OR IGNORE INTO notice_stars (notice_id, user_id) VALUES (?, ?)', [id, user.id]);
  else await pool.query('DELETE FROM notice_stars WHERE notice_id = ? AND user_id = ?', [id, user.id]);
  getIo().to(`user:${user.id}`).emit('notice:changed', {}); // 내 다른 탭만
  return Boolean(on);
}

export async function remindUnread(user, id) {
  const row = await visibleRow(user, id);
  if (!canEditOf(user, row)) throw forbidden('쓴 사람과 관리자만 다시 알릴 수 있어요.');
  if (row.remindedAt) {
    const [[gap]] = await pool.query(`SELECT (julianday(datetime('now', '+9 hours')) - julianday(?)) * 1440 AS minutes`, [row.remindedAt]);
    if (gap.minutes < REMIND_GAP_MIN) {
      throw Object.assign(new Error(`다시 알리기는 ${REMIND_GAP_MIN}분에 한 번이에요. ${Math.ceil(REMIND_GAP_MIN - gap.minutes)}분 뒤에 다시 해 주세요.`), { status: 429 });
    }
  }
  const [unread] = await pool.query(
    `SELECT u.id FROM users u WHERE u.${PEOPLE} AND (? = 'all' OR u.department = ?) AND u.id != ?
        AND NOT EXISTS (SELECT 1 FROM notice_reads r WHERE r.notice_id = ? AND r.user_id = u.id)`,
    [row.scope, row.department ?? '', user.id, id],
  );
  if (!unread.length) return { sent: 0 };
  await pool.query(`UPDATE notices SET reminded_at = datetime('now', '+9 hours') WHERE id = ?`, [id]);
  getIo()
    .to(unread.map((u) => `user:${u.id}`))
    .emit('notice:remind', { id, title: row.title, must: Boolean(row.must), by: { id: user.id, nickname: user.nickname } });
  return { sent: unread.length };
}

export { notFound, badRequest };
