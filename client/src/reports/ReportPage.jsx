import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/useAuth.js';
import Icon from '../calendar/Icon.jsx';
import { useReportOverview, reportApi, weekTitle, deadlineText, addDays, mondayOf, stamp, todayStr } from './reportStore.js';
import ReportEditor from './ReportEditor.jsx';
import ReportView from './ReportView.jsx';
import ReportGuide from './ReportGuide.jsx';
import WeekPicker from './WeekPicker.jsx';
import './reports.css';
import Skeleton from '../components/common/Skeleton.jsx';

// 주간보고 (실제 저장, /api/reports)
// - 위: 주 넘기기 (‹ 12월 2주차 ›, 가운데를 누르면 달력에서 주 고르기, 주소 ?week=) + 사용법
// - 내 보고 카드: 누르면 그 자리에서 아래로 펼쳐지며 쓰기 (화면 폭을 다 써서 "한 일 | 다음 주 할 일" 나란히)
// - 팀별 현황: 모든 부서의 제출률을 순위로 (내 팀 강조). 카드를 누르면 펼쳐져 팀원 목록
//   같은 부서 · 관리자는 이름을 눌러 보고 내용 (팀장·관리자는 확인 + 의견), 다른 팀은 누가 냈는지만
// ?id=보고번호 (채팅 카드) → 그 보고, ?write=1 (홈 "주간보고 쓰기") → 내 보고 펼치기
const STATUS = { none: '아직', draft: '임시 저장', submitted: '제출', late: '늦게 냄', posthoc: '사후 작성', auto: '자동 제출', checked: '확인 ✓' };
// 제출한 보고의 표시: 팀장 확인 > 사후 작성 > 늦게 냄 > 자동 제출 > 제출
const submittedState = (r) => (r.checked ? 'checked' : r.posthoc ? 'posthoc' : r.late ? 'late' : r.auto ? 'auto' : 'submitted');
const memberState = (m) => (m.status === 'submitted' ? submittedState(m) : m.status);

export default function ReportPage({ rooms: chatRooms, toast }) {
  const { token } = useAuth();
  const [params, setParams] = useSearchParams();
  const weekParam = params.get('week');
  const week = weekParam && /^\d{4}-\d{2}-\d{2}$/.test(weekParam) ? mondayOf(weekParam) : '';
  const { data, error } = useReportOverview(week);
  const [writing, setWriting] = useState(params.get('write') === '1');
  const [openTeams, setOpenTeams] = useState(null); // 펼친 팀 이름들 (null = 처음: 내 팀만)
  const [viewing, setViewing] = useState(null); // 보고 id
  const [guide, setGuide] = useState(false);
  const [busy, setBusy] = useState('');

  const setQuery = (change) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(change)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };
  const setWeek = (w) => setQuery({ week: w });

  // ?id= → 그 보고가 있는 주로, 남의 보고면 열고 내 보고면 펼침
  const linkId = params.get('id');
  useEffect(() => {
    if (!linkId || !token) return undefined;
    let alive = true;
    reportApi
      .get(token, linkId)
      .then((r) => {
        if (!alive) return;
        const next = new URLSearchParams(params);
        next.delete('id');
        next.set('week', r.week);
        setParams(next, { replace: true });
        if (r.mine) setWriting(true);
        else setViewing(r.id);
      })
      .catch((err) => {
        if (!alive) return;
        toast(err.message);
        const next = new URLSearchParams(params);
        next.delete('id');
        setParams(next, { replace: true });
      });
    return () => {
      alive = false;
    };
  }, [linkId, token, params, setParams, toast]);

  if (!data) {
    return (
      <div className="tt-page rp-page">
        <h1 className="rp-title">주간보고</h1>
        {error ? <p className="form-error">{error}</p> : <Skeleton variant="card" count={6} className="rp-skeleton" />}
      </div>
    );
  }

  const shown = data.week;
  const mine = data.mine;
  const myState = mine ? (mine.status === 'submitted' ? submittedState(mine) : 'draft') : 'none';
  const MY_STATUS = { none: '아직 안 씀', draft: '임시 저장', submitted: '제출함', late: '제출 · 늦게 냄', posthoc: '사후 작성', auto: '자동 제출', checked: '팀장 확인' };
  const preview = mine?.done?.split('\n').filter((l) => l.trim()).slice(0, 2) ?? [];
  const isOpen = (t) => (openTeams ? openTeams.includes(t.department) : t.mine);
  const toggleTeam = (t) => setOpenTeams((prev) => {
    const cur = prev ?? data.teams.filter((x) => x.mine).map((x) => x.department);
    return cur.includes(t.department) ? cur.filter((d) => d !== t.department) : [...cur, t.department];
  });
  const pct = (n) => `${Math.round(n * 100)}%`;
  const all = data.totals;

  const remind = async (t) => {
    setBusy(t.department);
    try {
      const { sent } = await reportApi.remind(token, shown, t.department);
      toast(sent ? `${t.department}에서 아직 안 낸 ${sent}명에게 알렸어요.` : '모두 냈어요.');
    } catch (err) {
      toast(err.message);
    }
    setBusy('');
  };

  return (
    <div className="tt-page rp-page fade-in">
      <header className="rp-head">
        <h1 className="rp-title">주간보고</h1>
        <button type="button" className="rp-iconbtn" onClick={() => setGuide(true)} aria-label="주간보고 사용법" data-tip="사용법">
          <Icon name="help" size={20} />
        </button>
        <div className="rp-weeknav">
          <div className="rp-weekbox">
            <button type="button" className="rp-arrow" onClick={() => setWeek(addDays(shown, -7))} aria-label="지난주">
              <Chevron d="M15 6l-6 6 6 6" />
            </button>
            <WeekPicker value={shown} thisWeek={data.thisWeek} onChange={setWeek} />
            <button type="button" className="rp-arrow" onClick={() => setWeek(addDays(shown, 7))} aria-label="다음 주" disabled={shown >= data.thisWeek}>
              <Chevron d="M9 6l6 6-6 6" />
            </button>
          </div>
          {shown !== data.thisWeek && (
            <button type="button" className="rp-thisweek" onClick={() => setWeek('')}>
              이번 주
            </button>
          )}
        </div>
      </header>

      {/* 지난 보고가 빠졌으면: 사후 작성 바로가기 */}
      {data.missed.length > 0 && (
        <div className="rp-missed" role="status">
          <span className="rp-missed-dot" aria-hidden="true" />
          <span className="rp-missed-text">
            아직 안 낸 지난 보고 <strong>{data.missed.length}주</strong>
          </span>
          <span className="rp-missed-links">
            {data.missed.map((w) => (
              <button
                key={w}
                type="button"
                className={w === shown ? 'on' : ''}
                onClick={() => {
                  setQuery({ week: w });
                  setWriting(true);
                }}
              >
                {weekTitle(w)} 쓰기
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M5 12h14M13 6l6 6-6 6" />
                </svg>
              </button>
            ))}
          </span>
        </div>
      )}

      {/* 내 보고: 누르면 펼쳐져 쓰기 */}
      <section className={`rp-mycard ${writing ? 'open' : ''} ${myState}`}>
        <button type="button" className="rp-mycard-top" onClick={() => {
            setWriting((w) => !w);
            if (params.get('write')) setQuery({ write: '' }); // ?write=1 은 처음 펼칠 때만
          }} aria-expanded={writing} aria-controls="rp-my-editor">
          <span className="rp-mycard-icon" aria-hidden="true">
            <Icon name="pencil" size={20} />
          </span>
          <span className="rp-mycard-text">
            <span className="rp-mycard-line">
              <strong>내 보고</strong>
              <span className={`rp-status ${myState}`}>{MY_STATUS[myState]}</span>
              {mine?.feedback && <span className="rp-status note">의견 있음</span>}
            </span>
            <small className="rp-mycard-sub">
              {writing ? '쓰는 중' : preview.length ? preview.join(' · ') : shown > data.thisWeek ? '' : '이번 주 한 일과 다음 주 할 일을 적어 주세요'}
            </small>
          </span>
          <span className={`rp-deadline ${data.closed ? 'closed' : ''}`}>{deadlineText(data.deadline, data.closed, todayStr())}</span>
          <span className="rp-mycard-cta">
            {writing ? '접기' : mine ? (mine.status === 'submitted' ? '보기 · 고치기' : '이어 쓰기') : '쓰기'}
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M6 9l6 6 6-6" />
            </svg>
          </span>
        </button>
        <div className="rp-collapse" id="rp-my-editor">
          <div className="rp-collapse-inner" inert={!writing}>
            <div className="rp-mycard-body">
              <ReportEditor key={`${shown}:${mine?.id ?? 'new'}`} data={data} chatRooms={chatRooms} onSaved={toast} />
            </div>
          </div>
        </div>
      </section>

      {/* 팀별 현황 (모든 팀) */}
      <section className="rp-board" aria-labelledby="rp-board-title">
        <div className="rp-board-head">
          <h2 id="rp-board-title">팀별 현황</h2>
          {all.total > 0 && (
            <span className="muted">
              전체 <strong>{all.submitted}</strong> / {all.total}명 제출 · {pct(all.submitted / all.total)}
            </span>
          )}
        </div>
        {data.teams.length === 0 ? (
          <p className="muted rp-empty">아직 부서가 없어요.</p>
        ) : (
          <div className="rp-teams">
            {data.teams.map((t) => {
              const open = isOpen(t);
              return (
                <article key={t.department} className={`rp-teamcard ${t.mine ? 'mine' : ''} ${open ? 'open' : ''} ${t.rate === 1 ? 'full' : ''}`}>
                  <button type="button" className="rp-teamcard-top" onClick={() => toggleTeam(t)} aria-expanded={open}>
                    <span className={`rp-rank r${t.rank}`} aria-label={`${t.rank}위`}>
                      {t.rank}
                    </span>
                    <span className="rp-teamcard-name">
                      <strong>
                        {t.department}
                        {t.mine && <em>내 팀</em>}
                        {t.rate === 1 && <span className="rp-full-tag">모두 제출</span>}
                      </strong>
                      <small>
                        {t.submitted} / {t.total}명 제출
                        {t.completedAt && ` · 모두 냄 ${stamp(t.completedAt)}`}
                      </small>
                    </span>
                    <span className="rp-rate">{pct(t.rate)}</span>
                  </button>
                  <div className="rp-bar" aria-hidden="true">
                    <span style={{ width: pct(t.rate) }} />
                  </div>
                  <div className="rp-dots" aria-hidden={open}>
                    {t.members.map((m) => (
                      <span key={m.id} className={`rp-dot ${memberState(m)} ${m.me ? 'me' : ''}`} title={`${m.nickname} · ${STATUS[memberState(m)]}`}>
                        {m.nickname.slice(0, 1)}
                      </span>
                    ))}
                    {t.toCheck > 0 && <span className="rp-tocheck">확인할 보고 {t.toCheck}</span>}
                  </div>
                  <div className="rp-collapse">
                    <div className="rp-collapse-inner" inert={!open}>
                      <ul className="rp-members">
                        {t.members.map((m) => {
                          const st = memberState(m);
                          const body = (
                            <>
                              <span className="rp-avatar" aria-hidden="true">
                                {m.nickname.slice(0, 1)}
                              </span>
                              <span className="rp-member-name">
                                {m.nickname}
                                {m.position === '팀장' && <em>{m.title ?? '팀장'}</em>}
                                {m.me && <em className="me">나</em>}
                              </span>
                              <span className={`rp-pill ${st}`}>{STATUS[st]}</span>
                              {m.submittedAt && <small className="rp-when">{stamp(m.submittedAt)}</small>}
                            </>
                          );
                          return (
                            <li key={m.id}>
                              {m.reportId && !m.me ? (
                                <button type="button" className="rp-member" onClick={() => setViewing(m.reportId)}>
                                  {body}
                                </button>
                              ) : (
                                <div className="rp-member static">{body}</div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                      {t.canRemind && (
                        <div className="rp-remind">
                          <button type="button" className="rp-btn small" onClick={() => remind(t)} disabled={busy === t.department}>
                            안 낸 {t.members.filter((m) => m.status !== 'submitted' && !m.me).length}명에게 알리기
                          </button>
                          {t.remindedAt && <small className="muted">마지막 알림 {stamp(t.remindedAt)}</small>}
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {viewing && <ReportView id={viewing} onClose={() => setViewing(null)} onOpen={setViewing} toast={toast} />}
      {guide && <ReportGuide onClose={() => setGuide(false)} />}
    </div>
  );
}

const Chevron = ({ d }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
