// 날짜 글자 모양
const DAYS = ['일', '월', '화', '수', '목', '금', '토'];

// 'YYYY-MM-DD' → "12. 3. 목"
export function dayTitle(key) {
  const [y, m, d] = key.split('-').map(Number);
  return `${m}. ${d}. ${DAYS[new Date(y, m - 1, d).getDay()]}`;
}
