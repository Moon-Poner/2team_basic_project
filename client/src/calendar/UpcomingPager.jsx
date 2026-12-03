import { useRef, useState } from 'react';

// 다가오는 일정 목록을 perPage 개씩 페이지로 나눠 옆으로 넘겨 본다. renderItem(item, 페이지 안 번호, 그 페이지 목록)
// 휴대폰·트랙패드는 손가락으로 밀기(스크롤 스냅), 마우스는 끌어서 넘기기, 아래 화살표·점을 눌러도 이동
export default function UpcomingPager({ items, perPage = 5, renderItem, empty }) {
  const box = useRef(null);
  const drag = useRef(null);
  const [page, setPage] = useState(0);
  const pages = [];
  for (let i = 0; i < items.length; i += perPage) pages.push(items.slice(i, i + perPage));
  const current = Math.min(page, Math.max(pages.length - 1, 0)); // 일정이 줄어 페이지가 없어진 경우

  const go = (n) => {
    const el = box.current;
    if (!el) return;
    const to = Math.max(0, Math.min(n, pages.length - 1));
    el.scrollTo({ left: to * el.clientWidth, behavior: 'smooth' });
    setPage(to);
  };

  if (items.length === 0) return <p className="muted tt-empty">{empty}</p>;

  const chevron = (d) => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );

  return (
    <div className="tt-pager">
      {/* 목록 양옆에 떠 있는 넘기기 버튼 (넘길 페이지가 있을 때만) */}
      {current > 0 && (
        <button type="button" className="tt-pager-side prev" onClick={() => go(current - 1)} aria-label="이전 페이지">
          {chevron('M15 6l-6 6 6 6')}
        </button>
      )}
      {current < pages.length - 1 && (
        <button type="button" className="tt-pager-side next" onClick={() => go(current + 1)} aria-label="다음 페이지">
          {chevron('M9 6l6 6-6 6')}
        </button>
      )}
      <div
        ref={box}
        className="tt-pager-track"
        onScroll={(e) => setPage(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse') drag.current = e.clientX;
        }}
        onPointerUp={(e) => {
          if (drag.current === null) return;
          const dx = e.clientX - drag.current;
          drag.current = null;
          if (Math.abs(dx) > 40) go(current + (dx < 0 ? 1 : -1)); // 오른쪽 → 왼쪽으로 끌면 다음 페이지
        }}
        onPointerLeave={() => {
          drag.current = null;
        }}
      >
        {pages.map((list, i) => (
          <ul key={i} className="tt-list tt-pager-page" aria-hidden={i !== current}>
            {list.map((item, i) => renderItem(item, i, list))}
          </ul>
        ))}
      </div>
      {pages.length > 1 && (
        <nav className="tt-pager-nav" aria-label="다가오는 일정 페이지">
          <button type="button" className="tt-pager-arrow" onClick={() => go(current - 1)} disabled={current === 0} aria-label="이전 페이지">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15 6l-6 6 6 6" />
            </svg>
          </button>
          <div className="tt-pager-dots">
            {pages.map((_, i) => (
              <button
                key={i}
                type="button"
                className={i === current ? 'on' : ''}
                onClick={() => go(i)}
                aria-label={`${i + 1}페이지`}
                aria-current={i === current ? 'page' : undefined}
              />
            ))}
          </div>
          <button type="button" className="tt-pager-arrow" onClick={() => go(current + 1)} disabled={current === pages.length - 1} aria-label="다음 페이지">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 6l6 6-6 6" />
            </svg>
          </button>
        </nav>
      )}
    </div>
  );
}
