import { useEffect, useRef, useState } from 'react';

// 일정 추가(+) 왼쪽의 "보일 일정" 버튼 → 버튼 바로 위에 말풍선으로 체크칸이 올라온다
//   kinds: [[key, { label, color }]], hidden: Set(꺼진 종류), onToggle(key), onShowAll()
//   tone: 'pastel' | 'vivid' (일정 색 — 연한 바탕 / 진한 바탕), onTone(tone)
//   바깥을 누르거나 Esc 를 누르면 닫힘. 하나라도 꺼져 있으면 버튼에 작은 점
const TONES = [
  ['pastel', '파스텔'],
  ['vivid', '진하게'],
];

export default function KindFilter({ kinds, hidden, onToggle, onShowAll, tone, onTone }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (!box.current?.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const someHidden = kinds.some(([k]) => hidden.has(k));
  return (
    <div className="tt-kf" ref={box}>
      {open && (
        <div className="tt-kf-pop" role="dialog" aria-label="보일 일정">
          <div className="tt-kf-head">
            <strong>보일 일정</strong>
            {someHidden && (
              <button type="button" className="tt-kf-all" onClick={onShowAll}>
                모두 보기
              </button>
            )}
          </div>
          <ul>
            {kinds.map(([k, v]) => (
              <li key={k}>
                <label style={{ '--c': v.color }}>
                  <input type="checkbox" checked={!hidden.has(k)} onChange={() => onToggle(k)} />
                  <span className="tt-kf-box" aria-hidden="true">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M5 12.5l4.5 4.5L19 7.5" />
                    </svg>
                  </span>
                  {v.label}
                </label>
              </li>
            ))}
          </ul>
          {onTone && (
            <div className="tt-kf-tone" role="radiogroup" aria-label="일정 색">
              <span>색</span>
              {TONES.map(([k, label]) => (
                <button key={k} type="button" role="radio" aria-checked={tone === k} className={tone === k ? 'on' : ''} onClick={() => onTone(k)}>
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <button
        type="button"
        className={`tt-kf-btn ${open ? 'open' : ''}`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="보일 일정 고르기"
        title="보일 일정"
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
          <circle cx="15" cy="7" r="2" />
          <circle cx="9" cy="17" r="2" />
        </svg>
        {someHidden && <span className="tt-kf-dot" aria-hidden="true" />}
      </button>
    </div>
  );
}
