import { useEffect, useState } from 'react';
import Dialog from '../components/common/Dialog.jsx';
import { useAuth } from '../auth/useAuth.js';
import { reportApi, weekTitle, weekRange, stamp, REPORT_LIMITS } from './reportStore.js';
import { ReportBody } from './ReportEditor.jsx';
import './reports.css';

// 남의 주간보고 보기 (같은 부서 · 관리자). 팀장·관리자는 "확인" + 한 줄 의견 (쓴 사람에게 알림)
// 아래에 그 사람의 지난 보고 몇 주 → 누르면 그 보고로
export default function ReportView({ id, onClose, onOpen, toast }) {
  const { token } = useAuth();
  const [state, setState] = useState({ id: null, report: null, error: '' });
  const [past, setPast] = useState([]);
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    reportApi
      .get(token, id)
      .then((r) => {
        if (!alive) return;
        setState({ id, report: r, error: '' });
        setFeedback(r.feedback ?? '');
        return reportApi.history(token, r.author.id).then((list) => alive && setPast(list));
      })
      .catch((err) => alive && setState({ id, report: null, error: err.message }));
    return () => {
      alive = false;
    };
  }, [token, id]);

  const r = state.id === id ? state.report : null;
  const doCheck = async () => {
    setBusy(true);
    try {
      const next = await reportApi.check(token, r.id, feedback);
      setState({ id, report: next, error: '' });
      toast(`${r.author.nickname}님 보고를 확인했어요.`);
    } catch (err) {
      toast(err.message);
    }
    setBusy(false);
  };

  return (
    <Dialog title="주간보고" onClose={onClose} wide className="rp-dialog">
      {state.error && state.id === id && <p className="form-error">{state.error}</p>}
      {!r && !state.error && <p className="muted">불러오는 중…</p>}
      {r && (
        <div className="rp-view">
          <div className="rp-view-head">
            <span className="rp-avatar big" aria-hidden="true">
              {r.author.nickname.slice(0, 1)}
            </span>
            <div>
              <strong>
                {r.author.nickname}
                {r.author.position === '팀장' && <em>{r.author.title ?? '팀장'}</em>}
              </strong>
              <small className="muted">
                {weekTitle(r.week)} ({weekRange(r.week)}) · {r.department ?? '부서 없음'}
              </small>
            </div>
            {(() => {
              const st = r.checked ? 'checked' : r.posthoc ? 'posthoc' : r.late ? 'late' : r.auto ? 'auto' : 'submitted';
              return <span className={`rp-pill ${st}`}>{{ checked: '확인 ✓', posthoc: '사후 작성', late: '늦게 냄', auto: '자동 제출', submitted: '제출' }[st]}</span>;
            })()}
          </div>
          <p className="muted rp-view-meta">
            제출 {stamp(r.submittedAt)}
            {stamp(r.updatedAt) !== stamp(r.submittedAt) && ` · 마지막 고침 ${stamp(r.updatedAt)}`}
            {r.checked && ` · ${r.checked.by} 확인 ${stamp(r.checked.at)}`}
          </p>
          <ReportBody r={r} />

          {r.canCheck ? (
            <div className="rp-checkbox">
              <label className="rp-field">
                <span>
                  의견 <small>선택 · {feedback.length} / {REPORT_LIMITS.feedback}</small>
                </span>
                <input value={feedback} onChange={(e) => setFeedback(e.target.value)} maxLength={REPORT_LIMITS.feedback} placeholder="수고했어요. 다음 주 회원가입은 디자인팀과 맞춰 주세요" />
              </label>
              <button type="button" className="rp-btn primary" onClick={doCheck} disabled={busy}>
                {r.checked ? '의견 고치기' : '확인'}
              </button>
            </div>
          ) : (
            r.feedback && (
              <div className="rp-feedback">
                <strong>{r.checked ? `${r.checked.by} 의견` : '이전 의견'}</strong>
                <p>{r.feedback}</p>
              </div>
            )
          )}

          {past.length > 1 && (
            <div className="rp-past">
              <h4>{r.author.nickname}님의 지난 보고</h4>
              <ul>
                {past.map((p) => (
                  <li key={p.id}>
                    <button type="button" className={p.id === r.id ? 'on' : ''} onClick={() => onOpen(p.id)} disabled={p.id === r.id}>
                      {weekTitle(p.week)}
                      {p.posthoc ? <small> · 사후</small> : p.late && <small> · 늦게</small>}
                      {p.auto && <small> · 자동</small>}
                      {p.checked && <small> · ✓</small>}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
