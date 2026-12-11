import { useEffect, useState } from 'react';
import { useAuth } from '../auth/useAuth.js';
import { api } from '../lib/api.js';
import Dialog from '../components/common/Dialog.jsx';
import Avatar from '../components/users/Avatar.jsx';

// 새 1:1 대화 창 (2026-12-11): 왼쪽 메뉴 "1:1 대화" 의 ＋ 를 누르면 가운데 팝업으로 뜬다.
// 예전엔 사이드바 안에 검색칸 + 사람 목록이 펼쳐지면서 목록 자체 스크롤이 하나 더 생겨 화면이 흔들려 보였다.
// 생김새는 "단체 채팅 초대" 창(InviteDialog)과 같은 스타일을 그대로 쓰고,
// 한 명만 고르면 되니까 체크박스 없이 사람을 누르면 바로 그 사람과의 대화방으로 간다.
// onStart(person) → Promise. 실패하면 throw (에러 문구를 창 안에 보여 주고 창은 그대로 둠)
export default function NewDirectDialog({ onStart, onClose }) {
  const { token, user: me } = useAuth();
  const [people, setPeople] = useState(null); // null = 불러오는 중
  const [loadError, setLoadError] = useState('');
  const [keyword, setKeyword] = useState('');
  const [busyId, setBusyId] = useState(null); // 대화방을 여는 중인 사람 id (두 번 누르기 방지)
  const [error, setError] = useState('');

  // 사람 목록은 창을 열 때마다 새로 받는다 (새로 가입한 사람도 보이게). 나는 빼고
  useEffect(() => {
    let cancelled = false;
    api('/users', { token })
      .then((d) => !cancelled && setPeople(d.users.filter((u) => u.id !== me.id)))
      .catch((e) => !cancelled && setLoadError(e.message));
    return () => {
      cancelled = true;
    };
  }, [token, me.id]);

  // 이름이나 부서에 검색어가 들어 있는 사람만
  const word = keyword.trim().toLowerCase();
  const shown = (people ?? []).filter((p) => `${p.nickname} ${p.department ?? ''}`.toLowerCase().includes(word));

  const start = async (person) => {
    if (busyId) return;
    setBusyId(person.id);
    setError('');
    try {
      await onStart(person); // 성공하면 부르는 쪽이 창을 닫고 대화방으로 이동
    } catch (err) {
      setError(err.message);
      setBusyId(null);
    }
  };

  return (
    <Dialog title="새 1:1 대화" className="invite-dialog" onClose={() => !busyId && onClose()}>
      <div className="invite">
        <input
          className="invite-search"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="이름이나 부서로 찾기"
          aria-label="대화할 사람 찾기"
          autoFocus
        />
        <div className="invite-list" role="group" aria-label="대화할 사람">
          {people === null && !loadError && <p className="muted invite-empty">불러오는 중…</p>}
          {loadError && <p className="form-error invite-empty">{loadError}</p>}
          {people !== null && shown.length === 0 && <p className="muted invite-empty">{people.length === 0 ? '대화할 수 있는 사람이 없어요.' : '찾는 사람이 없어요.'}</p>}
          {shown.map((p) => (
            <button key={p.id} type="button" className="invite-person direct-pick-person" onClick={() => start(p)} disabled={Boolean(busyId)}>
              <Avatar user={p} size={32} />
              <span className="person-text">
                <span className="person-name">{p.nickname}</span>
                {p.department && <span className="person-dept">{p.department}</span>}
              </span>
              {busyId === p.id && <span className="muted direct-pick-busy">여는 중…</span>}
            </button>
          ))}
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
