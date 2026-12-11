import Dialog from '../components/common/Dialog.jsx';
import { colorHex, sharedLabel } from './calendarOptions.js';
import { dateLabel } from '../workspace/demoData.js';

// 남이 공유한 일정 보기 (고칠 수 없음). 만든 사람·공개 범위·메모를 보여 준다
export default function EventDetail({ event, onClose }) {
  const when = event.allDay
    ? event.date === event.endDate
      ? `${dateLabel(event.date)} · 종일`
      : `${dateLabel(event.date)} ~ ${dateLabel(event.endDate)} · 종일`
    : event.endDate && event.endDate !== event.date
      ? `${dateLabel(event.date)} ${event.start} ~ ${dateLabel(event.endDate)} ${event.end}`
      : `${dateLabel(event.date)} · ${event.start} ~ ${event.end}`;
  return (
    <Dialog title="일정 보기" onClose={onClose}>
      <div className="tt-evview">
        <h3>
          <span className="tt-dot" style={{ background: colorHex(event.color) }} /> {event.title}
        </h3>
        <dl>
          <dt>시간</dt>
          <dd>{when}</dd>
          <dt>만든 사람</dt>
          <dd>
            {event.owner.nickname}
            {event.owner.department && <small className="muted"> · {event.owner.department}</small>}
          </dd>
          <dt>공개</dt>
          <dd>{sharedLabel(event.visibility)}</dd>
          {event.memo && (
            <>
              <dt>메모</dt>
              <dd className="tt-evview-memo">{event.memo}</dd>
            </>
          )}
        </dl>
        <p className="muted composer-hint">{event.owner.nickname}님이 공유한 일정이에요. 수정·삭제는 만든 사람만 할 수 있어요.</p>
        <div className="dialog-buttons">
          <button type="button" className="primary" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </Dialog>
  );
}
