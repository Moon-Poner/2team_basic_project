import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../auth/useAuth.js';
import { api } from '../../lib/api.js';

// 관리자 페이지 '로그' 탭 (/admin/logs, 관리자 이상, 2026-12-11)
//   관리자 작업(권한 · 부서 · 직책 · 임시 비밀번호 · 부서 관리 · 데이터 정리) · 드라이브 활동 · 업무 처리(결재 · 공문) · 로그인(준비 중)
//   서버 GET /api/admin/logs/:kind?offset&limit&q → { logs: [{ id, at, who, action, target, detail }], more }
const KINDS = [
  { key: 'admin', label: '관리자 작업' },
  { key: 'drive', label: '드라이브' },
  { key: 'work', label: '업무 처리' },
  { key: 'login', label: '로그인' },
];
const ACTIONS = {
  // 관리자 작업
  role: ['권한 변경', 'warn'],
  position: ['직책 변경'],
  department: ['부서 변경'],
  temp_password: ['임시 비밀번호', 'warn'],
  dept_create: ['부서 추가'],
  dept_rename: ['부서 이름 변경'],
  dept_order: ['부서 순서'],
  dept_delete: ['부서 삭제', 'bad'],
  pos_create: ['직책 추가'],
  pos_rename: ['직책 이름 변경'],
  pos_level: ['직책 구분 변경', 'warn'],
  pos_order: ['직책 순서'],
  pos_delete: ['직책 삭제', 'bad'],
  cleanup: ['데이터 정리', 'bad'],
  // 드라이브
  upload: ['올리기'],
  create_folder: ['폴더 만들기'],
  rename: ['이름 바꾸기'],
  move: ['옮기기'],
  edit: ['편집 저장'],
  download: ['내려받기'],
  permission: ['권한 변경', 'warn'],
  delete: ['휴지통으로', 'bad'],
  restore: ['되살리기'],
  purge: ['완전 삭제', 'bad'],
  google_trash: ['구글 문서 휴지통', 'bad'],
  google_restore: ['구글 문서 되살리기'],
  google_delete: ['구글 문서 삭제', 'bad'],
  // 업무
  'document:event': ['공문'],
};
const actionOf = (a) => {
  if (a?.startsWith('approval:')) {
    const what = a.slice(9);
    return [`결재 ${what}`, what === '반려' || what === '회수' ? 'bad' : what.includes('승인') || what === '전결' ? 'ok' : ''];
  }
  return ACTIONS[a] ?? [a, ''];
};
const when = (at) => (at ? `${at.slice(5, 7)}/${at.slice(8, 10)} ${at.slice(11, 16)}` : '');
const PAGE = 50;

export default function LogsPanel() {
  const { token } = useAuth();
  const [kind, setKind] = useState('admin');
  const [keyword, setKeyword] = useState('');
  const [q, setQ] = useState(''); // 잠시 멈춘 뒤 찾기
  const [result, setResult] = useState(null); // { key, logs, more, soon } 또는 { key, error }
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');

  useEffect(() => {
    const id = setTimeout(() => setQ(keyword.trim()), 300);
    return () => clearTimeout(id);
  }, [keyword]);

  const fetchPage = useCallback((offset) => api(`/admin/logs/${kind}?offset=${offset}&limit=${PAGE}${q ? `&q=${encodeURIComponent(q)}` : ''}`, { token }), [kind, q, token]);
  // 종류 · 검색어가 바뀌면 그 결과가 올 때까지 '불러오는 중' (이전 결과는 key 가 달라 안 보임)
  const key = `${kind}|${q}`;
  useEffect(() => {
    let alive = true;
    fetchPage(0)
      .then((d) => alive && setResult({ key, ...d }))
      .catch((e) => alive && setResult({ key, error: e.message }));
    return () => {
      alive = false;
    };
  }, [fetchPage, key]);
  const current = result?.key === key ? result : null;
  const data = current && !current.error ? current : null;
  const error = current?.error ?? '';

  // 더 보기: 보낸 때의 종류 · 검색어(key)가 그대로일 때만 붙임 (그사이 탭을 바꿨으면 버림). 실패해도 불러온 줄은 그대로
  const more = () => {
    const forKey = key;
    setLoadingMore(true);
    setMoreError('');
    fetchPage(data.logs.length)
      .then((d) => setResult((prev) => (prev?.key === forKey && !prev.error ? { ...prev, more: d.more, logs: [...prev.logs, ...d.logs] } : prev)))
      .catch((e) => setMoreError(e.message))
      .finally(() => setLoadingMore(false));
  };

  return (
    <section className="adm-card" aria-label="로그">
      <header className="adm-card-head">
        <div className="adm-seg" role="tablist" aria-label="기록 종류">
          {KINDS.map((k) => (
            <button key={k.key} type="button" role="tab" aria-selected={kind === k.key} className={kind === k.key ? 'on' : ''} onClick={() => setKind(k.key)}>
              {k.label}
            </button>
          ))}
        </div>
        {kind !== 'login' && <input className="adm-search" value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="사람 · 대상 · 내용으로 찾기" aria-label="기록 찾기" />}
      </header>
      {error && <p className="form-error adm-pad">{error}</p>}
      {!data && !error && <p className="muted adm-pad">불러오는 중…</p>}
      {data?.soon && (
        <div className="adm-soon">
          <strong>로그인 기록은 준비 중이에요</strong>
          <p className="muted">로그인 관리(세션)가 들어오면 언제 · 어디서(IP) · 어떤 브라우저로 로그인했는지 여기에 보여요.</p>
        </div>
      )}
      {data && !data.soon && data.logs.length === 0 && <p className="muted adm-pad">{q ? '찾는 기록이 없어요.' : '아직 기록이 없어요.'}</p>}
      {data?.logs.length > 0 && (
        <div className="adm-logs" role="table" aria-label="기록">
          <div className="adm-log adm-th" role="row">
            <span role="columnheader">시각</span>
            <span role="columnheader">사람</span>
            <span role="columnheader">작업</span>
            <span role="columnheader">대상</span>
            <span role="columnheader">내용</span>
          </div>
          {data.logs.map((l) => {
            const [label, tone] = actionOf(l.action);
            return (
              <div key={l.id} className="adm-log" role="row">
                <span role="cell" className="adm-log-at" title={l.at}>
                  {when(l.at)}
                </span>
                <span role="cell" className="adm-log-who">
                  {l.who}
                </span>
                <span role="cell">
                  <span className={`adm-badge ${tone ?? ''}`}>{label}</span>
                </span>
                <span role="cell" className="adm-log-target" title={l.target}>
                  {l.target}
                </span>
                <span role="cell" className="adm-log-detail muted" title={l.detail}>
                  {l.detail}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {moreError && <p className="form-error adm-pad">{moreError}</p>}
      {data?.more && (
        <div className="adm-more">
          <button type="button" className="adm-btn" onClick={more} disabled={loadingMore}>
            {loadingMore ? '불러오는 중…' : '더 보기'}
          </button>
        </div>
      )}
    </section>
  );
}
