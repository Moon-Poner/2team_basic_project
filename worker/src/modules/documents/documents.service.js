import { pool, batch, queryIn } from '../../lib/db.js';
import { getIo } from '../../realtime/io.js';
import { findFile } from '../drive/drive.service.js';
import { checkRange, isDate } from '../calendar/calendar.rules.js';
import { nowKst, addDays, daysBetween } from '../meetings/meetings.rules.js';
import { cleanDoc, checkStatus, cleanNote, cleanReason, LIMITS, DIR_LABEL, FIRST_STATUS, DONE_STATUS, WITHDRAWN, ALL_STATUSES, CLOSED_SQL, badRequest, forbidden, notFound } from './documents.rules.js';
import { isAdmin } from '../../lib/roles.js';

// 공문 대장. 화면(REST, documents.routes.js)과 봇 도구(bot/tools/documents.js)가 같은 함수를 쓴다. 모두 "누가 하는지(user)"를 받는다
//   listDocs(user, { dir, status, q, mine, offset, limit }) → { docs, total, counts, myOpen }
//   getDoc(user, id)                → doc (+ files, notes, replies(회신), original(회신하는 원문))
//   createDoc(user, dir, input)     → doc   문서번호는 서버가 (수신-2026-001), 담당자를 정하면 알림
//   updateDoc(user, id, input)      → doc   발송완료한 발신 공문은 먼저 "발송 취소"
//   setStatus(user, id, status, reason) → doc   회신(발신)을 발송완료하면 원문(수신)도 처리완료. 발송 취소(발송완료 → 작성중)는 사유 필수
//   withdrawDoc(user, id, reason)   → doc   철회 (수신: 보낸 곳이 철회 / 발신: 보낸 공문 거둬들임). 철회 취소는 setStatus 로 단계를 다시 고르기
//   deleteDoc(user, id)             → true  등록한 사람 · 관리자
//   addNote(user, id, body) · deleteNote(user, noteId)   검토 의견 (담당자 · 등록한 사람에게 알림)
//   dueList(user, from, to)         → 캘린더: 그 기간에 회신 기한인 내 공문 (담당 · 내 부서 담당 · 내가 등록)
//   remindDue()                     → 예약 실행: 회신 기한 하루 전 · 당일 알림 (하루 한 번)
// doc = { id, dir, docNo, title, org, orgRef, docDate, body, status, department, assignee: { id, nickname, department } | null,
//         dueDate, dueIn(오늘부터 남은 날, 처리 끝났으면 null), replyTo, cc, signer, createdBy, sentAt, doneAt, createdAt, updatedAt,
//         fileIds, replyCount, noteCount, canEdit, canDelete, mineAssigned }
// 보기: 직원 누구나. 실시간: 바뀌면 모두에게 document:changed (화면이 다시 받음)

const SELECT = `SELECT d.id, d.dir, d.doc_no AS docNo, d.title, d.org, d.org_ref AS orgRef, d.doc_date AS docDate, d.body, d.status,
  d.department, d.assignee_id AS assigneeId, a.nickname AS assigneeName, a.department AS assigneeDept, d.due_date AS dueDate,
  d.reply_to AS replyTo, d.cc, d.signer, d.created_by AS createdById, c.nickname AS creatorName, d.sent_at AS sentAt, d.done_at AS doneAt,
  d.created_at AS createdAt, d.updated_at AS updatedAt,
  (SELECT COUNT(*) FROM official_docs r WHERE r.reply_to = d.id) AS replyCount,
  (SELECT COUNT(*) FROM official_doc_notes n WHERE n.doc_id = d.id AND n.kind = 'comment') AS noteCount
  FROM official_docs d LEFT JOIN users a ON a.id = d.assignee_id LEFT JOIN users c ON c.id = d.created_by`;

const canEditOf = (user, d) => isAdmin(user) || d.createdById === user.id || d.assigneeId === user.id || (Boolean(d.department) && user.department === d.department);
const canDeleteOf = (user, d) => isAdmin(user) || d.createdById === user.id;
const isOpen = (d) => d.status !== DONE_STATUS[d.dir] && d.status !== WITHDRAWN;

function shape(user, d, files = []) {
  const today = nowKst().date;
  return {
    id: d.id,
    dir: d.dir,
    docNo: d.docNo,
    title: d.title,
    org: d.org,
    orgRef: d.orgRef,
    docDate: d.docDate,
    body: d.body,
    status: d.status,
    department: d.department,
    assignee: d.assigneeId ? { id: d.assigneeId, nickname: d.assigneeName, department: d.assigneeDept } : null,
    dueDate: d.dueDate,
    dueIn: d.dueDate && isOpen(d) ? daysBetween(today, d.dueDate) : null,
    replyTo: d.replyTo,
    cc: d.cc,
    signer: d.signer,
    createdBy: d.createdById ? { id: d.createdById, nickname: d.creatorName } : null,
    sentAt: d.sentAt,
    doneAt: d.doneAt,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    fileIds: files,
    replyCount: d.replyCount,
    noteCount: d.noteCount,
    canEdit: canEditOf(user, d),
    canDelete: canDeleteOf(user, d),
    mineAssigned: d.assigneeId === user.id,
  };
}

async function rowOf(id) {
  const [[row]] = await pool.query(`${SELECT} WHERE d.id = ?`, [id]);
  if (!row) throw notFound();
  return row;
}

// ── 실시간 · 기록 ──
const changed = () => getIo().emit('document:changed', {});
const toUsers = (ids, event, data) => {
  const rooms = [...new Set(ids.filter(Boolean))].map((id) => `user:${id}`);
  if (rooms.length) getIo().to(rooms).emit(event, data);
};
const brief = (d, by, extra = {}) => ({ id: d.id, docNo: d.docNo, title: d.title, org: d.org, dueDate: d.dueDate, by: { id: by.id, nickname: by.nickname }, ...extra });
const event = (docId, user, body) => ['INSERT INTO official_doc_notes (doc_id, user_id, kind, body) VALUES (?, ?, ?, ?)', [docId, user?.id ?? null, 'event', body]];

// 담당 부서만 정했으면 그 부서 사람, 담당자를 정했으면 그 사람
async function audienceOf(d) {
  if (d.assigneeId) return [d.assigneeId];
  if (!d.department) return [];
  const [rows] = await pool.query(`SELECT id FROM users WHERE role != 'bot' AND department = ?`, [d.department]);
  return rows.map((r) => r.id);
}

// ── 값 확인 ──
async function checkRefs(user, v, keepFiles = []) {
  if (v.department) {
    const [[dept]] = await pool.query('SELECT 1 AS ok FROM departments WHERE name = ?', [v.department]);
    if (!dept) throw badRequest('없는 부서예요.');
  }
  if (v.assigneeId) {
    const [[u]] = await pool.query(`SELECT department FROM users WHERE id = ? AND role != 'bot'`, [v.assigneeId]);
    if (!u) throw badRequest('담당자를 다시 골라 주세요.');
    if (!v.department) v.department = u.department ?? null; // 담당자만 고르면 그 사람 부서가 담당 부서
  }
  if (v.replyTo) {
    const [[orig]] = await pool.query('SELECT dir FROM official_docs WHERE id = ?', [v.replyTo]);
    if (!orig || orig.dir !== 'in') throw badRequest('회신할 수신 공문을 다시 골라 주세요.');
  }
  for (const id of v.fileIds) {
    if (keepFiles.includes(id)) continue;
    try {
      await findFile(user, id, 'view');
    } catch {
      throw badRequest('첨부할 수 없는 파일이 있어요. 내가 볼 수 있는 드라이브 파일만 붙일 수 있어요.');
    }
  }
  return v;
}
const fileRows = (docId, ids) => ids.map((fid, i) => ['INSERT INTO official_doc_files (doc_id, file_id, sort_order) VALUES (?, ?, ?)', [docId, fid, i]]);

// ── 읽기 ──
// 걸러내기 조건 → [where, args]
// org: 상대 기관 (정확히 같은 이름), statuses: 상태 여러 개 ['접수', '검토중'], from · to: 공문 일자 범위 (둘 다 포함)
function whereOf(user, { dir, status, q, mine, org, statuses, from, to }) {
  const conds = ['1 = 1'];
  const args = [];
  if (org) {
    conds.push('d.org = ?');
    args.push(String(org).slice(0, LIMITS.org));
  }
  const pick = (Array.isArray(statuses) ? statuses : []).filter((x) => ALL_STATUSES.includes(x));
  if (pick.length) {
    conds.push(`d.status IN (${pick.map(() => '?').join(', ')})`);
    args.push(...pick);
  }
  if (from && isDate(from)) {
    conds.push('d.doc_date >= ?');
    args.push(from);
  }
  if (to && isDate(to)) {
    conds.push('d.doc_date <= ?');
    args.push(to);
  }
  if (dir === 'in' || dir === 'out') {
    conds.push('d.dir = ?');
    args.push(dir);
  }
  if (status === 'open') conds.push(`d.status NOT IN ${CLOSED_SQL}`);
  else if (status === 'done') conds.push(`d.status IN ${CLOSED_SQL}`);
  else if (status && ALL_STATUSES.includes(status)) {
    conds.push('d.status = ?');
    args.push(status);
  }
  if (mine === 'assigned') {
    conds.push('(d.assignee_id = ? OR (d.assignee_id IS NULL AND d.department IS NOT NULL AND d.department = ?))');
    args.push(user.id, user.department ?? '');
  } else if (mine === 'created') {
    conds.push('d.created_by = ?');
    args.push(user.id);
  }
  const words = String(q ?? '').trim().slice(0, LIMITS.q).split(/\s+/).filter(Boolean).slice(0, 5);
  for (const w of words) {
    const like = `%${w.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    conds.push(`(d.title LIKE ? ESCAPE '\\' OR d.org LIKE ? ESCAPE '\\' OR d.doc_no LIKE ? ESCAPE '\\' OR d.org_ref LIKE ? ESCAPE '\\' OR d.body LIKE ? ESCAPE '\\')`);
    args.push(like, like, like, like, like);
  }
  return [conds.join(' AND '), args];
}
const countWhere = async ([where, args]) => (await pool.query(`SELECT COUNT(*) AS n FROM official_docs d WHERE ${where}`, args))[0][0].n;

// mine: 'assigned' 내 담당(나 또는 내 부서) · 'created' 내가 등록 / status: 상태 하나 · 'open'(처리 안 끝남) · 'done'(끝남)
// → { docs, total, counts(종류·상태별 전체), myOpen(처리 중인 내 담당 — 홈 · 봇),
//     mineCount(지금 고른 다른 조건 안에서 내 담당 수), openCount(지금 고른 다른 조건 안에서 처리 중 수) — 버튼 옆 숫자가 누르면 보이는 수와 같게 }
export async function listDocs(user, { dir, status, q, mine, org, statuses, from, to, offset = 0, limit = 50 } = {}) {
  const extra = { org, statuses, from, to }; // 머리줄 걸러내기 (상대 기관 · 상태 · 일자)
  const [where, args] = whereOf(user, { dir, status, q, mine, ...extra });
  const size = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const skip = Math.max(Number(offset) || 0, 0);
  // 목록과 세기는 서로 기대지 않아 한꺼번에 (목록을 먼저 받고 세기를 기다리던 한 단계를 줄임)
  const [[rows], total, mineCount, openCount, [counts], myOpen] = await Promise.all([
    pool.query(`${SELECT} WHERE ${where} ORDER BY d.doc_date DESC, d.id DESC LIMIT ? OFFSET ?`, [...args, size, skip]),
    countWhere([where, args]),
    countWhere(whereOf(user, { dir, status, q, mine: 'assigned', ...extra })),
    countWhere(whereOf(user, { dir, status: 'open', q, mine, ...extra })),
    pool.query('SELECT dir, status, COUNT(*) AS n FROM official_docs GROUP BY dir, status'),
    countWhere(whereOf(user, { status: 'open', mine: 'assigned' })),
  ]);
  const byDir = { in: {}, out: {} };
  for (const c of counts) byDir[c.dir][c.status] = c.n;
  return { docs: rows.map((d) => shape(user, d)), total, counts: byDir, myOpen, mineCount, openCount };
}

// 상대 기관 목록 (머리줄 걸러내기): 많이 주고받은 순 [{ org, n }], dir 을 주면 그 종류만
export async function listOrgs(_user, { dir } = {}) {
  const [rows] = await pool.query(
    `SELECT org, COUNT(*) AS n FROM official_docs ${dir === 'in' || dir === 'out' ? 'WHERE dir = ?' : ''} GROUP BY org ORDER BY n DESC, org LIMIT 200`,
    dir === 'in' || dir === 'out' ? [dir] : [],
  );
  return rows;
}

export async function getDoc(user, id) {
  const d = await rowOf(id);
  const [files] = await pool.query('SELECT file_id AS id FROM official_doc_files WHERE doc_id = ? ORDER BY sort_order, file_id', [id]);
  const [notes] = await pool.query(
    `SELECT n.id, n.kind, n.body, n.created_at AS createdAt, n.user_id AS userId, u.nickname FROM official_doc_notes n LEFT JOIN users u ON u.id = n.user_id
      WHERE n.doc_id = ? ORDER BY n.id LIMIT 300`,
    [id],
  );
  const [replies] = await pool.query(`${SELECT} WHERE d.reply_to = ? ORDER BY d.doc_date, d.id`, [id]);
  const original = d.replyTo ? await rowOf(d.replyTo).catch(() => null) : null;
  return {
    ...shape(
      user,
      d,
      files.map((f) => f.id),
    ),
    notes: notes.map((n) => ({ id: n.id, kind: n.kind, body: n.body, createdAt: n.createdAt, user: n.userId ? { id: n.userId, nickname: n.nickname } : null, canDelete: n.kind === 'comment' && (n.userId === user.id || isAdmin(user)) })),
    replies: replies.map((r) => shape(user, r)),
    original: original ? shape(user, original) : null,
  };
}

export async function dueList(user, from, to) {
  checkRange(from, to);
  const [rows] = await pool.query(
    `${SELECT} WHERE d.due_date BETWEEN ? AND ? AND d.status NOT IN ${CLOSED_SQL}
        AND (d.assignee_id = ? OR d.created_by = ? OR (d.assignee_id IS NULL AND d.department IS NOT NULL AND d.department = ?))
      ORDER BY d.due_date, d.id LIMIT 200`,
    [from, to, user.id, user.id, user.department ?? ''],
  );
  return rows.map((d) => shape(user, d));
}

// ── 쓰기 ──
export async function createDoc(user, dir, input) {
  if (user.role === 'bot') throw forbidden('봇은 공문을 등록할 수 없어요.');
  const v = await checkRefs(user, cleanDoc(input, dir));
  const year = Number(nowKst().date.slice(0, 4));
  let id = null;
  // 문서번호: 그해 그 종류의 다음 번호 (동시에 등록해 번호가 겹치면 다시)
  for (let tries = 0; tries < 3 && !id; tries += 1) {
    try {
      const [r] = await pool.query(
        `INSERT INTO official_docs (dir, year, seq, doc_no, title, org, org_ref, doc_date, body, status, department, assignee_id, due_date, reply_to, cc, signer, created_by)
         SELECT ?, ?, n, printf('%s-%d-%03d', ?, ?, n), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           FROM (SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM official_docs WHERE dir = ? AND year = ?)`,
        [dir, year, DIR_LABEL[dir], year, v.title, v.org, v.orgRef, v.docDate, v.body, FIRST_STATUS[dir], v.department, v.assigneeId, v.dueDate, v.replyTo, v.cc, v.signer, user.id, dir, year],
      );
      id = r.insertId;
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
    }
  }
  if (!id) throw Object.assign(new Error('문서번호를 정하지 못했어요. 다시 해 주세요.'), { status: 409 });
  try {
    await batch([...fileRows(id, v.fileIds), event(id, user, `${DIR_LABEL[dir]} 공문 등록${v.replyTo ? ' (회신)' : ''}`)]);
  } catch (err) {
    // 첨부를 못 붙였으면 (그사이 파일이 지워짐 등) 방금 만든 공문도 지움 → 첨부 없는 공문 · 번호만 늘어난 공문이 남지 않게
    await pool.query('DELETE FROM official_docs WHERE id = ?', [id]).catch(() => {});
    if (err.code === 'ER_NO_REFERENCED_ROW_2') throw badRequest('첨부한 파일 중에 그사이 지워진 파일이 있어요. 첨부를 다시 골라 주세요.');
    throw err;
  }
  if (v.replyTo) await pool.query(...event(v.replyTo, user, `회신 공문 작성 시작`));
  const d = await rowOf(id);
  changed();
  const who = (await audienceOf(d)).filter((x) => x !== user.id);
  if (who.length) toUsers(who, 'document:assigned', brief(d, user));
  return getDoc(user, id);
}

export async function updateDoc(user, id, input) {
  const before = await rowOf(id);
  if (!canEditOf(user, before)) throw forbidden('등록한 사람 · 담당자 · 담당 부서 · 관리자만 고칠 수 있어요.');
  if (before.dir === 'out' && before.status === '발송완료') throw badRequest('발송한 공문은 고칠 수 없어요. 고치려면 먼저 "발송 취소"를 해 주세요.');
  if (before.status === WITHDRAWN) throw badRequest('철회한 공문은 고칠 수 없어요. 고치려면 먼저 철회를 취소해 주세요.');
  const [kept] = await pool.query('SELECT file_id AS id FROM official_doc_files WHERE doc_id = ? ORDER BY sort_order, file_id', [id]);
  const v = await checkRefs(
    user,
    cleanDoc(input, before.dir),
    kept.map((k) => k.id),
  );
  if (v.replyTo === id) throw badRequest('자기 자신에게 회신할 수 없어요.');
  const notes = [];
  if (v.assigneeId !== before.assigneeId || v.department !== before.department) notes.push('담당 바뀜');
  if (v.dueDate !== before.dueDate) notes.push(v.dueDate ? `회신 기한 ${v.dueDate}` : '회신 기한 없앰');
  await batch([
    [
      `UPDATE official_docs SET title = ?, org = ?, org_ref = ?, doc_date = ?, body = ?, department = ?, assignee_id = ?, due_date = ?, reply_to = ?, cc = ?, signer = ?,
              due_reminded = CASE WHEN due_date IS ? THEN due_reminded ELSE NULL END, updated_at = datetime('now', '+9 hours') WHERE id = ?`,
      [v.title, v.org, v.orgRef, v.docDate, v.body, v.department, v.assigneeId, v.dueDate, v.replyTo, v.cc, v.signer, v.dueDate, id],
    ],
    ['DELETE FROM official_doc_files WHERE doc_id = ?', [id]],
    ...fileRows(id, v.fileIds),
    ...(notes.length ? [event(id, user, notes.join(' · '))] : [event(id, user, '내용 고침')]),
  ]);
  const after = await rowOf(id);
  changed();
  const beforeWho = await audienceOf(before);
  const who = (await audienceOf(after)).filter((x) => x !== user.id && !beforeWho.includes(x));
  if (who.length) toUsers(who, 'document:assigned', brief(after, user));
  return getDoc(user, id);
}

// ── 상태 바꾸기 (한 묶음, 읽은 그대로일 때만) ──
// 공문 자신: 모든 문장에 "이 공문이 읽은 상태 · updated_at 그대로" 조건 → 상태 UPDATE 는 맨 끝 (앞 문장들이 같은 값을 보고 판단)
// 원문(회신이 걸린 수신 공문): 기록 · UPDATE 모두 "원문도 읽은 상태 그대로"일 때만 (그사이 원문을 철회했으면 덮어쓰지 않음)
const SAME = 'EXISTS (SELECT 1 FROM official_docs WHERE id = ? AND status = ? AND updated_at = ?)';
const guardOf = (d) => [d.id, d.status, d.updatedAt];
const note = (docId, user, body, cond, condArgs) => [
  `INSERT INTO official_doc_notes (doc_id, user_id, kind, body) SELECT ?, ?, 'event', ? WHERE ${cond}`,
  [docId, user?.id ?? null, body, ...condArgs],
];
// 원문 상태도 바꿀 때: [기록, UPDATE] (원문이 from 상태일 때만)
function chainOriginal(d, user, from, to, body) {
  const cond = `EXISTS (SELECT 1 FROM official_docs WHERE id = ? AND status = ?) AND ${SAME}`; // 원문이 from 그대로 + 이 공문도 그대로
  const args = [d.replyTo, from, ...guardOf(d)];
  const extra = to === '처리완료' ? `done_at = datetime('now', '+9 hours')` : 'done_at = NULL';
  return [
    note(d.replyTo, user, body, cond, args),
    [`UPDATE official_docs SET status = ?, ${extra}, updated_at = datetime('now', '+9 hours') WHERE id = ? AND status = ? AND ${SAME}`, [to, d.replyTo, from, ...guardOf(d)]],
  ];
}
// 회신(발신)이 발송완료에서 벗어나면: 원문이 처리완료였고 발송한 다른 회신도 없으면 원문을 검토중으로
async function reopenOriginal(d, user, why) {
  if (!(d.dir === 'out' && d.status === '발송완료' && d.replyTo)) return [];
  const [[orig]] = await pool.query('SELECT status FROM official_docs WHERE id = ?', [d.replyTo]);
  const [[other]] = await pool.query(`SELECT COUNT(*) AS n FROM official_docs WHERE reply_to = ? AND id != ? AND status = '발송완료'`, [d.replyTo, d.id]);
  if (orig?.status !== '처리완료' || other.n) return [];
  return chainOriginal(d, user, '처리완료', '검토중', `회신 ${d.docNo} ${why} → 검토중`);
}
// 이 공문의 기록 + 원문 쪽 문장 + 상태 UPDATE(맨 끝)를 한 묶음으로 → 그사이 바뀌었으면 아무것도 안 바뀌고 409. 알림은 바꾼 사람 빼고 등록한 사람 · 담당에게
async function moveStatus(user, d, status, label, chained) {
  const res = await batch([
    note(d.id, user, label, SAME, guardOf(d)),
    ...chained,
    [
      `UPDATE official_docs SET status = ?,
              sent_at = CASE WHEN ? = '발송완료' THEN datetime('now', '+9 hours') WHEN ? = '철회' THEN sent_at WHEN dir = 'out' THEN NULL ELSE sent_at END,
              done_at = CASE WHEN ? = '처리완료' THEN datetime('now', '+9 hours') WHEN ? = '철회' THEN done_at WHEN dir = 'in' THEN NULL ELSE done_at END,
              updated_at = datetime('now', '+9 hours') WHERE id = ? AND status = ? AND updated_at = ?`,
      [status, status, status, status, status, ...guardOf(d)],
    ],
  ]);
  if (!res.at(-1)?.meta?.changes) throw Object.assign(new Error('그사이 공문이 바뀌었어요. 다시 불러와 주세요.'), { status: 409 });
  changed();
  const who = [...(await audienceOf(d)), d.createdById].filter((x) => x && x !== user.id);
  if (who.length) toUsers(who, 'document:status', brief(d, user, { status }));
  return getDoc(user, d.id);
}

export async function setStatus(user, id, rawStatus, rawReason = '') {
  const d = await rowOf(id);
  if (!canEditOf(user, d)) throw forbidden('등록한 사람 · 담당자 · 담당 부서 · 관리자만 상태를 바꿀 수 있어요.');
  const status = checkStatus(d.dir, rawStatus);
  const cancelSend = d.dir === 'out' && d.status === '발송완료';
  // 같은 상태: 사유를 들고 온 발송 취소면 그사이 누가 먼저 바꾼 것 → 사유가 조용히 버려지지 않게 409
  if (status === d.status) {
    if (String(rawReason ?? '').trim()) throw Object.assign(new Error('그사이 공문 상태가 바뀌었어요. 다시 불러와 주세요.'), { status: 409 });
    return getDoc(user, id);
  }
  const reason = cancelSend ? cleanReason(rawReason, '발송 취소') : '';
  const label = cancelSend ? `발송 취소 → ${status} · ${reason}` : d.status === WITHDRAWN ? `철회 취소 → ${status}` : `상태: ${d.status} → ${status}`;
  const chained = cancelSend ? await reopenOriginal(d, user, '발송 취소') : [];
  // 회신(발신)을 발송하면 원문(수신)은 처리완료 (원문을 철회했으면 그대로)
  if (status === '발송완료' && d.replyTo) {
    const [[orig]] = await pool.query('SELECT status FROM official_docs WHERE id = ?', [d.replyTo]);
    if (orig && orig.status !== '처리완료' && orig.status !== WITHDRAWN) chained.push(...chainOriginal(d, user, orig.status, '처리완료', `회신 ${d.docNo} 발송 → 처리완료`));
  }
  return moveStatus(user, d, status, label, chained);
}

// 철회: 수신은 어느 단계에서든 (보낸 곳이 철회를 알려 옴), 발신은 발송한 뒤에만 (보내기 전이면 고치거나 지우면 됨). 사유 필수
export async function withdrawDoc(user, id, rawReason) {
  const d = await rowOf(id);
  if (!canEditOf(user, d)) throw forbidden('등록한 사람 · 담당자 · 담당 부서 · 관리자만 철회할 수 있어요.');
  if (d.status === WITHDRAWN) throw badRequest('이미 철회한 공문이에요.');
  if (d.dir === 'out' && d.status !== '발송완료') throw badRequest('보내기 전 공문은 철회 대신 고치거나 지우면 돼요.');
  const reason = cleanReason(rawReason, '철회');
  return moveStatus(user, d, WITHDRAWN, `${d.dir === 'in' ? '보낸 곳 철회' : '철회'} · ${reason}`, await reopenOriginal(d, user, '철회'));
}

export async function deleteDoc(user, id) {
  const d = await rowOf(id);
  if (!canDeleteOf(user, d)) throw forbidden('등록한 사람과 관리자만 지울 수 있어요.');
  await pool.query('DELETE FROM official_docs WHERE id = ?', [id]);
  changed();
  return true;
}

export async function addNote(user, id, body) {
  if (user.role === 'bot') throw forbidden('봇은 의견을 쓸 수 없어요.');
  const d = await rowOf(id);
  const text = cleanNote(body);
  await pool.query('INSERT INTO official_doc_notes (doc_id, user_id, kind, body) VALUES (?, ?, ?, ?)', [id, user.id, 'comment', text]);
  changed();
  const who = [...(await audienceOf(d)), d.createdById].filter((x) => x && x !== user.id);
  if (who.length) toUsers(who, 'document:note', brief(d, user, { note: text.slice(0, 80) }));
  return getDoc(user, id);
}

export async function deleteNote(user, noteId) {
  const [[n]] = await pool.query('SELECT id, doc_id AS docId, user_id AS userId, kind FROM official_doc_notes WHERE id = ?', [noteId]);
  if (!n || n.kind !== 'comment') throw notFound('의견');
  if (n.userId !== user.id && !isAdmin(user)) throw forbidden('쓴 사람과 관리자만 지울 수 있어요.');
  await pool.query('DELETE FROM official_doc_notes WHERE id = ?', [noteId]);
  changed();
  return getDoc(user, n.docId);
}

// ── 예약 실행: 회신 기한 알림 (하루 전 · 당일, 하루 한 번, 근무 시간에) ──
// 근무 시간(09:00~18:00)에만 — 예약 실행 첫 회차(새벽 1시)에 아무도 없을 때 보내고 "오늘 보냄"으로 막히지 않게
// (예약 실행은 2시간마다라 한국 시간 9 · 11 · 13 · 15 · 17시에 돎 → 9시 회차에 보냄. 놓쳐도 홈 "지금 할 일"에는 늘 보임)
export async function remindDue() {
  const now = nowKst();
  if (now.time < '09:00' || now.time >= '18:00') return 0;
  const today = now.date;
  const [rows] = await pool.query(
    `${SELECT} WHERE d.dir = 'in' AND d.status IN ('접수', '검토중') AND d.due_date IN (?, ?) AND (d.due_reminded IS NULL OR d.due_reminded != ?)`,
    [today, addDays(today, 1), today],
  );
  for (const d of rows) {
    const who = [...(await audienceOf(d))];
    if (!who.length && d.createdById) who.push(d.createdById);
    toUsers(who, 'document:due', { id: d.id, docNo: d.docNo, title: d.title, org: d.org, dueDate: d.dueDate, dueIn: daysBetween(today, d.dueDate) });
  }
  if (rows.length) await queryIn('UPDATE official_docs SET due_reminded = ? WHERE id IN (?) RETURNING id', rows.map((d) => d.id), [today]);
  return rows.length;
}
