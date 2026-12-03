import { useState } from 'react';
import Dialog from '../components/common/Dialog.jsx';
import { useAuth } from '../auth/useAuth.js';
import Icon from './Icon.jsx';
import { deleteEvent } from './useCalendar.js';
import When from './When.jsx';
import { dayTitle } from './dates.js';

// 날짜 칸을 누르면 뜨는 그날 창 (네이버 캘린더처럼)
//   [시간: 오전 10:00 / 끝 시각 흐리게 | 색 세로 막대 | 제목 + 흐린 설명]
// 내 일정은 줄 오른쪽 흐린 연필·휴지통, 남이 공유한 일정은 눌러서 보기
// items: [{ id, time, end, title, color, label, kind, mine, event, link }]
export default function DayDialog({ date, items, onAdd, onEdit, onView, onClose, toast }) {
  const { token } = useAuth();
  const [confirmId, setConfirmId] = useState(null); // 삭제 확인 중인 일정 id
  const [busy, setBusy] = useState(false);

  const remove = async (event) => {
    setBusy(true);
    try {
      await deleteEvent(token, event.id);
      toast('일정을 지웠어요.');
      setConfirmId(null);
    } catch (err) {
      toast(err.message);
    } finally {
      setBusy(false);
    }
  };

  const open = (e) => {
    if (e.mine) onEdit(e.event);
    else if (e.kind === 'shared') onView(e.event);
  };

  return (
    <Dialog title={dayTitle(date)} onClose={onClose} wide>
      <div className="tt-dv">
        {items.length === 0 ? (
          <p className="muted tt-dv-empty">이 날 일정이 없어요</p>
        ) : (
          <ul className="tt-dv-list">
            {items.map((e) => {
              const clickable = e.mine || e.kind === 'shared';
              const body = (
                <>
                  <When time={e.time} end={e.end} />
                  <span className="tt-dv-bar" style={{ '--c': e.color }} aria-hidden="true" />
                  <span className="tt-dv-text">
                    <strong>{e.title}</strong>
                    {e.label && <small>{e.label}</small>}
                  </span>
                </>
              );
              return (
                <li key={e.id} className={confirmId === e.event?.id ? 'asking' : ''}>
                  {clickable ? (
                    <button type="button" className="tt-dv-row" onClick={() => open(e)}>
                      {body}
                    </button>
                  ) : e.link ? (
                    <a className="tt-dv-row" href={e.link} target="_blank" rel="noreferrer">
                      {body}
                    </a>
                  ) : (
                    <div className="tt-dv-row">{body}</div>
                  )}
                  {e.mine &&
                    (confirmId === e.event.id ? (
                      <span className="tt-dv-actions show">
                        <span className="tt-day-ask">삭제할까요?</span>
                        <button type="button" className="tt-act danger" disabled={busy} onClick={() => remove(e.event)}>
                          삭제
                        </button>
                        <button type="button" className="tt-act" onClick={() => setConfirmId(null)}>
                          취소
                        </button>
                      </span>
                    ) : (
                      <span className="tt-dv-actions">
                        <button type="button" className="tt-dv-icon" onClick={() => onEdit(e.event)} aria-label={`${e.title} 수정`} title="수정">
                          <Icon name="pencil" size={16} />
                        </button>
                        <button type="button" className="tt-dv-icon" onClick={() => setConfirmId(e.event.id)} aria-label={`${e.title} 삭제`} title="삭제">
                          <Icon name="trash" size={16} />
                        </button>
                      </span>
                    ))}
                </li>
              );
            })}
          </ul>
        )}

        <div className="dialog-buttons">
          <button type="button" className="primary" onClick={onAdd}>
            ＋ 일정 추가
          </button>
        </div>
      </div>
    </Dialog>
  );
}
