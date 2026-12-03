import { useEffect, useRef, useState } from 'react';

// 연도·월 고르기: 위아래로 굴리는 휠 두 개 (아이폰 날짜 고르기처럼). 가운데 띠에 온 값이 선택
// 굴리기·누르기·키보드 ↑↓ 모두 됨. [이동]을 누르면 그 달로, Esc·바깥 누르면 닫힘
const ITEM = 36; // 한 칸 높이 (CSS 의 .tt-wheel li 높이와 같게)

function Wheel({ items, index, onIndex, label }) {
  const ref = useRef(null);
  const timer = useRef(null);
  const start = useRef(index);

  // 처음 열 때 고른 값이 가운데 오게 (처음 한 번만)
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = start.current * ITEM;
  }, []);

  const go = (i) => {
    const to = Math.max(0, Math.min(items.length - 1, i));
    ref.current?.scrollTo({ top: to * ITEM, behavior: 'smooth' });
    onIndex(to);
  };

  return (
    <ul
      ref={ref}
      className="tt-wheel"
      role="listbox"
      aria-label={label}
      tabIndex={0}
      onScroll={(e) => {
        const el = e.currentTarget;
        clearTimeout(timer.current);
        timer.current = setTimeout(() => onIndex(Math.max(0, Math.min(items.length - 1, Math.round(el.scrollTop / ITEM)))), 80);
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          go(index + 1);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          go(index - 1);
        }
      }}
    >
      {items.map((it, i) => (
        <li key={it.value} role="option" aria-selected={i === index} className={i === index ? 'on' : ''} onClick={() => go(i)}>
          {it.label}
        </li>
      ))}
    </ul>
  );
}

export default function MonthPicker({ value, today, onPick, onClose }) {
  const box = useRef(null);
  const [y0, m0] = value.split('-').map(Number);
  const thisYear = Number(today.slice(0, 4));
  const years = Array.from({ length: 21 }, (_, i) => thisYear - 10 + i).map((y) => ({ value: y, label: `${y}년` }));
  const months = Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: `${i + 1}월` }));
  const [yi, setYi] = useState(Math.max(0, years.findIndex((y) => y.value === y0)));
  const [mi, setMi] = useState(m0 - 1);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    const onDown = (e) => {
      if (box.current && !box.current.contains(e.target) && !e.target.closest?.('.tt-month-btn')) onClose();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [onClose]);

  const pick = (key) => {
    onPick(key);
    onClose();
  };

  return (
    <div ref={box} className="tt-monthpick" role="dialog" aria-label="연도와 월 고르기">
      <div className="tt-wheels">
        <span className="tt-wheel-band" aria-hidden="true" />
        <Wheel items={years} index={yi} onIndex={setYi} label="연도" />
        <Wheel items={months} index={mi} onIndex={setMi} label="월" />
      </div>
      <div className="tt-monthpick-foot">
        <button type="button" className="tt-mp-today" onClick={() => pick(today.slice(0, 7))}>
          오늘
        </button>
        <button type="button" className="tt-mp-go" onClick={() => pick(`${years[yi].value}-${String(mi + 1).padStart(2, '0')}`)}>
          이동
        </button>
      </div>
    </div>
  );
}
