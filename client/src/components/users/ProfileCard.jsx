import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth/useAuth.js';
import { api } from '../../lib/api.js';
import Avatar from './Avatar.jsx';
import { ProfileCardContext } from './useProfileCard.js';
import { isAdmin, roleLabel } from '../../lib/roles.js';

// ── 프로필 카드 ──
// 채팅 메시지의 사진·이름, 참여자 목록, 오른쪽 "참여자" 탭의 사람을 누르면 그 옆에 작은 카드가 뜬다.
// 카드: 큰 사진 · 이름 · 부서 · (관리자 표시) · 내선번호 · 회사 메일 · [1:1 대화] (내 카드면 [내 프로필 수정])
//
// 쓰는 법: 앱 바깥쪽에 <ProfileCardProvider> 를 한 번 두고, 누르는 곳에서
//   const openProfile = useProfileCard();   (useProfileCard.js)
//   <button onClick={(e) => openProfile(user, e.currentTarget)}>
// 카드는 한 번에 하나만. 바깥을 누르거나 Esc, 다른 화면으로 옮기면 닫힌다.
// Provider 바깥(로그인 화면 등)에서는 openProfile 이 null → 누를 수 없는 모양으로 그리면 된다.

const CARD_WIDTH = 290; // 회사 메일이 한 줄에 들어갈 만큼
const GAP = 8; // 누른 곳과 카드 사이 간격

// enabled=false (로그인 전)면 누를 곳들이 그냥 그림으로 보이게 null 을 내려준다
export function ProfileCardProvider({ enabled = true, children }) {
  // shown: { user(누를 때 이미 아는 정보), anchor(누른 요소의 화면 위치) }
  const [shown, setShown] = useState(null);
  const open = useCallback((user, anchorEl) => {
    if (!user?.id || user.role === 'bot') return; // 봇·알 수 없는 사람은 카드 없음
    const r = anchorEl?.getBoundingClientRect?.();
    // 열린 카드가 있으면 바깥 누르기(pointerdown)로 먼저 닫히고, 이어지는 click 으로 새 카드가 열린다
    setShown({ user, anchor: r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null });
  }, []);
  const close = useCallback(() => setShown(null), []);

  // 다른 화면(주소)으로 옮기면 닫기
  const { pathname } = useLocation();
  const [lastPath, setLastPath] = useState(pathname);
  if (lastPath !== pathname) {
    setLastPath(pathname);
    if (shown) setShown(null);
  }

  return (
    <ProfileCardContext.Provider value={enabled ? open : null}>
      {children}
      {enabled && shown && <ProfileCard key={shown.user.id} user={shown.user} anchor={shown.anchor} onClose={close} />}
    </ProfileCardContext.Provider>
  );
}

function ProfileCard({ user: known, anchor, onClose }) {
  const { user: me, token } = useAuth();
  const navigate = useNavigate();
  const isMe = known.id === me.id;
  // 먼저 아는 정보(이름·부서·사진)로 바로 그리고, 내선번호 등은 서버에서 받아 채운다
  const [detail, setDetail] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const boxRef = useRef(null);
  const [pos, setPos] = useState(null);

  useEffect(() => {
    let cancelled = false;
    api(`/users/${known.id}`, { token })
      .then((d) => !cancelled && setDetail(d.user))
      .catch((e) => !cancelled && setLoadError(e.status === 404 ? '탈퇴했거나 없는 사용자예요.' : '정보를 불러오지 못했어요.'));
    return () => {
      cancelled = true;
    };
  }, [known.id, token]);

  // 자리 잡기: 누른 곳 오른쪽에 (모자라면 왼쪽), 위아래는 화면 밖으로 안 나가게
  useLayoutEffect(() => {
    const h = boxRef.current?.offsetHeight ?? 200;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (!anchor) return setPos({ left: (vw - CARD_WIDTH) / 2, top: (vh - h) / 2 });
    let left = anchor.right + GAP;
    if (left + CARD_WIDTH > vw - GAP) left = anchor.left - CARD_WIDTH - GAP; // 오른쪽에 자리가 없으면 왼쪽
    if (left < GAP) left = Math.min(Math.max(GAP, anchor.left), vw - CARD_WIDTH - GAP); // 양쪽 다 없으면 아래쪽에 겹쳐서
    const top = Math.min(Math.max(GAP, anchor.top), vh - h - GAP);
    setPos({ left, top });
  }, [anchor, detail, loadError]);

  // 바깥 누르기 · Esc 로 닫기. 창 크기가 바뀌거나 뒤가 스크롤되면 자리가 어긋나니 닫는다
  useEffect(() => {
    const onDown = (e) => {
      if (!boxRef.current?.contains(e.target)) onClose();
    };
    const onKey = (e) => e.key === 'Escape' && onClose();
    const onScroll = (e) => !boxRef.current?.contains(e.target) && onClose();
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onClose);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onClose);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [onClose]);

  // 열리면 카드에 초점 (키보드로 바로 버튼까지 갈 수 있게)
  useEffect(() => {
    boxRef.current?.focus();
  }, []);

  const person = { ...known, ...(detail ?? {}) };

  // 1:1 대화: 방이 없으면 만들고(나갔던 방이면 다시 들어가고) 그 방으로
  const talk = async () => {
    setBusy(true);
    setActionError('');
    try {
      const { room } = await api('/rooms/direct', { method: 'POST', body: { userId: person.id }, token });
      onClose();
      navigate(`/rooms/${room.id}`);
    } catch (e) {
      setActionError(e.message);
      setBusy(false);
    }
  };

  return (
    <div
      ref={boxRef}
      className="profile-card"
      role="dialog"
      aria-label={`${person.nickname} 프로필`}
      tabIndex={-1}
      style={{ width: CARD_WIDTH, left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
    >
      <button type="button" className="profile-card-close" onClick={onClose} aria-label="프로필 닫기">×</button>
      {/* 머리: 사진 → 아래에 진한 이름(+ 관리자·나 표시). 가운데 정렬 */}
      <div className="profile-card-head">
        <Avatar user={person} size={72} />
        <div className="profile-card-name">
          <strong>{person.nickname}</strong>
          {isAdmin(person) && <span className="profile-card-badge">{roleLabel(person.role)}</span>}
          {isMe && <span className="profile-card-badge me">나</span>}
        </div>
      </div>
      <dl className="profile-card-info">
        <dt>부서</dt>
        <dd>{person.department ?? <span className="muted">없음</span>}</dd>
        <dt>내선번호</dt>
        <dd>
          {detail ? (
            detail.officePhone ? (
              <a href={`tel:${detail.officePhone.replace(/[^0-9+]/g, '')}`}>{detail.officePhone}</a>
            ) : (
              <span className="muted">등록 안 됨</span>
            )
          ) : loadError ? (
            <span className="muted">—</span>
          ) : (
            <span className="muted">불러오는 중…</span>
          )}
        </dd>
        <dt>회사 메일</dt>
        <dd>
          {detail ? (
            detail.workEmail ? (
              <a href={`mailto:${detail.workEmail}`}>{detail.workEmail}</a>
            ) : (
              <span className="muted">등록 안 됨</span>
            )
          ) : loadError ? (
            <span className="muted">—</span>
          ) : (
            <span className="muted">불러오는 중…</span>
          )}
        </dd>
      </dl>
      {loadError && <p className="form-error profile-card-error">{loadError}</p>}
      {actionError && <p className="form-error profile-card-error" role="alert">{actionError}</p>}
      <div className="profile-card-actions">
        {isMe ? (
          <button
            type="button"
            className="primary"
            onClick={() => {
              onClose();
              navigate('/profile');
            }}
          >
            내 프로필 수정
          </button>
        ) : (
          <button type="button" className="primary" onClick={talk} disabled={busy || Boolean(loadError)}>
            {busy ? '여는 중…' : '1:1 대화'}
          </button>
        )}
      </div>
    </div>
  );
}
