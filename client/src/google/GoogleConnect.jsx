import { useState } from 'react';
import Dialog from '../components/common/Dialog.jsx';
import { useAuth } from '../auth/useAuth.js';
import { useGoogleStatus, connectGoogle, connectFeed, disconnectGoogle } from './googleCalendar.js';
import GoogleG from './GoogleG.jsx';

// 캘린더 화면 오른쪽 위의 구글 G 아이콘. 마우스를 올리면 "Google 캘린더 연결" 이름이 뜬다
// 연결 안 됨 → 누르면 연결 방법 고르는 창: ① 주소로 연결 (바로 가능, 보기만) ② 구글 계정으로 연결 (서버 설정이 있을 때만)
// 연결됨 → 아이콘에 초록 점, 누르면 연결 정보와 "연결 끊기"
export default function GoogleConnect({ toast }) {
  const { token } = useAuth();
  const status = useGoogleStatus();
  const [open, setOpen] = useState(false);

  const connected = Boolean(status?.connected);
  const tip = !status ? 'Google 확인 중…' : connected ? 'Google 캘린더 연결됨' : 'Google 캘린더 연결';
  const onClick = () => {
    if (status?.failed) return toast('구글 연결 상태를 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.');
    setOpen(true);
  };

  return (
    <>
      <button type="button" className={`tt-iconbtn ${connected ? 'is-on' : ''}`} onClick={onClick} disabled={!status} aria-label={tip} data-tip={tip}>
        <GoogleG size={14} />
        {connected && <span className="tt-iconbtn-dot" aria-hidden="true" />}
      </button>
      {open && !connected && status && <ConnectDialog configured={status.configured} token={token} toast={toast} onClose={() => setOpen(false)} />}
      {open && connected && <ConnectedDialog status={status} token={token} toast={toast} onClose={() => setOpen(false)} />}
    </>
  );
}

// 연결됨: 어떤 방법으로 연결됐는지 + 연결 끊기
function ConnectedDialog({ status, token, toast, onClose }) {
  const [busy, setBusy] = useState(false);
  const how = status.mode === 'oauth' ? `Google 계정으로 연결${status.email ? ` · ${status.email}` : ''}` : '캘린더 주소로 연결 · 보기만';
  return (
    <Dialog title="Google 캘린더" onClose={onClose}>
      <div className="tt-gconnected">
        <p>
          <span className="tt-iconbtn-dot inline" aria-hidden="true" /> 연결됨 <small className="muted">· {how}</small>
        </p>
        <p className="muted composer-hint">내 구글 일정이 캘린더와 홈 "오늘 일정"에 같이 보여요.</p>
        <div className="dialog-buttons">
          <button
            type="button"
            className="tt-left"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await disconnectGoogle(token);
                toast('구글 캘린더 연결을 끊었어요.');
                onClose();
              } catch (err) {
                toast(err.message);
                setBusy(false);
              }
            }}
          >
            연결 끊기
          </button>
          <button type="button" className="primary" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function ConnectDialog({ configured, token, toast, onClose }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (!url.trim()) return setError('주소를 붙여 넣어 주세요.');
    setBusy(true);
    setError('');
    try {
      await connectFeed(token, url.trim());
      toast('구글 캘린더를 연결했어요. 내 구글 일정이 캘린더에 같이 보여요.');
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  const oauth = async () => {
    setBusy(true);
    try {
      await connectGoogle(token); // 구글 허락 화면으로 이동
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Dialog title="Google 캘린더 연결" onClose={onClose} wide>
      <form className="dialog-form composer tt-gconnect" onSubmit={submit}>
        <section>
          <h3>
            ① 캘린더 주소로 연결 <small className="muted">보기만</small>
          </h3>
          <ol className="tt-gsteps">
            <li>
              <a href="https://calendar.google.com/calendar/r/settings" target="_blank" rel="noreferrer">
                Google 캘린더 설정 ↗
              </a>{' '}
              → 내 캘린더 → <strong>캘린더 통합</strong>
            </li>
            <li>
              <strong>iCal 형식의 비공개 주소</strong> 복사 → 아래에 붙여 넣기
            </li>
          </ol>
          <label>
            iCal 형식의 비공개 주소
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://calendar.google.com/calendar/ical/…/private-…/basic.ics"
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
          </label>
          <p className="muted composer-hint">🔒 이 주소는 다른 곳에 올리지 마세요.</p>
          {error && <p className="form-error">{error}</p>}
          <div className="dialog-buttons">
            <button type="button" onClick={onClose}>
              취소
            </button>
            <button type="submit" className="primary" disabled={busy}>
              {busy ? '확인 중…' : '주소로 연결'}
            </button>
          </div>
        </section>

        <section className={configured ? '' : 'tt-gdisabled'}>
          <h3>② Google 계정으로 연결 {!configured && <span className="tt-proto">현재 이용 불가</span>}</h3>
          <p className="muted composer-hint">보기 + 구글 캘린더에 바로 추가</p>
          {configured ? (
            <button type="button" disabled={busy} onClick={oauth}>
              Google 계정으로 연결
            </button>
          ) : (
            <>
              <button type="button" disabled>
                Google 계정으로 연결
              </button>
              <p className="muted composer-hint">현재 이용할 수 없어요 (관리자 설정 필요)</p>
            </>
          )}
        </section>
      </form>
    </Dialog>
  );
}
