import { useEffect, useState } from 'react';
import { useAuth } from '../auth/useAuth.js';
import { api } from '../lib/api.js';
import { socket } from '../lib/socket.js';
import { useDepartments } from '../lib/useDepartments.js';
import Avatar from '../components/users/Avatar.jsx';
import { Glyph } from '../components/drive/DriveIcon.jsx';
import { useProfileCard } from '../components/users/useProfileCard.js';
import { isAdmin, roleLabel } from '../lib/roles.js';
import { isLead, titleOf } from '../lib/positions.js';

// 조직도 (/w/org): 왼쪽 부서 목록(인원 수) + 오른쪽 고른 부서의 사람 표 (이름 · 직책 · 내선 · 회사 메일) — 2026-12-11 포너 (사내 주소록처럼)
//   실제 가입한 사람(/api/users) · 실제 부서(/api/departments, 사람이 없는 부서도 보임)로 그린다
//   사람을 누르면 (나 포함) 채팅방과 같은 프로필 카드 — 대화는 카드의 "1:1 대화" 버튼으로 (잘못 눌러 방이 생기지 않게, 2026-12-08)
//   검색: 이름 · 부서 · 직책 · 내선 · 메일. 글자를 넣으면 '전체'에서 찾음
//   보기 전용 (모두가 보는 주소록). 부서 · 직책 · 권한 바꾸기는 관리자 페이지 '조직' 탭 한 곳에서 (2026-12-11 — 12/09 엔 여기 ⋯ 에 있었음)
const ALL = '__all';
const NONE = '__none'; // 부서 없음
// 팀장급 먼저 → 이름 순
const byPerson = (a, b) => Number(isLead(b)) - Number(isLead(a)) || a.nickname.localeCompare(b.nickname);

export default function OrgPage() {
  const { user, token } = useAuth();
  const openProfile = useProfileCard(); // 프로필 카드 열기 (PersonRow·MessageItem 과 같은 함수)
  const departments = useDepartments();
  const [people, setPeople] = useState(null);
  const [keyword, setKeyword] = useState('');
  const [sel, setSel] = useState(user.department ?? ALL); // 처음엔 내 부서
  const [error, setError] = useState('');

  // 누가 이름·사진·부서를 바꾸면 (관리자가 부서를 바꾼 것 포함) 목록에도 바로 반영 → 다른 부서로 옮겨짐
  useEffect(() => {
    const onUpdated = (changed) => setPeople((prev) => prev?.map((p) => (p.id === changed.id ? { ...p, ...changed } : p)) ?? prev);
    socket.on('user:updated', onUpdated);
    return () => socket.off('user:updated', onUpdated);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api('/users', { token })
      .then((d) => !cancelled && setPeople(d.users))
      .catch((e) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [token]);

  const word = keyword.trim().toLowerCase();
  const all = people ?? [];
  const found = word ? all.filter((p) => [p.nickname, p.department, titleOf(p), p.officePhone, p.workEmail].filter(Boolean).join(' ').toLowerCase().includes(word)) : all;
  const deptOf = (p) => p.department ?? NONE;
  const countOf = (key) => (key === ALL ? found.length : found.filter((p) => deptOf(p) === key).length);
  // 왼쪽 목록: 전체 → 내 부서 → 나머지 부서(정해진 순서) → 부서 없음(있을 때만)
  const deptKeys = departments.map((d) => d.name);
  for (const p of all) if (p.department && !deptKeys.includes(p.department)) deptKeys.push(p.department); // 목록에 아직 없는 새 부서
  const navKeys = [ALL, ...deptKeys.filter((k) => k === user.department), ...deptKeys.filter((k) => k !== user.department), ...(all.some((p) => !p.department) ? [NONE] : [])];
  const current = navKeys.includes(sel) ? sel : ALL;
  const label = (key) => (key === ALL ? '전체' : key === NONE ? '부서 없음' : key);
  const rows = (current === ALL ? found : found.filter((p) => deptOf(p) === current)).sort((a, b) => (current === ALL ? (a.department ?? '￿').localeCompare(b.department ?? '￿') : 0) || byPerson(a, b));

  return (
    <div className="tt-page og-page">
      <header className="og-head">
        <h1>조직도</h1>
        {people && <span className="og-count">{deptKeys.length}개 부서 · {all.length}명</span>}
        <label className="og-search">
          <Glyph name="search" size={18} />
          <input
            value={keyword}
            onChange={(e) => {
              setKeyword(e.target.value);
              if (e.target.value.trim()) setSel(ALL); // 찾을 때는 모든 부서에서
            }}
            placeholder="이름 · 부서 · 직책 · 내선"
            aria-label="조직도에서 찾기 (이름 · 부서 · 직책 · 내선 · 메일)"
          />
        </label>
      </header>
      {error && <p className="form-error">{error}</p>}

      <div className="og-board">
        <nav className="og-depts" aria-label="부서">
          {navKeys.map((k) => (
            <button key={k} type="button" className={`og-dept ${current === k ? 'on' : ''} ${k === ALL ? 'all' : ''}`} aria-current={current === k ? 'true' : undefined} onClick={() => setSel(k)}>
              <span className="og-dept-name">
                {label(k)}
                {k === user.department && <span className="og-mine">내 부서</span>}
              </span>
              <span className="og-dept-count">{people ? countOf(k) : ''}</span>
            </button>
          ))}
        </nav>

        <section className="og-people" aria-label={`${label(current)} 사람`}>
          <div className="og-people-head">
            <strong>{label(current)}</strong>
            <span className="muted">{people ? `${rows.length}명` : ''}</span>
            {word && <span className="og-searching">‘{keyword.trim()}’ 검색 결과</span>}
          </div>
          {!people && !error && <p className="muted og-note">불러오는 중…</p>}
          {people && rows.length === 0 && (
            <div className="og-empty">
              <span className="og-empty-icon" aria-hidden="true">
                <Glyph name="groups" size={24} />
              </span>
              <strong>{word ? '찾는 사람이 없어요' : '아직 이 부서에 사람이 없어요'}</strong>
            </div>
          )}
          {rows.length > 0 && (
            <div className={`og-table ${current === ALL ? 'with-dept' : ''}`} role="table" aria-label={`${label(current)} 사람 목록`}>
              <div className="og-tr og-th" role="row">
                <span role="columnheader">이름</span>
                <span role="columnheader">직책</span>
                {current === ALL && <span role="columnheader" className="og-c-dept">부서</span>}
                <span role="columnheader" className="og-c-phone">내선</span>
                <span role="columnheader" className="og-c-mail">회사 메일</span>
              </div>
              {rows.map((p) => (
                <div key={p.id} className="og-tr" role="row">
                  <button type="button" className="og-person" role="cell" onClick={(e) => openProfile?.(p, e.currentTarget)} title={`${p.nickname} 프로필 보기`} aria-haspopup="dialog">
                    <Avatar user={p} size={32} />
                    <span className="og-name">{p.nickname}</span>
                    {p.id === user.id && <small className="og-tag me">나</small>}
                    {isAdmin(p) && <small className="og-tag">{roleLabel(p.role)}</small>}
                  </button>
                  <span role="cell">{titleOf(p) ? <span className={`og-pos ${isLead(p) ? 'lead' : ''}`}>{titleOf(p)}</span> : <span className="muted">-</span>}</span>
                  {current === ALL && (
                    <span role="cell" className="og-c-dept">
                      {p.department ?? <span className="muted">부서 없음</span>}
                    </span>
                  )}
                  <span role="cell" className="og-c-phone">{p.officePhone || <span className="muted">-</span>}</span>
                  <span role="cell" className="og-c-mail">
                    {p.workEmail ? (
                      <a href={`mailto:${p.workEmail}`} title={`${p.workEmail} 로 메일 쓰기`}>
                        {p.workEmail}
                      </a>
                    ) : (
                      <span className="muted">-</span>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

    </div>
  );
}
