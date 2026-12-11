import { pool } from '../../lib/db.js';
import { getIo } from '../../realtime/io.js';
import { addDays, nowKst } from '../meetings/meetings.rules.js';
import { listMine as listMyMeetings } from '../meetings/meetings.service.js';
import { isAdmin, ADMIN_ROLES_SQL } from '../../lib/roles.js';
import {
  weekOf,
  mondayOf,
  thisWeek,
  deadlineOf,
  isLate,
  isPosthoc,
  MISSED_WEEKS,
  deadlinePassed,
  checkWritableWeek,
  cleanReport,
  cleanFeedback,
  REMIND_GAP_MIN,
  badRequest,
  forbidden,
  notFound,
} from './reports.rules.js';

// 주간보고. 화면(REST, reports.routes.js)과 봇 도구(bot/tools/reports.js)가 같은 함수를 쓴다. 모두 "누가 하는지(user)"를 받는다
//   overview(user, { week })              → 그 주 내 보고 + 모든 부서 제출 현황 (순위)
//   getReport(user, id)                    → report (내 것, 또는 같은 부서·관리자가 볼 수 있는 제출된 보고)
//   history(user, userId)                  → 그 사람의 최근 보고 12개 (볼 수 있는 것만)
//   saveMine(user, week, input, { submit }) → report   임시 저장 / 제출 (제출한 보고를 고치면 제출 그대로, 확인은 풀림)
//   unsubmit(user, id)                     → report   제출 취소 (아직 확인 안 됐을 때)
//   check(user, id, { feedback })          → report   팀장(같은 부서)·관리자가 확인 + 한 줄 의견 → 쓴 사람에게 알림
//   remind(user, { week, department })     → { sent } 팀장·관리자가 안 낸 사람에게 다시 알리기 (10분에 한 번)
//   activity(user, week)                   → 그 주 (지금까지) 내 회의·일정·결재·공지 + 지난주 "다음 주 할 일" (쓰기 도우미)
// report = { id, week, department, done, next, issue, status, submittedAt, late, author: { id, nickname, department, position },
//            checked: { by, at } | null, feedback, mine, canEdit, canCheck, updatedAt }
//
// 보이는 범위: 임시 저장은 나만. 제출한 보고 내용은 같은 부서(보고를 쓸 때의 부서) 사람과 관리자. 누가 냈는지(현황)는 모두
// 실시간: 바뀌면 그 부서 사람 + 관리자에게 report:changed (화면이 다시 받음), 확인 → report:checked, 다시 알리기 → report:remind

const isLead = (u) => u.position === '팀장';

const SELECT = `SELECT r.id, r.user_id AS userId, r.week, r.department, r.done, r.next, r.issue, r.status, r.submitted_at AS submittedAt,
  r.checked_by AS checkedBy, r.checked_at AS checkedAt, r.feedback, r.auto_submitted AS auto, r.updated_at AS updatedAt,
  u.nickname, u.department AS userDept, u.position, u.title, c.nickname AS checkerName
  FROM weekly_reports r JOIN users u ON u.id = r.user_id LEFT JOIN users c ON c.id = r.checked_by`;

const canSee = (user, r) => r.userId === user.id || (r.status === 'submitted' && (isAdmin(user) || (Boolean(user.department) && user.department === r.department)));
const canCheckOf = (user, r) => r.status === 'submitted' && r.userId !== user.id && (isAdmin(user) || (isLead(user) && Boolean(user.department) && user.department === r.department));
const canManage = (user, department) => isAdmin(user) || (isLead(user) && Boolean(department) && user.department === department);

function shape(user, r) {
  return {
    id: r.id,
    week: r.week,
    department: r.department,
    done: r.done,
    next: r.next,
    issue: r.issue,
    status: r.status,
    submittedAt: r.submittedAt,
    late: r.status === 'submitted' && isLate(r.week, r.submittedAt),
    posthoc: r.status === 'submitted' && isPosthoc(r.week, r.submittedAt),
    auto: r.status === 'submitted' && Boolean(r.auto),
    author: { id: r.userId, nickname: r.nickname, department: r.userDept, position: r.position ?? null, title: r.title ?? r.position ?? null },
    checked: r.checkedAt ? { by: r.checkerName ?? '(알 수 없음)', at: r.checkedAt } : null,
    feedback: r.feedback,
    mine: r.userId === user.id,
    canEdit: r.userId === user.id,
    canCheck: canCheckOf(user, r),
    updatedAt: r.updatedAt,
  };
}

async function rowOf(id) {
  const [[row]] = await pool.query(`${SELECT} WHERE r.id = ?`, [id]);
  return row ?? null;
}
async function visibleRow(user, id) {
  const row = await rowOf(id);
  if (!row || !canSee(user, row)) throw notFound();
  return row;
}

// ── 실시간 ──
async function announce(department, extraIds = []) {
  const [rows] = await pool.query(`SELECT id FROM users WHERE role != 'bot' AND (role IN ${ADMIN_ROLES_SQL} OR (department IS NOT NULL AND department = ?))`, [department ?? '']);
  const rooms = [...new Set([...rows.map((r) => r.id), ...extraIds])].map((id) => `user:${id}`);
  if (rooms.length) getIo().to(rooms).emit('report:changed', {});
}

// ── 읽기 ──
export async function overview(user, { week: rawWeek } = {}) {
  await autoSubmitDueThrottled(); // 마감이 지난 임시 저장은 먼저 자동 제출 (예약 실행이 돌기 전에 열어도 맞게, 10분에 한 번)
  const week = weekOf(rawWeek);
  const current = thisWeek();
  const recent = Array.from({ length: MISSED_WEEKS }, (_, i) => addDays(current, -7 * (i + 1)));
  // 아래 질의는 서로 기다릴 필요가 없어 한꺼번에 (예전엔 8번을 차례로 기다려서 배포 환경에서 질의마다 약 0.05초씩 쌓였다)
  // 모든 부서의 제출 현황 (누가 냈는지는 모두 봄 — 내용은 같은 부서 · 관리자만)
  // 한 부서 = 지금 그 부서 사람 + 그 주에 그 부서로 보고를 쓴 사람 (그 뒤 부서를 옮겼어도 그 주는 그 부서)
  const [[[mineRow]], [[lastRow]], [depts], [people], [reports], [reminders], [[joined]], [sent]] = await Promise.all([
    pool.query(`${SELECT} WHERE r.user_id = ? AND r.week = ?`, [user.id, week]),
    pool.query('SELECT next FROM weekly_reports WHERE user_id = ? AND week = ?', [user.id, addDays(week, -7)]),
    pool.query('SELECT name FROM departments ORDER BY sort_order, name'),
    pool.query(`SELECT id, nickname, position, title, department FROM users WHERE role != 'bot' ORDER BY position = '팀장' DESC, nickname`),
    pool.query(`${SELECT} WHERE r.week = ?`, [week]),
    pool.query('SELECT department, reminded_at AS at FROM report_reminders WHERE week = ?', [week]),
    // 빠진 보고 (사후 작성 바로가기)용: 들어온 날 · 지난 4주 중 낸 주
    pool.query('SELECT created_at AS at FROM users WHERE id = ?', [user.id]),
    pool.query(`SELECT week FROM weekly_reports WHERE user_id = ? AND status = 'submitted' AND week IN (?)`, [user.id, recent]),
  ]);
  const byUser = new Map(reports.map((r) => [r.userId, r]));
  const deptOf = (p) => byUser.get(p.id)?.department ?? p.department;

  const teams = depts
    .map(({ name }) => {
      const members = people
        .filter((p) => deptOf(p) === name)
        .map((p) => {
          const r = byUser.get(p.id);
          const me = p.id === user.id;
          const status = !r || (r.status === 'draft' && !me) ? 'none' : r.status; // 남의 임시 저장은 "아직"
          return {
            id: p.id,
            nickname: p.nickname,
            position: p.position ?? null,
            title: p.title ?? p.position ?? null,
            me,
            status,
            reportId: r && canSee(user, r) ? r.id : null,
            submittedAt: status === 'submitted' ? r.submittedAt : null,
            late: status === 'submitted' && isLate(week, r.submittedAt),
            posthoc: status === 'submitted' && isPosthoc(week, r.submittedAt),
            auto: status === 'submitted' && Boolean(r.auto),
            checked: status === 'submitted' && Boolean(r.checkedAt),
          };
        });
      if (!members.length) return null;
      const done = members.filter((m) => m.status === 'submitted');
      const manage = canManage(user, name);
      return {
        department: name,
        mine: user.department === name,
        members,
        submitted: done.length,
        total: members.length,
        rate: done.length / members.length,
        // 모두 냈으면 마지막 사람이 낸 시각 (순위: 제출률 → 먼저 다 낸 팀)
        completedAt: done.length === members.length ? done.map((m) => m.submittedAt).sort().at(-1) : null,
        canCheck: manage,
        canRemind: manage && week <= thisWeek() && members.some((m) => m.status !== 'submitted' && !m.me), // 나 말고 안 낸 사람이 있을 때
        remindedAt: reminders.find((x) => x.department === name)?.at ?? null,
        toCheck: manage ? done.filter((m) => !m.checked && !m.me).length : 0,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.rate - a.rate || (a.completedAt ?? '~').localeCompare(b.completedAt ?? '~') || b.submitted - a.submitted || a.department.localeCompare(b.department));
  teams.forEach((t, i) => {
    t.rank = i > 0 && teams[i - 1].rate === t.rate && teams[i - 1].completedAt === t.completedAt ? teams[i - 1].rank : i + 1;
  });

  // 빠진 보고 (사후 작성 바로가기): 지난 4주 중 내가 아직 안 낸 주 (들어오기 전 주는 빼고)
  const since = joined?.at ? mondayOf(joined.at.slice(0, 10)) : current;
  const missed = user.role === 'bot' ? [] : recent.filter((w) => w >= since && !sent.some((x) => x.week === w));

  return {
    week,
    thisWeek: current,
    missed,
    deadline: deadlineOf(week),
    closed: deadlinePassed(week),
    mine: mineRow ? shape(user, mineRow) : null,
    lastNext: lastRow?.next ?? '',
    teams,
    team: teams.find((t) => t.mine) ?? null, // 내 부서 (홈 · 봇이 씀)
    totals: { submitted: teams.reduce((n, t) => n + t.submitted, 0), total: teams.reduce((n, t) => n + t.total, 0) },
  };
}

export async function getReport(user, id) {
  return shape(user, await visibleRow(user, id));
}

export async function history(user, userId) {
  const [rows] = await pool.query(`${SELECT} WHERE r.user_id = ? ORDER BY r.week DESC LIMIT 30`, [userId]);
  return rows
    .filter((r) => canSee(user, r))
    .slice(0, 12)
    .map((r) => shape(user, r));
}

// ── 마감 자동 제출 ──
// 마감(금 18:00)이 지났는데 아직 임시 저장인 보고 → 제출 (제출 시각 = 마감 시각이라 "늦게 냄" 아님, "자동 제출" 표시)
// 마감 전에 저장한 것만: 마감 뒤에 쓰기 시작한 임시 저장(사후 작성 중)은 그대로 둠.
// 직접 제출과 같은 규칙: 한 일 · 다음 주 할 일이 둘 다 있어야 (하나라도 비었으면 임시 저장 그대로)
// 예약 실행(index.js scheduled, 2시간마다)과 주간보고 화면을 열 때 부름 — 여러 번 불러도 한 번만 바뀜
// 화면에서 부를 때는 이 Worker 에서 10분에 한 번만 (주간보고 · 홈을 열 때마다 쓰기 쿼리가 돌지 않게). 예약 실행은 늘
let lastAuto = 0;
export async function autoSubmitDueThrottled() {
  if (Date.now() - lastAuto < 10 * 60_000) return 0;
  lastAuto = Date.now();
  return autoSubmitDue();
}

export async function autoSubmitDue() {
  const deadline = "date(week, '+4 days') || ' 18:00:00'";
  const [rows] = await pool.query(
    `UPDATE weekly_reports SET status = 'submitted', submitted_at = ${deadline}, auto_submitted = 1
      WHERE status = 'draft' AND done != '' AND next != ''
        AND datetime('now', '+9 hours') > ${deadline} AND updated_at <= ${deadline}
      RETURNING id, user_id AS userId, week, department`,
  );
  if (!rows.length) return 0;
  for (const dept of new Set(rows.map((r) => r.department))) await announce(dept, rows.filter((r) => r.department === dept).map((r) => r.userId));
  for (const r of rows) getIo().to(`user:${r.userId}`).emit('report:auto', { id: r.id, week: r.week });
  return rows.length;
}

// ── 쓰기 ──
export async function saveMine(user, rawWeek, input, { submit = false } = {}) {
  if (user.role === 'bot') throw forbidden('봇은 주간보고를 쓸 수 없어요.');
  const week = weekOf(rawWeek);
  checkWritableWeek(week);
  const [[before]] = await pool.query(`${SELECT} WHERE r.user_id = ? AND r.week = ?`, [user.id, week]);
  const toSubmit = submit || before?.status === 'submitted'; // 제출한 보고를 고치면 제출 그대로
  const v = cleanReport(input, { submit: toSubmit });
  if (!before) {
    await pool.query(
      `INSERT INTO weekly_reports (user_id, week, department, done, next, issue, status, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ${toSubmit ? "datetime('now', '+9 hours')" : 'NULL'})`,
      [user.id, week, user.department ?? null, v.done, v.next, v.issue, toSubmit ? 'submitted' : 'draft'],
    );
  } else {
    const changed = v.done !== before.done || v.next !== before.next || v.issue !== before.issue;
    const firstSubmit = toSubmit && before.status !== 'submitted';
    await pool.query(
      `UPDATE weekly_reports SET done = ?, next = ?, issue = ?, status = ?,
              department = CASE WHEN status = 'draft' THEN ? ELSE department END,
              submitted_at = ${firstSubmit ? "datetime('now', '+9 hours')" : 'submitted_at'}, auto_submitted = ${firstSubmit ? 0 : 'auto_submitted'},
              checked_by = ${changed ? 'NULL' : 'checked_by'}, checked_at = ${changed ? 'NULL' : 'checked_at'},
              updated_at = datetime('now', '+9 hours')
        WHERE id = ?`,
      [v.done, v.next, v.issue, toSubmit ? 'submitted' : 'draft', user.department ?? null, before.id],
    );
  }
  const [[after]] = await pool.query(`${SELECT} WHERE r.user_id = ? AND r.week = ?`, [user.id, week]);
  await announce(after.department, [user.id]);
  if (before && before.department !== after.department) await announce(before.department);
  return shape(user, after);
}

export async function unsubmit(user, id) {
  const row = await visibleRow(user, id);
  if (row.userId !== user.id) throw forbidden('내 보고만 제출을 취소할 수 있어요.');
  if (row.status !== 'submitted') throw badRequest('아직 제출하지 않은 보고예요.');
  if (row.checkedAt) throw badRequest('팀장이 이미 확인한 보고는 제출을 취소할 수 없어요. 내용을 고치면 다시 확인받아요.');
  await pool.query(`UPDATE weekly_reports SET status = 'draft', submitted_at = NULL, auto_submitted = 0, updated_at = datetime('now', '+9 hours') WHERE id = ?`, [id]);
  await announce(row.department, [user.id]);
  return shape(user, await rowOf(id));
}

export async function check(user, id, input = {}) {
  const row = await visibleRow(user, id);
  if (!canCheckOf(user, row)) throw forbidden('같은 부서 팀장과 관리자만 확인할 수 있어요.');
  const feedback = cleanFeedback(input.feedback);
  await pool.query(`UPDATE weekly_reports SET checked_by = ?, checked_at = datetime('now', '+9 hours'), feedback = ? WHERE id = ?`, [user.id, feedback, id]);
  await announce(row.department, [row.userId]);
  getIo().to(`user:${row.userId}`).emit('report:checked', { id, week: row.week, feedback, by: { id: user.id, nickname: user.nickname } });
  return shape(user, await rowOf(id));
}

export async function remind(user, { week: rawWeek, department: rawDept } = {}) {
  const week = weekOf(rawWeek);
  if (week > thisWeek()) throw badRequest('다음 주 보고는 아직 알릴 수 없어요.');
  const department = rawDept || user.department;
  if (!department) throw badRequest('부서를 골라 주세요.');
  if (!canManage(user, department)) throw forbidden('그 부서 팀장과 관리자만 다시 알릴 수 있어요.');
  const [[rem]] = await pool.query(`SELECT (julianday(datetime('now', '+9 hours')) - julianday(reminded_at)) * 1440 AS minutes FROM report_reminders WHERE department = ? AND week = ?`, [department, week]);
  if (rem && rem.minutes < REMIND_GAP_MIN) {
    throw Object.assign(new Error(`다시 알리기는 ${REMIND_GAP_MIN}분에 한 번이에요. ${Math.ceil(REMIND_GAP_MIN - rem.minutes)}분 뒤에 다시 해 주세요.`), { status: 429 });
  }
  const [targets] = await pool.query(
    `SELECT id FROM users u WHERE role != 'bot' AND department = ? AND id != ?
        AND NOT EXISTS (SELECT 1 FROM weekly_reports r WHERE r.user_id = u.id AND r.week = ? AND r.status = 'submitted')`,
    [department, user.id, week],
  );
  if (!targets.length) return { sent: 0 };
  await pool.query(
    `INSERT INTO report_reminders (department, week, reminded_at) VALUES (?, ?, datetime('now', '+9 hours'))
       ON CONFLICT (department, week) DO UPDATE SET reminded_at = excluded.reminded_at`,
    [department, week],
  );
  getIo()
    .to(targets.map((t) => `user:${t.id}`))
    .emit('report:remind', { week, deadline: deadlineOf(week), by: { id: user.id, nickname: user.nickname } });
  await announce(department);
  return { sent: targets.length };
}

// ── 쓰기 도우미: 그 주(월~일) 내 활동 ──
// → { week, meetings: [{ date, start, end, title, room, role }], events: [{ date, title, time }], approvals: [{ date, title, action }],
//     notices: [{ date, title }], lastNext }
export async function activity(user, rawWeek) {
  const week = weekOf(rawWeek);
  const end = addDays(week, 6);
  const today = nowKst().date;
  // 이미 끝난 회의 · 오늘까지 시작한 일정만 ("한 일"이니까)
  const meetings = (await listMyMeetings(user, week, end))
    .filter((b) => b.past)
    .map((b) => ({ date: b.date, start: b.start, end: b.end, title: b.title, room: b.room.name, role: b.mine ? '예약' : '참석' }));
  const [events] = await pool.query(
    `SELECT start_date AS date, title, all_day AS allDay, start_time AS start FROM calendar_events
      WHERE user_id = ? AND start_date <= ? AND end_date >= ? ORDER BY start_date, start_time LIMIT 40`,
    [user.id, end < today ? end : today, week],
  );
  const [approvals] = await pool.query(
    `SELECT substr(h.created_at, 1, 10) AS date, d.title, h.action FROM approval_history h JOIN approval_docs d ON d.id = h.doc_id
      WHERE h.user_id = ? AND h.created_at >= ? AND h.created_at < ? ORDER BY h.created_at LIMIT 40`,
    [user.id, week, addDays(end, 1)],
  );
  const [notices] = await pool.query(
    'SELECT substr(created_at, 1, 10) AS date, title FROM notices WHERE author_id = ? AND created_at >= ? AND created_at < ? ORDER BY created_at LIMIT 20',
    [user.id, week, addDays(end, 1)],
  );
  const [[last]] = await pool.query('SELECT next FROM weekly_reports WHERE user_id = ? AND week = ?', [user.id, addDays(week, -7)]);
  return {
    week,
    meetings,
    events: events.map((e) => ({ date: e.date < week ? week : e.date, title: e.title, time: e.allDay ? '종일' : e.start })),
    approvals,
    notices,
    lastNext: last?.next ?? '',
  };
}
