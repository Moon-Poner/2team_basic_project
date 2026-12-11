import { useEffect, useReducer } from 'react';
import { api } from './api.js';
import { socket } from './socket.js';

// 부서 목록 (회원가입 · 조직도 · 공유 고르기 …). 처음 한 번 받아 둔 걸 같이 쓴다
// 관리자가 부서를 추가 · 이름 변경 · 순서 변경 · 삭제하면 서버가 'departments:changed' → 다시 받아 모든 화면에 반영 (2026-12-11)
let cache = null;
let loading = null;
const listeners = new Set();

function load(force = false) {
  if (loading && !force) return loading;
  loading = api('/departments')
    .then((d) => {
      cache = d.departments;
      for (const fn of listeners) fn();
    })
    .catch(() => {})
    .finally(() => {
      loading = null;
    });
  return loading;
}

socket.on('departments:changed', () => {
  if (cache || listeners.size) load(true);
});

export function useDepartments() {
  const [, rerender] = useReducer((n) => n + 1, 0);
  useEffect(() => {
    listeners.add(rerender);
    if (!cache) load();
    return () => listeners.delete(rerender);
  }, []);
  return cache ?? [];
}
