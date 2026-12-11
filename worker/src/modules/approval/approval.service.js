import { pool, batch, queryIn, NOW } from '../../lib/db.js';
import { isDate } from '../calendar/calendar.rules.js';
import { getIo } from '../../realtime/io.js';
import { createEvent } from '../calendar/calendar.service.js';
import { isAdmin, ADMIN_ROLES_SQL } from '../../lib/roles.js';

// 전자결재 (표: migrations/0007_approval.sql, 주소: approval.routes.js)
// 모든 함수는 "누가 하는지(me = 로그인한 사람)"를 받아 권한을 서버에서 확인한다.
//   보이는 사람: 기안자 + 결재선에 든 사람 (임시 · 회수 문서는 기안자만). 그 밖의 사람에게는 "없는 문서"
//   상태: 임시 → (상신) 진행 → 승인(최종 승인 | 전결) / 반려 / 회수 → (재상신) 진행 …
//   차례: approval_docs.current_step = 지금 결재할 approval_lines.step (1부터). 다 끝나면 결재선 수 + 1
// 두 사람이 동시에 눌러도 한 번만: 상태 바꾸기는 "아직 그 상태 · 그 차례일 때만" UPDATE 하고, 바뀐 줄이 없으면 409
//
// 화면에 주는 문서 모양 (화면 approval.js 의 시연 문서와 같은 이름)
// { id: 문서번호, form, title, drafter, drafterId, date, status, final, step, line: [기안자, 1차, 2차 …] (이름),
//   lineUsers: [{ id, name, dept, title }], skipped: [이름], values, roomId, history: [{ step, who, title, action, at, comment, signature?, rule? }],
//   can: { edit, submit, remove, withdraw, approve, delegate, reject } }

export const FORM_KEYS = ['vacation', 'attendance', 'purchase', 'equipment', 'expense', 'payment', 'quote', 'discount', 'partner', 'plan', 'policy', 'access'];
const MAX_LINE = 5;
const MAX_VALUES = 20000; // 입력값 JSON 글자 수
const MAX_SIGNATURE = 300000; // 서명 PNG data URL 글자 수 (투명 PNG 는 보통 수십 KB)
export const BOX_KEYS = ['todo', 'mine', 'draft', 'progress', 'done', 'rejected'];

const err = (status, message) => Object.assign(new Error(message), { status });
export const badRequest = (m) => err(400, m);
const notFound = () => err(404, '없는 결재 문서예요.');
const conflict = () => err(409, '그사이 문서 상태가 바뀌었어요. 다시 불러와 주세요.');
const forbidden = (m) => err(403, m);

const at = (s) => String(s ?? '').slice(0, 16); // 'YYYY-MM-DD HH:MM'
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isPos = (u) => (u?.position === '팀장' ? '팀장' : '사원'); // 비어 있으면 사원

// ── 읽기 ──

// 내가 볼 수 있는 문서 (? 두 개: 내 id, 내 id)
// 관리자는 임시 문서만 빼고 모든 문서 (멈춘 결재를 찾아 풀고, 강제 회수한 문서도 볼 수 있게) — ? 하나 더: 관리자면 1
const VISIBLE = `(d.drafter_id = ? OR (d.status NOT IN ('임시', '회수') AND EXISTS (SELECT 1 FROM approval_lines l WHERE l.doc_id = d.id AND l.user_id = ?)) OR (? = 1 AND d.status <> '임시'))`;
const visibleArgs = (me) => [me.id, me.id, isAdmin(me) ? 1 : 0];
// 지금 내 차례 (? 하나: 내 id)
const MY_TURN = `(d.status = '진행' AND EXISTS (SELECT 1 FROM approval_lines l WHERE l.doc_id = d.id AND l.step = d.current_step AND l.user_id = ?))`;
// 결재함 조건 → [where, args(me)]
const BOX_WHERE = {
  todo: [MY_TURN, (me) => [me.id]],
  mine: [`(d.drafter_id = ? AND d.status <> '임시')`, (me) => [me.id]],
  draft: [`(d.drafter_id = ? AND d.status IN ('임시', '회수'))`, (me) => [me.id]],
  progress: [`(d.status = '진행' AND ${VISIBLE})`, visibleArgs],
  done: [`(d.status = '승인' AND ${VISIBLE})`, visibleArgs],
  rejected: [`(d.status = '반려' AND ${VISIBLE})`, visibleArgs],
};

async function loadDocs(where, params, me, { withSignatures = false, limit = 200, offset = 0 } = {}) {
  const [docs] = await pool.query(`SELECT d.* FROM approval_docs d WHERE ${where} ORDER BY d.updated_at DESC, d.id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  if (docs.length === 0) return [];
  const ids = docs.map((d) => d.id);
  // D1 은 쿼리 하나에 값 100개까지 → queryIn 으로 나눠 묻기 (문서가 100개를 넘으면 500 나던 것)
  const lines = await queryIn('SELECT * FROM approval_lines WHERE doc_id IN (?) ORDER BY doc_id, step', ids);
  const hist = await queryIn(
    `SELECT id, doc_id, step, user_id, user_name, user_title, action, comment, rule_id, created_at, ${withSignatures ? 'signature' : '(signature IS NOT NULL) AS signature'}
     FROM approval_history WHERE doc_id IN (?) ORDER BY doc_id, id`,
    ids,
  );
  const [rules] = await pool.query('SELECT id, label FROM approval_rules');
  const ruleLabel = Object.fromEntries(rules.map((r) => [r.id, r.label]));
  const myRules = await rulesFor(me);
  return docs.map((d) => shape(d, lines.filter((l) => l.doc_id === d.id), hist.filter((h) => h.doc_id === d.id), me, ruleLabel, myRules));
}

function shape(d, lines, hist, me, ruleLabel, myRules) {
  let values = {};
  try {
    values = JSON.parse(d.form_values);
  } catch {
    values = {};
  }
  const n = lines.length;
  const drafter = { id: d.drafter_id, name: d.drafter_name, dept: d.drafter_dept, title: d.drafter_title };
  const lineUsers = [drafter, ...lines.map((l) => ({ id: l.user_id, name: l.user_name, dept: l.user_dept, title: l.user_title }))];
  // 전결이면 전결한 사람 다음 칸부터는 생략
  const lastDelegate = d.final === '전결' ? [...hist].reverse().find((h) => h.action === '전결') : null;
  const skipped = lastDelegate ? lines.filter((l) => l.step > lastDelegate.step).map((l) => l.user_name) : [];
  const mine = d.drafter_id === me.id;
  const turn = d.status === '진행' && lines.find((l) => l.step === d.current_step)?.user_id === me.id;
  const editable = mine && ['임시', '반려', '회수'].includes(d.status);
  const doc = {
    id: d.doc_no,
    form: d.form,
    title: d.title,
    drafter: d.drafter_name,
    drafterId: d.drafter_id,
    date: String(d.submitted_at ?? d.created_at).slice(0, 10),
    status: d.status,
    final: d.final ?? undefined,
    step: d.current_step,
    line: lineUsers.map((u) => u.name),
    lineUsers,
    skipped,
    values,
    roomId: d.room_id,
    updatedAt: d.updated_at,
    history: hist.map((h) => ({
      step: h.step,
      who: h.user_name,
      title: h.user_title ?? '',
      action: h.action,
      at: at(h.created_at),
      comment: h.comment,
      ...(h.signature ? { signature: h.signature === 1 ? true : h.signature } : {}),
      ...(h.rule_id ? { rule: ruleLabel[h.rule_id] ?? '전결 규칙' } : {}),
    })),
    can: {
      edit: editable,
      submit: editable && n > 0,
      remove: mine && d.status === '임시',
      withdraw: mine && d.status === '진행', // 1차 차례면 바로, 결재가 시작됐으면 사유를 적고
      forceWithdraw: !mine && isAdmin(me) && d.status === '진행', // 관리자 강제 회수 (멈춘 결재 풀기)
      approve: turn,
      reject: turn,
      delegate: turn && d.current_step < n && delegationRule(myRules, d.form, values) != null,
    },
  };
  return doc;
}

// 결재함 목록 + 걸러내기 · 페이지: { q(제목 · 기안자 · 문서번호), form(양식), from · to(상신 · 작성일), drafter, approver, statuses, offset, limit } → { docs, total }
const STATUS_ALL = ['임시', '진행', '승인', '반려', '회수'];
const idOf = (v) => (/^\d{1,9}$/.test(String(v ?? '')) ? Number(v) : null);
// 머리줄 걸러내기: drafter(기안자 id) · approver(결재선에 든 사람 id, 'turn' = 지금 내 차례) · statuses(상태 여러 개)
function filterWhere(box, me, { q, form, from, to, drafter, approver, statuses } = {}) {
  const key = BOX_KEYS.includes(box) ? box : 'todo';
  const [base, argsOf] = BOX_WHERE[key];
  const conds = [base];
  const args = [...argsOf(me)];
  const words = String(q ?? '').trim().slice(0, 50).split(/\s+/).filter(Boolean).slice(0, 5);
  for (const w of words) {
    const like = `%${w.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    conds.push(`(d.title LIKE ? ESCAPE '\\' OR d.drafter_name LIKE ? ESCAPE '\\' OR d.doc_no LIKE ? ESCAPE '\\')`);
    args.push(like, like, like);
  }
  if (form && FORM_KEYS.includes(form)) {
    conds.push('d.form = ?');
    args.push(form);
  }
  if (idOf(drafter)) {
    conds.push('d.drafter_id = ?');
    args.push(idOf(drafter));
  }
  if (approver === 'turn') {
    conds.push(MY_TURN);
    args.push(me.id);
  } else if (idOf(approver)) {
    conds.push('EXISTS (SELECT 1 FROM approval_lines l WHERE l.doc_id = d.id AND l.user_id = ?)');
    args.push(idOf(approver));
  }
  const pick = [...new Set((Array.isArray(statuses) ? statuses : []).filter((x) => STATUS_ALL.includes(x)))]; // 겹친 값은 하나로 (D1 값 100개 한도)
  if (pick.length) {
    conds.push(`d.status IN (${pick.map(() => '?').join(', ')})`);
    args.push(...pick);
  }
  const day = "substr(COALESCE(d.submitted_at, d.created_at), 1, 10)";
  if (isDate(from)) {
    conds.push(`${day} >= ?`);
    args.push(from);
  }
  if (isDate(to)) {
    conds.push(`${day} <= ?`);
    args.push(to);
  }
  return [conds.join(' AND '), args];
}

export async function listDocs(me, box, opts = {}) {
  const [where, args] = filterWhere(box, me, opts);
  const limit = Math.min(Math.max(Number(opts.limit) || 200, 1), 200);
  const offset = Math.max(Number(opts.offset) || 0, 0);
  const [docs, [[{ total }]]] = await Promise.all([loadDocs(where, args, me, { limit, offset }), pool.query(`SELECT COUNT(*) AS total FROM approval_docs d WHERE ${where}`, args)]);
  return { docs, total };
}

// 머리줄 걸러내기 고르는 목록 (그 결재함 안에서): 기안자 · 결재선 사람 · 상태별 수 (많은 순)
export async function facets(me, box) {
  const key = BOX_KEYS.includes(box) ? box : 'todo';
  const [where, argsOf] = BOX_WHERE[key];
  const args = argsOf(me);
  const [[drafters], [approvers], [statuses], [[turn]]] = await Promise.all([
    pool.query(`SELECT d.drafter_id AS id, MAX(d.drafter_name) AS name, COUNT(*) AS n FROM approval_docs d WHERE ${where} AND d.drafter_id IS NOT NULL GROUP BY d.drafter_id ORDER BY n DESC, name`, args),
    pool.query(
      `SELECT l.user_id AS id, MAX(l.user_name) AS name, COUNT(DISTINCT d.id) AS n FROM approval_docs d JOIN approval_lines l ON l.doc_id = d.id
        WHERE ${where} AND l.user_id IS NOT NULL GROUP BY l.user_id ORDER BY n DESC, name`,
      args,
    ),
    pool.query(`SELECT d.status, COUNT(*) AS n FROM approval_docs d WHERE ${where} GROUP BY d.status`, args),
    pool.query(`SELECT COUNT(*) AS n FROM approval_docs d WHERE ${where} AND ${MY_TURN}`, [...args, me.id]),
  ]);
  return { drafters, approvers, statuses: STATUS_ALL.map((st) => ({ status: st, n: statuses.find((x) => x.status === st)?.n ?? 0 })).filter((x) => x.n > 0), myTurn: turn.n };
}

export async function countDocs(me) {
  const out = {};
  await Promise.all(
    BOX_KEYS.map(async (key) => {
      const [where, argsOf] = BOX_WHERE[key];
      const [[{ n }]] = await pool.query(`SELECT COUNT(*) AS n FROM approval_docs d WHERE ${where}`, argsOf(me));
      out[key] = n;
    }),
  );
  return out;
}

// 문서 하나 (서명 이미지까지). 볼 수 없으면 404
export async function getDoc(me, docNo) {
  const [doc] = await loadDocs(`d.doc_no = ? AND ${VISIBLE}`, [docNo, ...visibleArgs(me)], me, { withSignatures: true });
  if (!doc) throw notFound();
  return doc;
}

async function rowOf(docNo) {
  const [[d]] = await pool.query('SELECT * FROM approval_docs WHERE doc_no = ?', [docNo]);
  if (!d) throw notFound();
  const [lines] = await pool.query('SELECT * FROM approval_lines WHERE doc_id = ? ORDER BY step', [d.id]);
  return { d, lines };
}

// ── 전결 규칙 ──
export async function listRules() {
  const [rows] = await pool.query('SELECT id, label, forms, max_amount AS maxAmount, department, position FROM approval_rules WHERE active = 1 ORDER BY id');
  return rows.map((r) => ({ ...r, forms: safeArray(r.forms) }));
}
const safeArray = (s) => {
  try {
    const a = JSON.parse(s);
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
};
// 이 사람에게 맞는 규칙들 (부서 · 직책)
async function rulesFor(me) {
  const rules = await listRules();
  return rules.filter((r) => r.position === isPos(me) && (r.department == null || r.department === me.department));
}
export const amountOf = (form, v) => (form === 'purchase' ? (Number(v.qty) || 0) * (Number(v.unitPrice) || 0) : Number(v.amount ?? v.cost ?? v.baseAmount ?? 0) || 0);
function delegationRule(myRules, form, values) {
  return myRules.find((r) => (r.forms.includes('*') || r.forms.includes(form)) && (r.maxAmount == null || amountOf(form, values) <= r.maxAmount)) ?? null;
}

// ── 쓰기 공통 ──

// 결재선 확인 → 사람 정보 (지정 당시 이름 · 부서 · 직책으로 저장)
async function checkLine(me, line) {
  if (!Array.isArray(line)) throw badRequest('결재자를 골라 주세요.');
  const ids = line.map(Number);
  if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) throw badRequest('결재자를 다시 골라 주세요.');
  if (new Set(ids).size !== ids.length) throw badRequest('같은 사람을 두 번 넣을 수 없어요.');
  if (ids.includes(me.id)) throw badRequest('나는 결재자로 넣을 수 없어요.');
  if (ids.length > MAX_LINE) throw badRequest(`결재자는 ${MAX_LINE}명까지예요.`);
  if (ids.length === 0) return [];
  const [rows] = await pool.query("SELECT id, nickname, department, position FROM users WHERE id IN (?) AND role <> 'bot'", [ids]);
  if (rows.length !== ids.length) throw badRequest('없는 사람이 결재선에 섞여 있어요. 다시 골라 주세요.');
  return ids.map((id) => rows.find((r) => r.id === id));
}

function checkContent(input) {
  const form = input.form;
  if (!FORM_KEYS.includes(form)) throw badRequest('없는 양식이에요.');
  const title = text(input.title, 100);
  if (!title) throw badRequest('제목을 적어 주세요.');
  const values = input.values && typeof input.values === 'object' && !Array.isArray(input.values) ? input.values : {};
  const json = JSON.stringify(values);
  if (json.length > MAX_VALUES) throw badRequest('입력 내용이 너무 길어요.');
  checkValues(form, values, input.submit === true || input.forSubmit === true);
  return { form, title, json };
}

// 양식 값 검사 (서버가 최종 확인 — 채팅 /휴가 처럼 화면 검사를 거치지 않는 길도 있어서)
//   금액 · 수량은 0 이상 숫자. 휴가는 상신할 때 날짜가 있어야 하고 끝 ≥ 시작, 반차는 하루, 1년까지
//   (휴가 날짜가 비거나 잘못되면 최종 승인 때 캘린더 등록이 조용히 실패하던 것)
const VACATION_TYPES = ['연차', '오전 반차', '오후 반차', '병가', '경조사', '공가', '대체휴가', '기타'];
function checkValues(form, v, submit) {
  for (const key of ['amount', 'cost', 'baseAmount', 'qty', 'unitPrice']) {
    if (v[key] === undefined || v[key] === '' || v[key] === null) continue;
    const n = Number(v[key]);
    if (!Number.isFinite(n) || n < 0) throw badRequest('금액 · 수량은 0 이상의 숫자로 적어 주세요.');
  }
  if (form !== 'vacation') return;
  if (v.type !== undefined && !VACATION_TYPES.includes(String(v.type))) throw badRequest('휴가 종류를 다시 골라 주세요.');
  const has = v.from || v.to;
  if (!submit && !has) return; // 임시 저장은 비어 있어도 됨
  if (!isDate(v.from)) throw badRequest('휴가 시작 날짜를 골라 주세요.');
  const to = v.to || v.from;
  if (!isDate(to)) throw badRequest('휴가 끝 날짜를 확인해 주세요.');
  if (to < v.from) throw badRequest('끝나는 날이 시작하는 날보다 앞이에요.');
  if (String(v.type ?? '').includes('반차') && to !== v.from) throw badRequest('반차는 하루만 고를 수 있어요.');
  if ((Date.parse(to) - Date.parse(v.from)) / 86_400_000 > 365) throw badRequest('휴가는 1년까지만 신청할 수 있어요.');
}

// 결재 카드를 보낸 방: 있는 방이고 내가 들어 있는 방만 (아니면 비움 — 없는 방 번호로 500 나던 것)
async function roomOf(v, me) {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  const [[ok]] = await pool.query('SELECT 1 AS ok FROM room_members WHERE room_id = ? AND user_id = ?', [n, me.id]);
  return ok ? n : null;
}

async function newDocNo() {
  const d = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10).replaceAll('-', '');
  // 그날 가장 큰 번호 + 1 (예전엔 COUNT+1 → 임시 문서를 지우면 이미 있는 번호가 다시 나와 그날 새 기안이 전부 500)
  const [[{ n }]] = await pool.query('SELECT COALESCE(MAX(CAST(substr(doc_no, 12) AS INTEGER)), 0) AS n FROM approval_docs WHERE doc_no LIKE ?', [`A-${d}-%`]);
  return `A-${d}-${String(n + 1).padStart(3, '0')}`;
}

// 문서 가리키기: { id } 이면 그 번호, { docNo } 이면 문서번호로 찾기 (만드는 batch 안에서는 아직 id 를 모름)
const docRef = (ref) => (ref.id != null ? ['?', [ref.id]] : ['(SELECT id FROM approval_docs WHERE doc_no = ?)', [ref.docNo]]);
const lineSteps = (ref, people) => {
  const [key, kp] = docRef(ref);
  return people.map((p, i) => [
    `INSERT INTO approval_lines (doc_id, step, user_id, user_name, user_dept, user_title) VALUES (${key}, ?, ?, ?, ?, ?)`,
    [...kp, i + 1, p.id, p.nickname, p.department, isPos(p)],
  ]);
};
const historyStep = (ref, me, step, action, comment = '', signature = null, ruleId = null) => {
  const [key, kp] = docRef(ref);
  return [
    `INSERT INTO approval_history (doc_id, step, user_id, user_name, user_title, action, comment, signature, rule_id) VALUES (${key}, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [...kp, step, me.id, me.nickname, isPos(me), action, comment, signature, ruleId],
  ];
};

// 문서와 관련된 사람들에게 "다시 불러와" + 다음 차례 · 기안자에게 알릴 거리
async function announce(docNo, action, me) {
  const { d, lines } = await rowOf(docNo);
  // 관리자는 진행 중 · 완료 · 반려 문서를 모두 보므로 함께 (임시는 기안자만)
  const [admins] = d.status === '임시' ? [[]] : await pool.query(`SELECT id FROM users WHERE role IN ${ADMIN_ROLES_SQL}`);
  const ids = new Set([d.drafter_id, ...lines.map((l) => l.user_id), ...admins.map((a) => a.id)].filter(Boolean));
  const next = d.status === '진행' ? (lines.find((l) => l.step === d.current_step)?.user_id ?? null) : null;
  getIo()
    .to([...ids].map((id) => `user:${id}`))
    .emit('approval:changed', { docNo, title: d.title, action, by: { id: me.id, name: me.nickname }, status: d.status, next, drafterId: d.drafter_id });
}

// ── 작성 · 상신 (기안자) ──

export async function createDoc(me, input) {
  const { form, title, json } = checkContent(input ?? {});
  const people = await checkLine(me, input.line ?? []);
  const submit = input.submit === true;
  if (submit && people.length === 0) throw badRequest('결재자를 한 명 이상 골라 주세요.');
  for (let tries = 0; ; tries++) {
    const docNo = await newDocNo();
    try {
      await batch([
        [
          `INSERT INTO approval_docs (doc_no, form, title, drafter_id, drafter_name, drafter_dept, drafter_title, form_values, status, current_step, room_id, submitted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${submit ? NOW : 'NULL'})`,
          [docNo, form, title, me.id, me.nickname, me.department, isPos(me), json, submit ? '진행' : '임시', submit ? 1 : 0, await roomOf(input.roomId, me)],
        ],
        ...lineSteps({ docNo }, people),
        ...(submit ? [historyStep({ docNo }, me, 0, '상신')] : []),
      ]);
      if (submit) await announce(docNo, '상신', me);
      return getDoc(me, docNo);
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY' && tries < 3) continue; // 같은 순간 번호가 겹치면 다음 번호로
      throw e;
    }
  }
}

// 임시 · 반려 · 회수 문서 고치기 (결재선을 바꾸면 통째로 다시)
export async function updateDoc(me, docNo, input) {
  const { d } = await rowOf(docNo);
  if (d.drafter_id !== me.id) throw notFound();
  if (!['임시', '반려', '회수'].includes(d.status)) throw badRequest('진행 중이거나 끝난 문서는 고칠 수 없어요.');
  const { title, json } = checkContent({ ...input, form: d.form });
  const people = await checkLine(me, input.line ?? []);
  // 결재선 지우기 · 다시 넣기 · 제목과 값 바꾸기를 한 묶음으로, 모두 "읽은 그대로일 때만" (상태 + updated_at)
  //   그사이 다른 탭에서 상신하거나 고쳤으면 아무것도 바뀌지 않고 409 (예전엔 제목 · 값만 바뀌고 결재선은 조용히 빠지던 것)
  //   바꾸기(UPDATE)를 맨 끝에 둬야 앞 문장들이 같은 updated_at 을 보고 판단함
  const same = `EXISTS (SELECT 1 FROM approval_docs WHERE id = ? AND status = ? AND updated_at = ?)`;
  const guard = [d.id, d.status, d.updated_at];
  const res = await batch([
    [`DELETE FROM approval_lines WHERE doc_id = ? AND ${same}`, [d.id, ...guard]],
    ...people.map((p, i) => [
      `INSERT INTO approval_lines (doc_id, step, user_id, user_name, user_dept, user_title) SELECT ?, ?, ?, ?, ?, ? WHERE ${same}`,
      [d.id, i + 1, p.id, p.nickname, p.department, isPos(p), ...guard],
    ]),
    [`UPDATE approval_docs SET title = ?, form_values = ?, room_id = COALESCE(?, room_id), updated_at = ${NOW} WHERE id = ? AND status = ? AND updated_at = ?`, [title, json, await roomOf(input.roomId, me), ...guard]],
  ]);
  if (!res.at(-1)?.meta?.changes) throw conflict();
  return getDoc(me, docNo);
}

export async function removeDoc(me, docNo) {
  const { d } = await rowOf(docNo);
  if (d.drafter_id !== me.id) throw notFound();
  const [r] = await pool.query("DELETE FROM approval_docs WHERE id = ? AND status = '임시'", [d.id]);
  if (!r.affectedRows) throw badRequest('임시 문서만 지울 수 있어요.');
  return true;
}

// 상신 (임시 → 진행) / 재상신 (반려 · 회수 → 진행, 1차부터 다시)
export async function submitDoc(me, docNo, input = {}) {
  const { d, lines } = await rowOf(docNo);
  if (d.drafter_id !== me.id) throw notFound();
  if (!['임시', '반려', '회수'].includes(d.status)) throw badRequest('이미 상신한 문서예요.');
  if (lines.length === 0) throw badRequest('결재자를 한 명 이상 골라 주세요.');
  checkContent({ form: d.form, title: d.title, values: JSON.parse(d.form_values || '{}'), forSubmit: true }); // 임시 저장 때 비워 둔 값 (휴가 날짜 등)
  const action = d.status === '임시' ? '상신' : '재상신';
  // 상태 바꾸기가 된 쪽만 이력을 남김 (두 탭에서 동시에 상신하면 '상신'이 두 줄 남던 것)
  const [r] = await pool.query(
    `UPDATE approval_docs SET status = '진행', final = NULL, current_step = 1, room_id = COALESCE(?, room_id), submitted_at = ${NOW}, completed_at = NULL, updated_at = ${NOW}
     WHERE id = ? AND status = ? AND updated_at = ?`,
    [await roomOf(input.roomId, me), d.id, d.status, d.updated_at],
  ); // updated_at: 확인한 값 그대로일 때만 (확인과 상신 사이에 다른 탭이 값을 고쳤으면 409)
  if (!r.affectedRows) throw conflict();
  await pool.query(...historyStep(d, me, 0, action));
  await announce(docNo, action, me);
  return getDoc(me, docNo);
}

// 회수: 기안자는 진행 중이면 언제든 (결재가 시작됐으면 사유를 적어야), 관리자는 남의 문서도 강제 회수 (사유 필수)
//   결재자가 휴가 등으로 자리를 비워 2차 이후에서 멈춘 문서를 풀려고. 회수하면 다시 고쳐서 1차부터 재상신
export async function withdrawDoc(me, docNo, input = {}) {
  const { d } = await rowOf(docNo);
  const mine = d.drafter_id === me.id;
  const admin = isAdmin(me);
  if (!mine && !(admin && d.status === '진행')) throw notFound();
  if (d.status !== '진행') throw badRequest('진행 중인 문서만 회수할 수 있어요.');
  const reason = text(input.comment, 300);
  if (!mine && !reason) throw badRequest('강제 회수 사유를 적어 주세요.');
  if (mine && d.current_step > 1 && !reason) throw badRequest('결재가 이미 시작돼서 회수 사유를 적어 주세요.');
  const [r] = await pool.query(`UPDATE approval_docs SET status = '회수', updated_at = ${NOW} WHERE id = ? AND status = '진행' AND current_step = ?`, [d.id, d.current_step]);
  if (!r.affectedRows) throw conflict();
  await pool.query(...historyStep(d, me, mine ? 0 : d.current_step, '회수', mine ? reason : `[관리자 강제 회수] ${reason}`));
  await announce(docNo, '회수', me);
  return getDoc(me, docNo);
}

// ── 결재 (결재자) ──

async function signatureOf(me, use) {
  if (!use) return null;
  const [[s]] = await pool.query('SELECT image FROM user_signatures WHERE user_id = ?', [me.id]);
  if (!s) throw badRequest('저장한 서명이 없어요. 먼저 서명을 만들어 주세요.');
  return s.image;
}

async function myTurn(me, docNo) {
  const { d, lines } = await rowOf(docNo);
  const visible = d.drafter_id === me.id || lines.some((l) => l.user_id === me.id);
  if (!visible || d.status === '임시') throw notFound();
  if (d.status !== '진행' || lines.find((l) => l.step === d.current_step)?.user_id !== me.id) throw forbidden('지금 결재할 차례가 아니에요.');
  return { d, lines };
}

// 문서가 끝났을 때: 휴가는 기안자 캘린더에 종일 일정 (내 팀 공개)
async function onComplete(d) {
  if (d.form !== 'vacation' || !d.drafter_id) return;
  let v = {};
  try {
    v = JSON.parse(d.form_values);
  } catch {
    return;
  }
  const half = String(v.type ?? '').includes('반차');
  const endDate = half || !v.to || v.to < v.from ? v.from : v.to;
  const [[u]] = await pool.query('SELECT department FROM users WHERE id = ?', [d.drafter_id]);
  try {
    await createEvent(d.drafter_id, {
      title: `${d.drafter_name} ${v.type ?? '휴가'}`.slice(0, 100),
      date: v.from,
      endDate,
      allDay: true,
      color: 'green',
      memo: `전자결재 ${d.doc_no} 최종 승인`,
      visibility: u?.department ? 'teams' : 'private',
      ...(u?.department ? { shareTeams: [u.department] } : {}),
    });
  } catch (e) {
    console.warn('[approval] 휴가 일정 넣기 실패', d.doc_no, e.message); // 결재는 끝난 것으로 둔다
  }
}

async function finish(me, d, step, action, comment, signature, ruleId, sql, params) {
  const [r] = await pool.query(sql, params);
  if (!r.affectedRows) throw conflict();
  await pool.query(...historyStep(d, me, step, action, comment, signature, ruleId));
  const { d: after } = await rowOf(d.doc_no);
  if (after.status === '승인') await onComplete(after);
  await announce(d.doc_no, action, me);
  return getDoc(me, d.doc_no);
}

export async function approveDoc(me, docNo, input = {}) {
  const { d, lines } = await myTurn(me, docNo);
  const comment = text(input.comment, 300);
  const signature = await signatureOf(me, input.useSignature === true);
  const last = d.current_step >= lines.length;
  return finish(
    me, d, d.current_step, last ? '최종 승인' : '승인', comment, signature, null,
    last
      ? `UPDATE approval_docs SET status = '승인', final = '최종 승인', current_step = current_step + 1, completed_at = ${NOW}, updated_at = ${NOW} WHERE id = ? AND status = '진행' AND current_step = ?`
      : `UPDATE approval_docs SET current_step = current_step + 1, updated_at = ${NOW} WHERE id = ? AND status = '진행' AND current_step = ?`,
    [d.id, d.current_step],
  );
}

export async function delegateDoc(me, docNo, input = {}) {
  const { d, lines } = await myTurn(me, docNo);
  if (d.current_step >= lines.length) throw badRequest('마지막 결재자는 전결 대신 최종 승인하면 돼요.');
  let values = {};
  try {
    values = JSON.parse(d.form_values);
  } catch {
    values = {};
  }
  const rule = delegationRule(await rulesFor(me), d.form, values);
  if (!rule) throw forbidden('전결할 수 있는 직책이 아니에요 (팀장만 가능).');
  const comment = text(input.comment, 300);
  if (!comment) throw badRequest('전결 사유를 적어 주세요.');
  const signature = await signatureOf(me, input.useSignature === true);
  return finish(
    me, d, d.current_step, '전결', comment, signature, rule.id,
    `UPDATE approval_docs SET status = '승인', final = '전결', current_step = ?, completed_at = ${NOW}, updated_at = ${NOW} WHERE id = ? AND status = '진행' AND current_step = ?`,
    [lines.length + 1, d.id, d.current_step],
  );
}

export async function rejectDoc(me, docNo, input = {}) {
  const { d } = await myTurn(me, docNo);
  const comment = text(input.comment, 300);
  if (!comment) throw badRequest('반려 의견을 적어 주세요.');
  return finish(
    me, d, d.current_step, '반려', comment, null, null,
    `UPDATE approval_docs SET status = '반려', completed_at = ${NOW}, updated_at = ${NOW} WHERE id = ? AND status = '진행' AND current_step = ?`,
    [d.id, d.current_step],
  );
}

// ── 서명 (본인 것만) ──
export async function getSignature(me) {
  const [[s]] = await pool.query('SELECT image FROM user_signatures WHERE user_id = ?', [me.id]);
  return s?.image ?? null;
}
export async function setSignature(me, image) {
  if (image == null) {
    await pool.query('DELETE FROM user_signatures WHERE user_id = ?', [me.id]);
    return null;
  }
  if (typeof image !== 'string' || !image.startsWith('data:image/png;base64,')) throw badRequest('서명은 PNG 이미지만 저장할 수 있어요.');
  if (image.length > MAX_SIGNATURE) throw badRequest('서명 이미지가 너무 커요.');
  await pool.query(
    `INSERT INTO user_signatures (user_id, image) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET image = excluded.image, updated_at = ${NOW}`,
    [me.id, image],
  );
  return image;
}
