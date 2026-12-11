import { useState } from 'react';
import Dialog from '../components/common/Dialog.jsx';
import { useAuth } from '../auth/useAuth.js';
import { COLORS, VISIBILITY } from './calendarOptions.js';
import { createEvent, updateEvent, deleteEvent } from './useCalendar.js';
import { PeoplePicker, TeamPicker } from './SharePicker.jsx';
import Icon from './Icon.jsx';
import DatePicker from '../components/common/DatePicker.jsx';
import TimePicker from '../components/common/TimePicker.jsx';
import { useGoogleStatus, addGoogleEvent, googleTemplateUrl } from '../google/googleCalendar.js';

// 'HH:MM' + 분 (23:59 를 넘지 않게)
const laterBy = (t, min) => {
  const m = Math.min(Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) + min, 23 * 60 + 59);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

// 내 일정 추가·수정 창. event 가 있으면 수정(삭제 버튼도), 없으면 date 날짜로 새 일정
// 새 일정은 구글 캘린더를 연결했으면 "내 Google 캘린더에도 추가" 체크 가능
//   구글 계정 연결 → 바로 추가 / 주소 연결(보기만) → 저장 뒤 "Google 캘린더에 추가" 링크
export default function EventDialog({ event, date, onClose, toast }) {
  const { token, user } = useAuth();
  const editing = Boolean(event);
  const [v, setV] = useState(() =>
    editing
      ? {
          title: event.title,
          date: event.date,
          endDate: event.endDate,
          allDay: event.allDay,
          start: event.start ?? '09:00',
          end: event.end ?? '10:00',
          color: event.color,
          memo: event.memo,
          visibility: event.visibility,
          shareUsers: (event.shareUsers ?? []).map((u) => u.id),
          shareTeams: event.shareTeams ?? [],
        }
      : { title: '', date, endDate: date, allDay: false, start: '09:00', end: '10:00', color: 'blue', memo: '', visibility: 'private', shareUsers: [], shareTeams: [] },
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const google = useGoogleStatus();
  const canGoogle = !editing && Boolean(google?.connected);
  const [toGoogle, setToGoogle] = useState(false);
  const [addLink, setAddLink] = useState(null); // 저장은 끝났고 구글 추가 링크를 보여 주는 중
  const [googleFailed, setGoogleFailed] = useState(false); // 저장은 끝났고 구글에만 실패
  const set = (key) => (e) => setV((p) => ({ ...p, [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  const run = async (fn, done) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      toast(done);
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!v.title.trim()) return setError('일정 제목을 적어 주세요.');
    if (v.endDate < v.date) return setError('끝나는 날이 시작하는 날보다 앞이에요.');
    if (!v.allDay && v.endDate === v.date && v.end <= v.start) return setError('끝나는 시각이 시작보다 늦어야 해요.');
    if (v.visibility === 'people' && v.shareUsers.length === 0) return setError('공개할 직원을 한 명 이상 골라 주세요.');
    if (v.visibility === 'teams' && v.shareTeams.length === 0) return setError('공개할 팀을 하나 이상 골라 주세요.');
    const common = {
      title: v.title,
      date: v.date,
      color: v.color,
      memo: v.memo,
      visibility: v.visibility,
      ...(v.visibility === 'people' ? { shareUsers: v.shareUsers } : {}),
      ...(v.visibility === 'teams' ? { shareTeams: v.shareTeams } : {}),
    };
    const body = v.allDay ? { ...common, endDate: v.endDate, allDay: true } : { ...common, endDate: v.endDate, allDay: false, start: v.start, end: v.end };
    if (editing) return run(() => updateEvent(token, event.id, body), '일정을 고쳤어요.');

    setBusy(true);
    setError('');
    try {
      await createEvent(token, body);
    } catch (err) {
      setError(err.message);
      return setBusy(false);
    }
    if (canGoogle && toGoogle) {
      const g = { title: v.title.trim(), date: v.date, allDay: v.allDay, endDate: v.endDate, start: v.start, end: v.end, description: v.memo };
      if (!google.canAdd) {
        setBusy(false);
        return setAddLink(googleTemplateUrl(g));
      }
      try {
        await addGoogleEvent(token, g);
      } catch (err) {
        setBusy(false);
        setGoogleFailed(true); // 버튼을 "닫기"로
        return setError(`일정은 저장했지만 구글 캘린더에는 넣지 못했어요: ${err.message}`);
      }
      toast('일정을 추가하고 구글 캘린더에도 넣었어요.');
      return onClose();
    }
    toast('일정을 추가했어요.');
    onClose();
  };

  const saved = Boolean(addLink) || googleFailed;

  return (
    <Dialog title={editing ? '일정 수정' : '새 일정'} onClose={onClose} wide>
      <form className="dialog-form composer" onSubmit={submit}>
        <label>
          제목
          <input value={v.title} onChange={set('title')} maxLength={100} placeholder="예) 기획 회의" autoFocus disabled={saved} />
        </label>

        <label className="composer-check">
          <input type="checkbox" checked={v.allDay} onChange={set('allDay')} disabled={saved} /> 종일
        </label>

        {/* 시작 · 끝: 날짜를 다르게 고르면 여러 날 일정 (종일이 아니어도, 예: 12/15 09:00 ~ 12/17 18:00) */}
        <div className="composer-row ev-when-row">
          <label>
            시작
            <span className="ev-when">
              <DatePicker value={v.date} disabled={saved} ariaLabel="시작하는 날" onChange={(d) => setV((p) => ({ ...p, date: d, endDate: p.endDate < d ? d : p.endDate }))} />
              {!v.allDay && (
                <TimePicker
                  value={v.start}
                  disabled={saved}
                  ariaLabel="시작 시각"
                  // 같은 날인데 끝이 시작보다 앞이 되면 1시간 뒤로
                  onChange={(t) => setV((p) => ({ ...p, start: t, end: p.endDate !== p.date || p.end > t ? p.end : laterBy(t, 60) }))}
                />
              )}
            </span>
          </label>
          <label>
            끝
            <span className="ev-when">
              <DatePicker value={v.endDate} min={v.date} disabled={saved} ariaLabel="끝나는 날" onChange={(d) => setV((p) => ({ ...p, endDate: d, end: !p.allDay && d === p.date && p.end <= p.start ? laterBy(p.start, 60) : p.end }))} />
              {!v.allDay && <TimePicker value={v.end} from={v.endDate === v.date ? v.start : undefined} disabled={saved} ariaLabel="끝 시각" onChange={(t) => setV((p) => ({ ...p, end: t }))} />}
            </span>
          </label>
        </div>

        <fieldset className="tt-colors" disabled={saved}>
          <legend>색</legend>
          {COLORS.map((c) => (
            <label key={c.key} title={c.label} className={v.color === c.key ? 'on' : ''} style={{ '--c': c.hex }}>
              <input type="radio" name="color" value={c.key} checked={v.color === c.key} onChange={set('color')} aria-label={c.label} />
            </label>
          ))}
        </fieldset>

        <span className="tt-field-label">공개 범위</span>
        <fieldset className="tt-vis" disabled={saved} aria-label="공개 범위">
          {VISIBILITY.map((o) => (
            <label key={o.key} className={v.visibility === o.key ? 'on' : ''}>
              <input
                type="radio"
                name="visibility"
                value={o.key}
                checked={v.visibility === o.key}
                onChange={() =>
                  // 팀 선택을 처음 고르면 내 팀을 미리 체크
                  setV((p) => ({ ...p, visibility: o.key, shareTeams: o.key === 'teams' && p.shareTeams.length === 0 && user?.department ? [user.department] : p.shareTeams }))
                }
              />
              <Icon name={o.icon} /> {o.label}
            </label>
          ))}
        </fieldset>
        {v.visibility === 'people' && <PeoplePicker value={v.shareUsers} onChange={(shareUsers) => setV((p) => ({ ...p, shareUsers }))} disabled={saved} />}
        {v.visibility === 'teams' && <TeamPicker value={v.shareTeams} onChange={(shareTeams) => setV((p) => ({ ...p, shareTeams }))} disabled={saved} />}

        <label>
          메모 <small>(선택{v.visibility !== 'private' ? ' · 공개 범위의 사람들도 볼 수 있어요' : ''})</small>
          <textarea value={v.memo} onChange={set('memo')} rows={2} maxLength={500} disabled={saved} />
        </label>

        {canGoogle && (
          <label className="composer-check google">
            <input type="checkbox" checked={toGoogle} onChange={(e) => setToGoogle(e.target.checked)} disabled={saved} /> 내 Google 캘린더에도 추가
            {google.canAdd ? google.email && <small className="muted"> ({google.email})</small> : <small className="muted"> (저장 뒤 추가 링크를 눌러 구글에서 저장)</small>}
          </label>
        )}
        {addLink && (
          <p className="tt-gadd">
            <span>
              저장했어요. 아래 링크를 누르면 내용이 채워진 구글 캘린더가 열려요. 거기서 <strong>저장</strong>을 눌러 주세요.
            </span>
            <a className="tt-gadd-link" href={addLink} target="_blank" rel="noreferrer">
              Google 캘린더에 추가 <Icon name="external" size={13} />
            </a>
          </p>
        )}

        {error && <p className="form-error">{error}</p>}
        <div className="dialog-buttons">
          {saved ? (
            <button type="button" className="primary" onClick={onClose}>
              닫기
            </button>
          ) : (
            <>
              {editing &&
                (confirmDelete ? (
                  <button type="button" className="danger-fill tt-left" disabled={busy} onClick={() => run(() => deleteEvent(token, event.id), '일정을 지웠어요.')}>
                    정말 삭제
                  </button>
                ) : (
                  <button type="button" className="tt-left" onClick={() => setConfirmDelete(true)}>
                    삭제
                  </button>
                ))}
              <button type="button" onClick={onClose}>
                취소
              </button>
              <button type="submit" className="primary" disabled={busy}>
                저장
              </button>
            </>
          )}
        </div>
      </form>
    </Dialog>
  );
}
