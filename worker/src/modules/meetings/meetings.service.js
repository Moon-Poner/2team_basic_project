import { pool, batch, queryIn } from '../../lib/db.js';
import { getIo } from '../../realtime/io.js';
import { checkRange, isDate } from '../calendar/calendar.rules.js';
import { cleanBooking, cleanRoom, weeklyDates, nowKst, toMin, OPEN, CLOSE, STEP_MIN, badRequest, forbidden, notFound, conflict } from './meetings.rules.js';
import { isAdmin } from '../../lib/roles.js';

// 회의실 예약. 화면(REST, meetings.routes.js)과 봇 도구(bot/tools/meetings.js)가 같은 함수를 쓴다.
// 모든 함수는 "누가 하는지(user)"를 받는다
//   listRooms(user)                    → { rooms, canManage }        회의실 (관리자는 닫은 회의실도 고칠 수 있음)
//   createRoom · updateRoom · deleteRoom(user, …)                    관리자만. 앞으로 예약이 있으면 지우지 못함 (잠시 닫기)
//   listDay(user, date)                → [booking]                    그날 모든 회의실 예약 (시간표, 누구나 봄)
//   listMine(user, from, to)           → [booking]                    내가 예약했거나 초대받은 것 (캘린더·홈)
//   freeRooms(user, { date, start, end, people }) → [room]            그 시간에 빈 회의실 (봇·예약 창)
//   freeTimes(user, date)              → [{ room, free: [[start, end]] }]  그날 회의실마다 빈 시간 (봇)
//   getBooking(user, id)               → booking
//   createBooking(user, input, { skipTaken }) → { bookings, skipped } 매주 반복이면 여러 개. 겹치는 주가 있으면 409 (skipTaken 이면 빼고)
//   updateBooking(user, id, input)     → booking                      예약한 사람·관리자, 이 예약 하나만
//   cancelBooking(user, id, { series }) → { cancelled }               예약한 사람·관리자. series: 이 예약부터 뒤의 반복까지
//   leaveBooking(user, id)             → true                          초대받은 사람이 "참석 빠지기"
// booking = { id, room: { id, name, location }, date, start, end, title, memo, owner: { id, nickname, department },
//             attendees: [{ id, nickname, department }], seriesId, mine, invited, canEdit, past }
//
// 시간표는 회사 공용이라 누구나 모든 예약(이름·예약한 사람·참석자)을 본다.
// 실시간: 바뀌면 모두에게 meeting:changed (화면이 다시 받음), 초대·변경·취소는 참석자에게 meeting:invite · meeting:update · meeting:cancel

const canEditOf = (user, b) => isAdmin(user) || b.ownerId === user.id;
const isPast = (b, now = nowKst()) => b.date < now.date || (b.date === now.date && b.end <= now.time);

const SELECT = `SELECT b.id, b.room_id AS roomId, r.name AS roomName, r.location AS roomLocation, b.date,
  b.start_time AS start, b.end_time AS "end", b.title, b.memo, b.owner_id AS ownerId, u.nickname AS ownerName, u.department AS ownerDept,
  b.series_id AS seriesId, b.created_at AS createdAt, b.updated_at AS updatedAt
  FROM meeting_bookings b JOIN meeting_rooms r ON r.id = b.room_id LEFT JOIN users u ON u.id = b.owner_id`;
const ORDER = 'ORDER BY b.date, b.start_time, r.sort_order, r.id';

async function decorate(user, rows) {
  if (!rows.length) return [];
  const people = await queryIn(
    `SELECT a.booking_id AS bookingId, u.id, u.nickname, u.department FROM meeting_attendees a JOIN users u ON u.id = a.user_id
      WHERE a.booking_id IN (?) ORDER BY u.nickname`,
    rows.map((b) => b.id),
  );
  const now = nowKst();
  return rows.map((b) => {
    const attendees = people.filter((p) => p.bookingId === b.id).map(({ bookingId, ...p }) => p);
    return {
      id: b.id,
      room: { id: b.roomId, name: b.roomName, location: b.roomLocation },
      date: b.date,
      start: b.start,
      end: b.end,
      title: b.title,
      memo: b.memo,
      owner: { id: b.ownerId, nickname: b.ownerName ?? '(알 수 없음)', department: b.ownerDept ?? null },
      attendees,
      seriesId: b.seriesId ?? null,
      mine: b.ownerId === user.id,
      invited: attendees.some((p) => p.id === user.id),
      canEdit: canEditOf(user, b),
      past: isPast(b, now),
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
    };
  });
}

async function rowOf(id) {
  const [[row]] = await pool.query(`${SELECT} WHERE b.id = ?`, [id]);
  if (!row) throw notFound();
  return row;
}

// ── 실시간 ──
const changed = () => getIo().emit('meeting:changed', {});
const toUsers = (ids, event, data) => {
  const rooms = [...new Set(ids)].map((id) => `user:${id}`);
  if (rooms.length) getIo().to(rooms).emit(event, data);
};
const brief = (row, by, extra = {}) => ({ id: row.id, title: row.title, date: row.date, start: row.start, end: row.end, room: row.roomName, by: { id: by.id, nickname: by.nickname }, ...extra });

// ── 회의실 ──
const ROOM_SELECT = 'SELECT id, name, location, capacity, equipment, open, sort_order AS sortOrder FROM meeting_rooms';
const roomOut = (r) => ({ ...r, open: Boolean(r.open) });

export async function listRooms(user) {
  const [rows] = await pool.query(`${ROOM_SELECT} ORDER BY sort_order, id`);
  return { rooms: rows.map(roomOut), canManage: isAdmin(user) };
}

async function roomById(id) {
  const [[row]] = await pool.query(`${ROOM_SELECT} WHERE id = ?`, [id]);
  if (!row) throw notFound('회의실');
  return roomOut(row);
}

const adminOnly = (user) => {
  if (!isAdmin(user)) throw forbidden('회의실은 관리자만 관리할 수 있어요.');
};
const sameName = (err) => {
  if (err.code === 'ER_DUP_ENTRY') throw conflict('같은 이름의 회의실이 있어요.');
  throw err;
};

export async function createRoom(user, input) {
  adminOnly(user);
  const v = cleanRoom(input);
  const [r] = await pool
    .query('INSERT INTO meeting_rooms (name, location, capacity, equipment, open, sort_order) VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM meeting_rooms))', [v.name, v.location, v.capacity, v.equipment, v.open ? 1 : 0])
    .catch(sameName);
  changed();
  return roomById(r.insertId);
}

export async function updateRoom(user, id, input) {
  adminOnly(user);
  await roomById(id);
  const v = cleanRoom(input);
  await pool.query('UPDATE meeting_rooms SET name = ?, location = ?, capacity = ?, equipment = ?, open = ? WHERE id = ?', [v.name, v.location, v.capacity, v.equipment, v.open ? 1 : 0, id]).catch(sameName);
  changed();
  return roomById(id);
}

// 앞으로(오늘 포함) 예약이 있으면 지우지 않음 → 잠시 닫기를 쓰게. 지난 예약은 같이 지워짐
export async function deleteRoom(user, id) {
  adminOnly(user);
  await roomById(id);
  const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM meeting_bookings WHERE room_id = ? AND date >= ?', [id, nowKst().date]);
  if (n > 0) throw conflict(`앞으로 예약이 ${n}건 있어서 지울 수 없어요. 대신 "잠시 닫기"로 새 예약을 막아 주세요.`);
  await pool.query('DELETE FROM meeting_rooms WHERE id = ?', [id]);
  changed();
  return true;
}

// ── 읽기 ──
export async function listDay(user, date) {
  if (!isDate(date)) throw badRequest('날짜는 YYYY-MM-DD 로 보내 주세요.');
  const [rows] = await pool.query(`${SELECT} WHERE b.date = ? ${ORDER}`, [date]);
  return decorate(user, rows);
}

export async function listMine(user, from, to) {
  checkRange(from, to);
  const [rows] = await pool.query(
    `${SELECT} WHERE b.date BETWEEN ? AND ?
        AND (b.owner_id = ? OR EXISTS (SELECT 1 FROM meeting_attendees a WHERE a.booking_id = b.id AND a.user_id = ?))
      ${ORDER} LIMIT 500`,
    [from, to, user.id, user.id],
  );
  return decorate(user, rows);
}

export async function getBooking(user, id) {
  const [booking] = await decorate(user, [await rowOf(id)]);
  return booking;
}

// 그 시간에 빈 회의실 (열린 회의실, 인원이 맞는 것)
export async function freeRooms(_user, { date, start, end, people = 1 }) {
  if (!isDate(date)) throw badRequest('날짜는 YYYY-MM-DD 로 보내 주세요.');
  if (!/^\d{2}:\d{2}$/.test(start ?? '') || !/^\d{2}:\d{2}$/.test(end ?? '') || end <= start) throw badRequest('시작·끝 시각(HH:MM)을 확인해 주세요.');
  const [rows] = await pool.query(
    `${ROOM_SELECT} WHERE open = 1 AND capacity >= ?
        AND NOT EXISTS (SELECT 1 FROM meeting_bookings b WHERE b.room_id = meeting_rooms.id AND b.date = ? AND b.start_time < ? AND ? < b.end_time)
      ORDER BY capacity, sort_order, id`,
    [Math.max(1, Number(people) || 1), date, end, start],
  );
  return rows.map(roomOut);
}

// 그날 회의실마다 빈 시간 [[시작, 끝]] (오늘이면 지금 이후만, 30분 단위로 맞춤)
export async function freeTimes(_user, date) {
  if (!isDate(date)) throw badRequest('날짜는 YYYY-MM-DD 로 보내 주세요.');
  const [rooms] = await pool.query(`${ROOM_SELECT} WHERE open = 1 ORDER BY sort_order, id`);
  const [rows] = await pool.query('SELECT room_id AS roomId, start_time AS start, end_time AS "end" FROM meeting_bookings WHERE date = ? ORDER BY start_time', [date]);
  const now = nowKst();
  const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  let from = toMin(OPEN);
  if (date < now.date) from = toMin(CLOSE);
  else if (date === now.date) from = Math.max(from, Math.ceil(toMin(now.time) / STEP_MIN) * STEP_MIN);
  return rooms.map((room) => {
    const free = [];
    let at = from;
    for (const b of rows.filter((x) => x.roomId === room.id)) {
      if (toMin(b.start) > at) free.push([hm(at), b.start]);
      at = Math.max(at, toMin(b.end));
    }
    if (at < toMin(CLOSE)) free.push([hm(at), CLOSE]);
    return { room: roomOut(room), free };
  });
}

// ── 쓰기 ──
// 초대할 사람: 있는 직원(봇 빼고), 예약한 사람은 빼고
async function checkAttendees(ids, ownerId) {
  const list = ids.filter((id) => id !== ownerId);
  if (!list.length) return [];
  const found = await queryIn(`SELECT id FROM users WHERE role != 'bot' AND id IN (?)`, list);
  if (found.length !== list.length) throw badRequest('초대할 수 없는 사람이 있어요. 목록에서 다시 골라 주세요.');
  return list;
}

const overlapSql = 'SELECT 1 FROM meeting_bookings x WHERE x.room_id = ? AND x.date = ? AND x.start_time < ? AND ? < x.end_time';

// 겹치는 예약이 있는 날짜들
async function takenDates(roomId, dates, start, end, exceptId = 0) {
  const rows = await queryIn(`SELECT DISTINCT date FROM meeting_bookings WHERE room_id = ? AND start_time < ? AND ? < end_time AND id != ? AND date IN (?)`, dates, [roomId, end, start, exceptId]);
  return rows.map((r) => r.date).sort();
}

// 겹치지 않을 때만 넣는 INSERT (검사와 넣기가 한 쿼리 → 동시에 눌러도 둘 다 들어가지 않음)
const insertStmt = (user, v, date, seriesId) => [
  `INSERT INTO meeting_bookings (room_id, date, start_time, end_time, title, memo, owner_id, series_id)
   SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM meeting_rooms WHERE id = ? AND open = 1) AND NOT EXISTS (${overlapSql})`,
  [v.roomId, date, v.start, v.end, v.title, v.memo, user.id, seriesId, v.roomId, v.roomId, date, v.end, v.start],
];

const md = (key) => `${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))}`;

export async function createBooking(user, input, { skipTaken = false } = {}) {
  if (user.role === 'bot') throw forbidden('봇은 예약할 수 없어요.');
  const v = cleanBooking(input);
  const room = await roomById(v.roomId);
  if (!room.open) throw conflict(`${room.name}은(는) 지금 닫혀 있어요. 다른 회의실을 골라 주세요.`);
  const attendees = await checkAttendees(v.attendees, user.id);
  const dates = weeklyDates(v.date, v.repeatWeeks);
  const taken = await takenDates(v.roomId, dates, v.start, v.end);
  if (taken.length && (!skipTaken || taken.length === dates.length)) {
    const msg =
      dates.length === 1
        ? `그 시간에는 ${room.name}에 이미 예약이 있어요. 시간이나 회의실을 바꿔 주세요.`
        : taken.length === dates.length
          ? `모든 주에 ${room.name} 예약이 이미 있어요.`
          : `${taken.map(md).join(', ')} 에는 ${room.name}에 이미 예약이 있어요.`;
    throw conflict(msg, { code: 'taken', taken });
  }
  const todo = dates.filter((d) => !taken.includes(d));

  // 첫 예약 → 그 id 가 반복 묶음 번호 → 나머지는 한 번에
  const [firstSql, firstArgs] = insertStmt(user, v, todo[0], null);
  const [first] = await pool.query(firstSql, firstArgs);
  if (!first.affectedRows) throw conflict(`방금 다른 사람이 ${room.name}을(를) 예약했어요. 시간표를 다시 확인해 주세요.`, { code: 'taken', taken: [todo[0]] });
  const ids = [first.insertId];
  const skipped = [...taken];
  if (todo.length > 1) {
    const seriesId = first.insertId;
    const results = await batch([['UPDATE meeting_bookings SET series_id = ? WHERE id = ?', [seriesId, seriesId]], ...todo.slice(1).map((d) => insertStmt(user, v, d, seriesId))]);
    results.slice(1).forEach((res, i) => {
      if (res.meta.changes) ids.push(res.meta.last_row_id);
      else skipped.push(todo[i + 1]); // 그 사이 누가 먼저 예약한 주
    });
  }
  if (attendees.length) {
    const rows = ids.flatMap((id) => attendees.map((uid) => [id, uid]));
    for (let i = 0; i < rows.length; i += 40) await pool.query('INSERT OR IGNORE INTO meeting_attendees (booking_id, user_id) VALUES ?', [rows.slice(i, i + 40)]);
  }
  changed();
  const firstRow = await rowOf(ids[0]);
  if (attendees.length) toUsers(attendees, 'meeting:invite', brief(firstRow, user, { weeks: ids.length }));
  const [rows] = await pool.query(`${SELECT} WHERE b.id IN (?) ${ORDER}`, [ids]);
  return { bookings: await decorate(user, rows), skipped: skipped.sort() };
}

async function editable(user, id, what) {
  const before = await rowOf(id);
  if (!canEditOf(user, before)) throw forbidden(`예약한 사람과 관리자만 ${what} 수 있어요.`);
  if (isPast(before)) throw badRequest(`이미 끝난 예약은 ${what} 수 없어요.`);
  return before;
}

export async function updateBooking(user, id, input) {
  const before = await editable(user, id, '고칠');
  const v = cleanBooking({ ...input, repeatWeeks: 1 });
  if (v.roomId !== before.roomId) {
    const room = await roomById(v.roomId);
    if (!room.open) throw conflict(`${room.name}은(는) 지금 닫혀 있어요. 다른 회의실을 골라 주세요.`);
  }
  const attendees = await checkAttendees(v.attendees, before.ownerId);
  const [r] = await pool.query(
    `UPDATE meeting_bookings SET room_id = ?, date = ?, start_time = ?, end_time = ?, title = ?, memo = ?, updated_at = datetime('now', '+9 hours')
      WHERE id = ? AND NOT EXISTS (${overlapSql} AND x.id != ?)`,
    [v.roomId, v.date, v.start, v.end, v.title, v.memo, id, v.roomId, v.date, v.end, v.start, id],
  );
  if (!r.affectedRows) throw conflict('그 시간에는 이미 다른 예약이 있어요. 시간이나 회의실을 바꿔 주세요.', { code: 'taken', taken: [v.date] });
  const [oldRows] = await pool.query('SELECT user_id AS id FROM meeting_attendees WHERE booking_id = ?', [id]);
  const old = oldRows.map((p) => p.id);
  const added = attendees.filter((p) => !old.includes(p));
  const removed = old.filter((p) => !attendees.includes(p));
  const changes = [
    ...removed.map((p) => ['DELETE FROM meeting_attendees WHERE booking_id = ? AND user_id = ?', [id, p]]),
    ...added.map((p) => ['INSERT OR IGNORE INTO meeting_attendees (booking_id, user_id) VALUES (?, ?)', [id, p]]),
  ];
  if (changes.length) await batch(changes); // D1 batch 는 빈 목록이면 오류
  changed();
  const after = await rowOf(id);
  const moved = after.date !== before.date || after.start !== before.start || after.end !== before.end || after.roomId !== before.roomId;
  if (added.length) toUsers(added, 'meeting:invite', brief(after, user));
  const stay = attendees.filter((p) => !added.includes(p));
  if (moved) toUsers([...stay, ...(before.ownerId !== user.id ? [before.ownerId] : [])], 'meeting:update', brief(after, user));
  if (removed.length) toUsers(removed, 'meeting:cancel', brief(before, user, { removed: true }));
  return getBooking(user, id);
}

export async function cancelBooking(user, id, { series = false } = {}) {
  const before = await editable(user, id, '취소할');
  let ids = [id];
  if (series && before.seriesId) {
    const [rows] = await pool.query('SELECT id FROM meeting_bookings WHERE series_id = ? AND date >= ?', [before.seriesId, before.date]);
    ids = [...new Set([id, ...rows.map((r) => r.id)])];
  }
  const people = await queryIn('SELECT DISTINCT user_id AS id FROM meeting_attendees WHERE booking_id IN (?)', ids);
  for (let i = 0; i < ids.length; i += 90) await pool.query('DELETE FROM meeting_bookings WHERE id IN (?)', [ids.slice(i, i + 90)]);
  changed();
  const notify = [...people.map((p) => p.id), ...(before.ownerId !== user.id ? [before.ownerId] : [])].filter((p) => p !== user.id);
  toUsers(notify, 'meeting:cancel', brief(before, user, { weeks: ids.length }));
  return { cancelled: ids.length };
}

export async function leaveBooking(user, id) {
  const row = await rowOf(id);
  const [r] = await pool.query('DELETE FROM meeting_attendees WHERE booking_id = ? AND user_id = ?', [id, user.id]);
  if (!r.affectedRows) throw badRequest('초대받은 예약이 아니에요.');
  changed();
  toUsers([row.ownerId], 'meeting:leave', brief(row, user));
  return true;
}
