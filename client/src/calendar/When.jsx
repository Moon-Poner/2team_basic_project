// 일정 시간 표시 (그날 창·다가오는 일정에서 같이 씀): "오전 9:00" + 끝 시각 흐리게, 종일은 "종일"
// '14:05' → { ampm: '오후', hm: '2:05' }
function ampm(hm) {
  if (!hm || !/^\d{2}:\d{2}$/.test(hm)) return null;
  const [h, m] = hm.split(':').map(Number);
  return { ampm: h < 12 ? '오전' : '오후', hm: `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')}` };
}

export default function When({ time, end }) {
  const s = ampm(time);
  if (!s) return <span className="tt-dv-when">{time === '종일' ? '종일' : time}</span>;
  const e = ampm(end);
  return (
    <span className="tt-dv-when">
      <span>
        <i>{s.ampm}</i> {s.hm}
      </span>
      {e && (
        <span className="end">
          <i>{e.ampm}</i> {e.hm}
        </span>
      )}
    </span>
  );
}
