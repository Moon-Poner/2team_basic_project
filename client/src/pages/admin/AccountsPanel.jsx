import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../auth/useAuth.js';
import { api } from '../../lib/api.js';
import { socket } from '../../lib/socket.js';
import Avatar from '../../components/users/Avatar.jsx';
import Dialog from '../../components/common/Dialog.jsx';
import { isAdmin, roleLabel } from '../../lib/roles.js';

// 관리자 페이지 '계정' 탭 (/admin/accounts, 관리자 이상) — 2026-12-09 포너 (비밀번호 찾기 A안), 12/11 관리자 페이지 탭으로
//   위: 비밀번호 찾기 요청 (사용자가 "비밀번호 찾기"에서 보낸 것, 오래된 것부터)
//   아래: 전체 사람 — 요청이 없어도 직접 임시 비밀번호를 만들어 줄 수 있게 (이름·아이디·부서로 찾기)
// 임시 비밀번호는 만든 직후 창에 한 번만 보인다 (서버에는 해시만 남음) → 관리자가 전화·메신저 등으로 직접 전해 준다
export default function AccountsPanel() {
  const { token, user } = useAuth();
  const [requests, setRequests] = useState(null);
  const [people, setPeople] = useState(null);
  const [keyword, setKeyword] = useState('');
  const [error, setError] = useState('');
  const [target, setTarget] = useState(null); // 임시 비밀번호를 만들 사람 (확인 창)

  const load = useCallback(() => {
    Promise.all([api('/admin/password-resets', { token }), api('/admin/users', { token })])
      .then(([r, u]) => {
        setRequests(r.requests);
        setPeople(u.users);
        setError('');
      })
      .catch((e) => setError(e.message));
  }, [token]);

  useEffect(() => {
    if (!isAdmin(user)) return undefined;
    load();
    // 다른 사람이 요청을 보내거나 다른 관리자가 처리하면 서버가 'admin:resets' → 다시 불러옴
    socket.on('admin:resets', load);
    return () => socket.off('admin:resets', load);
  }, [load, user]);

  const word = keyword.trim().toLowerCase();
  const shown = (people ?? []).filter((p) => !word || `${p.nickname} ${p.username} ${p.department ?? ''}`.toLowerCase().includes(word));

  return (
    <>
      <p className="muted admin-desc">
        비밀번호를 잊은 사람에게 임시 비밀번호를 만들어 줘요.
        <br />
        그 사람은 임시 비밀번호로 로그인한 뒤 새 비밀번호를 정해야 해요.
      </p>
      {error && <p className="form-error" role="alert">{error}</p>}

      <section className="admin-section" aria-labelledby="admin-requests">
        <h2 id="admin-requests">
          비밀번호 찾기 요청 {requests?.length ? <span className="admin-count">{requests.length}</span> : null}
        </h2>
        {requests === null && !error && <p className="muted">불러오는 중…</p>}
        {requests?.length === 0 && <p className="muted">새 요청이 없어요.</p>}
        <ul className="admin-list">
          {requests?.map((r) => (
            <li key={r.id}>
              <Person p={r} />
              <span className="admin-when">{r.createdAt?.slice(5, 16).replace('-', '/')} 요청</span>
              {/* 내 요청이면 발급 못 함 (서버도 400) — 내 비밀번호는 내 프로필에서 (2026-12-09) */}
              <button
                type="button"
                className="admin-btn primary"
                onClick={() => setTarget({ ...r, id: r.userId /* r.id 는 요청 번호라 사람 번호로 */ })}
                disabled={r.userId === user.id}
                title={r.userId === user.id ? '내 비밀번호는 내 프로필에서 변경해요' : undefined}
              >
                임시 비밀번호 만들기
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="admin-section" aria-labelledby="admin-people">
        <h2 id="admin-people">전체 사람 {people ? <small className="muted">{people.length}명</small> : null}</h2>
        <input className="admin-search" value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="이름·아이디·부서로 찾기" aria-label="사람 찾기" />
        {people === null && !error && <p className="muted">불러오는 중…</p>}
        {people && shown.length === 0 && <p className="muted">찾는 사람이 없어요.</p>}
        <ul className="admin-list">
          {shown.map((p) => (
            <li key={p.id}>
              <Person p={p} />
              {p.mustChangePassword && <span className="tt-pill">임시 비밀번호 사용 중</span>}
              <button type="button" className="admin-btn" onClick={() => setTarget(p)} disabled={p.id === user.id} title={p.id === user.id ? '내 비밀번호는 내 프로필에서 바꿔요' : undefined}>
                임시 비밀번호
              </button>
            </li>
          ))}
        </ul>
      </section>

      {target && <TempPasswordDialog person={target} token={token} onClose={() => setTarget(null)} onIssued={load} />}
    </>
  );
}

function Person({ p }) {
  return (
    <span className="admin-person">
      <Avatar user={p} size={36} />
      <span className="person-text">
        <strong>{p.nickname}</strong>
        <small className="muted">
          @{p.username}
          {p.department ? ` · ${p.department}` : ''}
          {isAdmin(p) ? ` · ${roleLabel(p.role)}` : ''}
        </small>
      </span>
    </span>
  );
}

// 확인 → 만들기 → 임시 비밀번호 보여 주기 (복사 버튼). 닫으면 다시 볼 수 없다
function TempPasswordDialog({ person, token, onClose, onIssued }) {
  const [temp, setTemp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const issue = async () => {
    setBusy(true);
    setError('');
    try {
      const data = await api(`/admin/users/${person.id}/temp-password`, { method: 'POST', token });
      setTemp(data.tempPassword);
      onIssued();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(temp);
      setCopied(true);
    } catch {
      setError('복사하지 못했어요. 직접 골라서 복사해 주세요.');
    }
  };

  return (
    <Dialog title="임시 비밀번호" className="admin-dialog" onClose={() => !busy && onClose()}>
      {!temp ? (
        <>
          <p>
            <strong>{person.nickname}</strong>
            <span className="muted"> (@{person.username})</span>님의 비밀번호를 임시 비밀번호로 바꿀까요?
          </p>
          <p className="muted">
            <small>
              지금 비밀번호는 더 이상 쓸 수 없게 돼요.
              <br />
              본인이 요청한 게 맞는지 먼저 확인해 주세요.
            </small>
          </p>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="dialog-buttons">
            <button type="button" onClick={onClose} disabled={busy}>취소</button>
            <button type="button" className="primary" onClick={issue} disabled={busy} autoFocus>
              {busy ? '만드는 중…' : '임시 비밀번호 만들기'}
            </button>
          </div>
        </>
      ) : (
        <>
          <p>
            <strong>{person.nickname}</strong>님의 임시 비밀번호예요. <strong>이 창을 닫으면 다시 볼 수 없어요.</strong>
          </p>
          <div className="admin-temp">
            <code aria-label="임시 비밀번호">{temp}</code>
            <button type="button" onClick={copy}>{copied ? '복사됨' : '복사'}</button>
          </div>
          <p className="muted">
            <small>
              전화·메신저 등으로 본인에게 직접 알려 주세요.
              <br />
              로그인하면 새 비밀번호를 정하는 화면이 먼저 나와요.
            </small>
          </p>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="dialog-buttons">
            <button type="button" className="primary" onClick={onClose} autoFocus>다 전했어요</button>
          </div>
        </>
      )}
    </Dialog>
  );
}
