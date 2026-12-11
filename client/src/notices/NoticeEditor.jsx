import { useState } from 'react';
import Dialog from '../components/common/Dialog.jsx';
import FileCard from '../components/messages/FileCard.jsx';
import ShareFileDialog from '../chat/ShareFileDialog.jsx';
import { useAuth } from '../auth/useAuth.js';
import { emitAck } from '../lib/socket.js';
import { cleanName } from '../chat/roomTitle.js';
import TimePicker from '../components/common/TimePicker.jsx';
import DatePicker from '../components/common/DatePicker.jsx';
import { useNotices, noticeApi, noticeCard, NOTICE_LIMITS } from './noticeStore.js';

// 공지 쓰기·고치기 창
//   notice: 고칠 공지 (없으면 새로 쓰기)
//   rooms: 새 공지를 카드로 알릴 수 있는 방 목록, defaultRoomId: 처음 고른 방 (채팅방에서 /공지 로 열면 그 방)
//   onSaved(notice, roomName?, cardError?) → 부른 쪽이 안내·선택 (cardError: 공지는 올렸지만 채팅 카드를 못 보냄)
// 대상: 관리자 = 전체 + 모든 부서, 그 밖 = 내 부서만 (서버가 최종 확인)
// 첨부: 드라이브에서 고르거나 컴퓨터에서 올린 파일 (보는 사람 권한으로 다시 확인돼서, 못 보는 사람에게는 🔒)


export default function NoticeEditor({ notice, rooms, defaultRoomId = '', onClose, onSaved }) {
  const { token, user } = useAuth();
  const { canWrite } = useNotices();
  const targets = [...(canWrite.all ? [{ value: 'all', label: '전체 공지 (모든 직원)' }] : []), ...canWrite.departments.map((d) => ({ value: `dept:${d}`, label: `부서 공지 · ${d}` }))];
  // 고칠 때: 지금 대상이 내가 고를 수 있는 목록에 없어도 (예: 관리자가 쓴 공지를 관리자가) 보이게
  const current = notice ? (notice.scope === 'all' ? 'all' : `dept:${notice.department}`) : '';
  if (current && !targets.some((t) => t.value === current)) targets.unshift({ value: current, label: notice.scope === 'all' ? '전체 공지 (모든 직원)' : `부서 공지 · ${notice.department}` });

  const [target, setTarget] = useState(current || (targets.find((t) => t.value.startsWith('dept:'))?.value ?? targets[0]?.value ?? ''));
  const [title, setTitle] = useState(notice?.title ?? '');
  const [body, setBody] = useState(notice?.body ?? '');
  const [must, setMust] = useState(notice?.must ?? false);
  const [pinned, setPinned] = useState(notice?.pinned ?? false);
  const [fileIds, setFileIds] = useState(notice?.fileIds ?? []);
  // 일시 (선택): 날짜를 넣으면 대상자의 캘린더에 "공지"로 보임
  const [eventDate, setEventDate] = useState(notice?.eventDate ?? '');
  const [allDay, setAllDay] = useState(notice?.eventDate ? !notice.eventStart : false);
  const [eventStart, setEventStart] = useState(notice?.eventStart ?? '09:00');
  const [eventEnd, setEventEnd] = useState(notice?.eventEnd ?? '');
  const [roomId, setRoomId] = useState(String(defaultRoomId ?? ''));
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(null); // 올렸지만 채팅 카드만 실패한 공지

  const submit = async (e) => {
    e.preventDefault();
    if (saved) return onClose(); // 이미 올렸음 (카드만 실패) → 다시 올리지 않고 닫기
    if (!target) return setError('공지를 쓸 수 있는 대상이 없어요. 프로필에서 부서를 정해 주세요.');
    if (!title.trim()) return setError('공지 제목을 적어 주세요.');
    const timed = Boolean(eventDate) && !allDay;
    if (timed && !eventStart) return setError('시작 시각을 넣거나 종일을 골라 주세요.');
    if (timed && eventEnd && eventEnd <= eventStart) return setError('끝 시각은 시작 시각보다 뒤여야 해요.');
    setBusy(true);
    setError('');
    const payload = {
      scope: target === 'all' ? 'all' : 'department',
      department: target.startsWith('dept:') ? target.slice(5) : null,
      title: title.trim(),
      body,
      must,
      pinned,
      fileIds,
      eventDate: eventDate || null,
      eventStart: timed ? eventStart : null,
      eventEnd: timed && eventEnd ? eventEnd : null,
    };
    try {
      const saved = notice ? await noticeApi.update(token, notice.id, payload) : await noticeApi.create(token, payload);
      let roomName = '';
      let cardError = '';
      if (!notice && roomId) {
        const room = rooms?.find((r) => String(r.id) === roomId);
        const result = await emitAck('message:send-card', { roomId: Number(roomId), card: noticeCard(saved, user) });
        if (result.ok) roomName = cleanName(room?.name ?? '');
        else cardError = result.message;
      }
      // 카드만 못 보냈을 때: 공지는 이미 올라갔으니 창은 닫고, 부른 쪽이 알림 (부른 쪽이 안내를 못 하면 창에 남겨 안내)
      if (cardError && !onSaved) {
        setSaved(saved);
        setError(`공지는 올렸지만 채팅방에 카드를 보내지 못했어요: ${cardError}`);
        setBusy(false);
        return;
      }
      onSaved?.(saved, roomName, cardError);
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Dialog title={notice ? '공지 고치기' : '공지 쓰기'} onClose={onClose} wide className="nt-editor">
      <form className="nt-form" onSubmit={submit}>
        <label className="nt-field">
          <span>대상</span>
          <select value={target} onChange={(e) => setTarget(e.target.value)} disabled={!targets.length}>
            {targets.length === 0 && <option value="">쓸 수 있는 대상이 없어요</option>}
            {targets.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <label className="nt-field">
          <span>제목</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={NOTICE_LIMITS.title} autoFocus placeholder="예: 12월 전사 정보보안 교육 안내" />
        </label>
        <label className="nt-field">
          <span>
            내용 <small>{body.length} / {NOTICE_LIMITS.body}</small>
          </span>
          {/* 처음엔 3줄 → 쓰는 만큼 늘어남 (화면 40%까지, CSS field-sizing). 작은 화면에서도 창 전체가 스크롤 없이 보이게 (12/09 강사님 피드백) */}
          <textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={NOTICE_LIMITS.body} rows={3} placeholder="일시·장소·대상처럼 꼭 알아야 할 것을 적어 주세요" />
        </label>

        <div className="nt-field" title="날짜를 넣으면 공지 대상자의 캘린더에 보여요">
          <span>일시 <small>선택</small></span>
          <div className="nt-when">
            <DatePicker value={eventDate} onChange={setEventDate} allowEmpty placeholder="날짜 고르기" ariaLabel="일시 날짜" />
            {eventDate && (
              <>
                <label className="nt-when-allday">
                  <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} /> 종일
                </label>
                {!allDay && (
                  <span className="nt-when-times">
                    <TimePicker
                      value={eventStart}
                      onChange={(t) => {
                        setEventStart(t);
                        if (eventEnd && eventEnd <= t) setEventEnd(''); // 끝이 시작보다 앞이 되면 비움
                      }}
                      ariaLabel="시작 시각"
                    />
                    <span aria-hidden="true">–</span>
                    <TimePicker value={eventEnd} onChange={setEventEnd} from={eventStart} allowEmpty placeholder="끝 시각" ariaLabel="끝 시각 (선택)" />
                  </span>
                )}
              </>
            )}
          </div>
        </div>

        <div className="nt-field">
          <span>
            첨부 <small>드라이브 파일 · 최대 {NOTICE_LIMITS.files}개</small>
          </span>
          {fileIds.length > 0 && (
            <ul className="nt-files">
              {fileIds.map((id) => (
                <li key={id}>
                  <FileCard fileId={id} />
                  <button type="button" className="nt-file-remove" onClick={() => setFileIds((prev) => prev.filter((x) => x !== id))} aria-label="첨부 빼기">
                    빼기
                  </button>
                </li>
              ))}
            </ul>
          )}
          {fileIds.length < NOTICE_LIMITS.files && (
            <button type="button" className="nt-attach" onClick={() => setPicking(true)}>
              ＋ 파일 붙이기
            </button>
          )}
        </div>

        {!notice && rooms?.length > 0 && (
          <label className="nt-field">
            <span>채팅방에 카드로 알리기</span>
            <select value={roomId} onChange={(e) => setRoomId(e.target.value)}>
              <option value="">알리지 않음</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  # {cleanName(r.name)}
                </option>
              ))}
            </select>
          </label>
        )}

        {error && <p className="form-error">{error}</p>}
        <div className="nt-footer">
          {/* 필독 · 고정은 버튼 줄 왼쪽에 (따로 한 줄을 쓰지 않게) */}
          <div className="nt-options">
            <label className="nt-check" title="누가 아직 안 읽었는지 보고, 다시 알릴 수 있어요">
              <input type="checkbox" checked={must} onChange={(e) => setMust(e.target.checked)} />
              <span>필독</span>
            </label>
            <label className="nt-check" title="게시판 맨 앞에 계속 보여요">
              <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
              <span>맨 위에 고정</span>
            </label>
          </div>
          <button type="button" className="nt-cancel" onClick={onClose}>
            취소
          </button>
          <button type="submit" className="nt-primary" disabled={busy || !targets.length}>
            {saved ? '닫기' : busy ? '저장하는 중…' : notice ? '고치기' : '올리기'}
          </button>
        </div>
      </form>
      {picking && (
        <ShareFileDialog
          title="공지에 파일 붙이기"
          verb="붙이기"
          onClose={() => setPicking(false)}
          onShare={async (fileId) => {
            setFileIds((prev) => (prev.includes(fileId) ? prev : [...prev, fileId].slice(0, NOTICE_LIMITS.files)));
            return { ok: true };
          }}
        />
      )}
    </Dialog>
  );
}
