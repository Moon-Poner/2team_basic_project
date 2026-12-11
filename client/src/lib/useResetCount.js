import { useEffect, useState } from 'react';
import { api } from './api.js';
import { socket } from './socket.js';

// 처리 안 한 비밀번호 찾기 요청 수 (아이콘 줄 🔒 · 관리자 페이지 '계정' 탭의 빨간 숫자, 2026-12-09)
// 처음에 한 번 묻고, 그 뒤로는 서버가 요청이 생기거나 처리될 때 보내는 'admin:resets' { count } 로 맞춘다. 관리자가 아니면 늘 0
export function useResetCount(token, admin) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!admin) return undefined;
    let cancelled = false;
    api('/admin/password-resets/count', { token })
      .then((d) => !cancelled && setCount(d.count))
      .catch(() => {}); // 숫자는 보조 정보라 실패해도 조용히
    const onCount = (d) => setCount(Number(d?.count ?? 0));
    socket.on('admin:resets', onCount);
    return () => {
      cancelled = true;
      socket.off('admin:resets', onCount);
    };
  }, [token, admin]);
  return admin ? count : 0;
}
