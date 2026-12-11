import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from '../lib/api.js';
import { load, peek } from '../lib/fetchCache.js';
import { useAuth } from '../auth/useAuth.js';
import { socket } from '../lib/socket.js';

// 전자결재 서버 연결 (/api/approvals, 서버: worker/src/modules/approval)
//   useApprovalList(box, { q, form, from, to, offset, limit }) → { docs, total, error, loading, loaded }   결재함 (box: todo · mine · draft · progress · done · rejected)
//   useApprovalCounts()   → { todo, mine, … }          결재함별 개수 (사이드바 · 홈 숫자)
//   useApprovalDoc(docNo) → { doc, error, loading }    문서 하나 (서명 이미지까지)
//   useMySignature()      → 저장한 서명 data URL | null
//   usePeople()           → 결재선에 넣을 수 있는 사람 [{ id, nickname, department, position }]
//   createDoc · updateDoc · removeDoc · submitDoc · withdrawDoc · approveDoc · delegateDoc · rejectDoc · saveSignature
// 누가 문서를 바꾸면 서버가 관련된 사람에게 approval:changed → 목록 · 개수와 그 문서만 다시 받는다

// 목록 · 개수는 무엇이 바뀌든 다시 받고, 문서 하나는 "그 문서"가 바뀔 때만 다시 받음
// (예전엔 채팅방의 결재 카드 30개가 다른 문서 하나만 바뀌어도 30번 다시 요청하던 것)
let version = 0;
const docVersions = new Map(); // 문서번호 → 몇 번째 바뀜
const listeners = new Set();
const notify = () => listeners.forEach((fn) => fn());
const bump = (docNo) => {
  version += 1;
  if (docNo) docVersions.set(docNo, (docVersions.get(docNo) ?? 0) + 1);
  notify();
};
const bumpAll = () => {
  version += 1;
  for (const k of docVersions.keys()) docVersions.set(k, docVersions.get(k) + 1);
  docVersions.set('*', (docVersions.get('*') ?? 0) + 1); // 다시 연결: 모든 문서도
  notify();
};
socket.on('approval:changed', (e) => bump(e?.docNo));
socket.io.on('reconnect', bumpAll);
const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const useVersion = () => useSyncExternalStore(subscribe, () => version);
const useDocVersion = (docNo) => useSyncExternalStore(subscribe, () => `${docVersions.get(docNo) ?? 0}.${docVersions.get('*') ?? 0}`);

// keep: 주소가 바뀌어도(페이지 · 걸러내기) 새 결과가 올 때까지 이전 결과를 보여 줌 (목록이 비었다 채워지며 깜빡이지 않게)
function useLoad(path, pick, verOverride, keep = false) {
  const { token } = useAuth();
  const listVer = useVersion();
  const ver = verOverride ?? listVer;
  const [result, setResult] = useState({ key: '', data: null, error: null });
  const key = `${path}#${ver}`;
  const first = useRef(true); // 처음 받을 때만 미리 받는 중인 요청을 같이 씀 (fetchCache.load 설명)
  useEffect(() => {
    if (!token || !path) return undefined;
    let alive = true;
    const share = first.current;
    first.current = false;
    load(token, path, { share })
      .then((d) => alive && setResult({ key, path, data: pick(d), error: null }))
      .catch((err) => alive && setResult({ key, path, data: null, error: err }));
    return () => {
      alive = false;
    };
  }, [path, key, pick, token]);
  // 다시 받는 동안에는 같은 주소의 이전 결과를 그대로 보여 준다 (깜빡이지 않게)
  // 다른 주소면: 전에 받아 둔 것(다시 열기 · 미리 받기)을 먼저, 없으면 keep 일 때 앞의 결과
  if (result.path !== path) {
    const hit = peek(token, path);
    return { data: hit ? pick(hit) : keep ? result.data : null, error: null, loading: Boolean(path) };
  }
  return { data: result.data, error: result.error, loading: result.key !== key };
}

const pickCounts = (d) => d.counts;
const pickDoc = (d) => d.doc;
const pickImage = (d) => d.image;
const pickUsers = (d) => d.users;

const pickList = (d) => d;
// 결재함 + 걸러내기 · 페이지: opts = { q, form, from, to, offset, limit } → { docs, total, error, loading }
// 목록 주소 (화면과 미리 받기가 같은 주소를 쓰게)
export const approvalListPath = (box, opts = {}) =>
  `/approvals?${new URLSearchParams(Object.entries({ box, ...opts }).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString()}`;
// 머리줄 걸러내기 목록 (그 결재함 안에서): { drafters: [{ id, name, n }], approvers: [{ id, name, n }], statuses: [{ status, n }], myTurn }
const NO_FACETS = { drafters: [], approvers: [], statuses: [], myTurn: 0 };
export function useApprovalFacets(box) {
  return useLoad(`/approvals/facets?box=${box}`, pickList).data ?? NO_FACETS; // 함을 바꾸면 새 목록이 올 때까지 비움 (앞 함의 사람을 고르지 않게)
}
export function useApprovalList(box, opts = {}) {
  const r = useLoad(approvalListPath(box, opts), pickList, undefined, true);
  // loaded: 보여 줄 목록이 있음 (받아 온 것이든 기억한 것이든). 비어 있어도 true → 화면은 회색 자리 대신 '문서가 없어요'
  return { docs: r.data?.docs ?? [], total: r.data?.total ?? 0, error: r.error?.message ?? null, loading: r.loading, loaded: r.data != null };
}
const NO_COUNTS = { todo: 0, mine: 0, draft: 0, progress: 0, done: 0, rejected: 0 };
export function useApprovalCounts() {
  return useLoad('/approvals/counts', pickCounts).data ?? NO_COUNTS;
}
export function useApprovalDoc(docNo) {
  const docVer = useDocVersion(docNo ?? '');
  const r = useLoad(docNo ? `/approvals/${encodeURIComponent(docNo)}` : '', pickDoc, docVer);
  return { doc: r.data, error: r.error, loading: r.loading };
}
export function useMySignature() {
  return useLoad('/approvals/me/signature', pickImage).data ?? null;
}
export function usePeople() {
  return useLoad('/users', pickUsers).data ?? [];
}

// 내 팀장 (결재선 자동 채움). 내가 팀장이거나 팀에 팀장이 없으면 null
export function myLeader(people, me) {
  if (!me?.department || me.position === '팀장') return null;
  return people.find((p) => p.id !== me.id && p.department === me.department && p.position === '팀장') ?? null;
}
export const personText = (p) => (p ? `${p.nickname} · ${p.department ?? '부서 없음'} ${p.title ?? p.position ?? '사원'}` : '');

// 바꾸기: 끝나면 목록을 다시 받는다 (실패해도)
const change = async (fn, docNo) => {
  try {
    return await fn();
  } finally {
    bump(docNo);
  }
};
const docPath = (docNo, tail = '') => `/approvals/${encodeURIComponent(docNo)}${tail}`;
export const createDoc = (token, body) => change(() => api('/approvals', { method: 'POST', token, body }).then((d) => d.doc));
export const updateDoc = (token, docNo, body) => change(() => api(docPath(docNo), { method: 'PATCH', token, body }).then((d) => d.doc), docNo);
export const removeDoc = (token, docNo) => change(() => api(docPath(docNo), { method: 'DELETE', token }), docNo);
export const submitDoc = (token, docNo, body = {}) => change(() => api(docPath(docNo, '/submit'), { method: 'POST', token, body }).then((d) => d.doc), docNo);
// comment: 결재가 시작된 뒤 회수 · 관리자 강제 회수는 사유 필수
export const withdrawDoc = (token, docNo, comment = '') => change(() => api(docPath(docNo, '/withdraw'), { method: 'POST', token, body: { comment } }).then((d) => d.doc), docNo);
export const approveDoc = (token, docNo, body) => change(() => api(docPath(docNo, '/approve'), { method: 'POST', token, body }).then((d) => d.doc), docNo);
export const delegateDoc = (token, docNo, body) => change(() => api(docPath(docNo, '/delegate'), { method: 'POST', token, body }).then((d) => d.doc), docNo);
export const rejectDoc = (token, docNo, body) => change(() => api(docPath(docNo, '/reject'), { method: 'POST', token, body }).then((d) => d.doc), docNo);
export const saveSignature = (token, image) =>
  change(() => (image ? api('/approvals/me/signature', { method: 'PUT', token, body: { image } }) : api('/approvals/me/signature', { method: 'DELETE', token })));

// 채팅 "/휴가" → 휴가신청서를 내 팀장에게 바로 상신 → 카드에 넣을 문서번호 · 결재선
export async function submitVacation(token, me, v) {
  const { users } = await api('/users', { token });
  const leader = myLeader(users, me);
  if (!leader) return { ok: false, message: '결재선을 자동으로 정할 수 없어요 (내 팀장이 없거나 내가 팀장). 결재 화면에서 결재자를 골라 기안해 주세요.' };
  const md = (k) => `${Number(k.slice(5, 7))}/${Number(k.slice(8, 10))}`;
  const title = `${v.type} 신청 (${md(v.from)}${v.from === v.to ? '' : ` ~ ${md(v.to)}`})`;
  try {
    const doc = await createDoc(token, { form: 'vacation', title, values: { type: v.type, from: v.from, to: v.to, reason: v.reason, proxy: v.proxy }, line: [leader.id], submit: true });
    return { ok: true, docNo: doc.id, line: doc.line.slice(1) };
  } catch (err) {
    return { ok: false, message: err.message };
  }
}

// 업무 카드를 보내기 전에: 휴가면 먼저 상신하고 카드 값에 문서번호 · 결재선을 붙인다 (그 밖의 카드는 그대로)
export async function prepareCard(token, me, kind, v) {
  if (kind !== 'vacation') return { ok: true, values: v };
  const r = await submitVacation(token, me, v);
  return r.ok ? { ok: true, values: { ...v, docId: r.docNo, line: r.line } } : r;
}

// 결재 알림: 내 차례가 왔을 때 · 내 기안이 끝났을 때 오른쪽 아래 안내
export function useApprovalAlerts(toast) {
  const { user } = useAuth();
  const myId = user?.id;
  useEffect(() => {
    if (!myId) return undefined;
    const on = (e) => {
      if (e.by?.id === myId) return;
      if (e.next === myId) toast(`결재 차례예요 — ${e.title} (${e.by?.name} ${e.action})`);
      else if (e.drafterId === myId && ['최종 승인', '전결', '반려', '승인'].includes(e.action)) toast(`내 기안 ${e.action === '승인' ? '중간 승인' : e.action} — ${e.title} (${e.by?.name})`);
      else if (e.action === '회수' && e.by?.id !== e.drafterId) toast(`${e.drafterId === myId ? '내 기안' : '결재 문서'}을(를) 관리자가 회수했어요 — ${e.title}`);
    };
    socket.on('approval:changed', on);
    return () => socket.off('approval:changed', on);
  }, [myId, toast]);
}
