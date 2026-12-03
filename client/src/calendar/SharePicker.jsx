import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth } from '../auth/useAuth.js';
import { useDepartments } from '../lib/useDepartments.js';

// 공개 범위 "직원 선택": 팀별로 묶은 목록에서 고르기 (팀 이름 옆 "모두"로 그 팀 사람을 한 번에), 이름·팀으로 찾기
// 고른 사람은 위에 칩으로. 6명이 넘으면 5명 + "외 N명"으로 접어 둔다
const CHIP_LIMIT = 5;

export function PeoplePicker({ value, onChange, disabled }) {
  const { token, user } = useAuth();
  const [people, setPeople] = useState([]);
  const [q, setQ] = useState('');
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    let alive = true;
    api('/users', { token })
      .then((d) => alive && setPeople(d.users.filter((u) => u.id !== user?.id)))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [token, user?.id]);

  const picked = people.filter((p) => value.includes(p.id));
  const folded = !showAll && picked.length > CHIP_LIMIT + 1;
  const chips = folded ? picked.slice(0, CHIP_LIMIT) : picked;
  const word = q.trim();
  const match = (p) => !word || p.nickname.includes(word) || (p.department ?? '').includes(word);

  // 팀별 묶음 (부서 없는 사람은 맨 뒤)
  const groups = [];
  for (const p of people.filter(match)) {
    const name = p.department ?? '부서 없음';
    let g = groups.find((x) => x.name === name);
    if (!g) groups.push((g = { name, members: [] }));
    g.members.push(p);
  }

  const toggle = (id) => onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  const toggleGroup = (members) => {
    const ids = members.map((m) => m.id);
    const allOn = ids.every((id) => value.includes(id));
    onChange(allOn ? value.filter((v) => !ids.includes(v)) : [...new Set([...value, ...ids])]);
  };

  return (
    <div className="tt-share">
      {picked.length > 0 && (
        <div className="tt-share-chips">
          {chips.map((p) => (
            <button key={p.id} type="button" className="tt-chip" onClick={() => toggle(p.id)} disabled={disabled} aria-label={`${p.nickname} 빼기`} title={p.department ?? ''}>
              {p.nickname} ✕
            </button>
          ))}
          {folded && (
            <button type="button" className="tt-chip more" onClick={() => setShowAll(true)}>
              외 {picked.length - CHIP_LIMIT}명 ▾
            </button>
          )}
          {showAll && picked.length > CHIP_LIMIT + 1 && (
            <button type="button" className="tt-chip more" onClick={() => setShowAll(false)}>
              접기 ▴
            </button>
          )}
          <button type="button" className="tt-chip clear" onClick={() => onChange([])} disabled={disabled}>
            모두 빼기
          </button>
        </div>
      )}
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="이름·팀으로 찾기" disabled={disabled} aria-label="직원 찾기" />
      <div className="tt-share-list">
        {groups.map((g) => {
          const on = g.members.filter((m) => value.includes(m.id)).length;
          return (
            <section key={g.name}>
              <header>
                <strong>{g.name}</strong>
                <small className="muted">
                  {on}/{g.members.length}
                </small>
                <button type="button" className="tt-group-all" onClick={() => toggleGroup(g.members)} disabled={disabled}>
                  {on === g.members.length ? '모두 해제' : '모두 선택'}
                </button>
              </header>
              <ul>
                {g.members.map((p) => (
                  <li key={p.id}>
                    <label>
                      <input type="checkbox" checked={value.includes(p.id)} onChange={() => toggle(p.id)} disabled={disabled} />
                      {p.nickname}
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {groups.length === 0 && <p className="muted tt-empty">찾는 직원이 없어요</p>}
      </div>
    </div>
  );
}

// 공개 범위 "팀 선택": 부서 여러 개 고르기
export function TeamPicker({ value, onChange, disabled }) {
  const departments = useDepartments();
  const toggle = (name) => onChange(value.includes(name) ? value.filter((v) => v !== name) : [...value, name]);
  return (
    <div className="tt-share-chips">
      {departments.map((d) => (
        <label key={d.id} className={`tt-chip pick ${value.includes(d.name) ? 'on' : ''}`}>
          <input type="checkbox" checked={value.includes(d.name)} onChange={() => toggle(d.name)} disabled={disabled} />
          {d.name}
        </label>
      ))}
    </div>
  );
}
