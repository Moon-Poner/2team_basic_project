import { pool } from './db.js';

// 관리자 작업 기록 남기기 (admin_audit, 0013) — 관리자 페이지 '로그' 탭에서 봄
//   actor: 로그인한 사람(c.get('user')), action: 짧은 영어 키, target · detail: 사람이 읽는 글
// 기록을 못 남겨도 작업 자체는 끝난 것으로 둔다 (조용히 경고만)
export async function audit(actor, action, target = '', detail = '') {
  try {
    await pool.query('INSERT INTO admin_audit (actor_id, actor_name, action, target, detail) VALUES (?, ?, ?, ?, ?)', [
      actor?.id ?? null,
      String(actor?.nickname ?? '알 수 없음').slice(0, 50),
      action,
      String(target ?? '').slice(0, 200),
      String(detail ?? '').slice(0, 500),
    ]);
  } catch (err) {
    console.warn('[audit] 기록 실패', action, err.message);
  }
}

// 대상 사람 글: "김테스트 (@test1)"
export async function personLabel(userId) {
  const [[u]] = await pool.query('SELECT nickname, username FROM users WHERE id = ?', [userId]);
  return u ? `${u.nickname} (@${u.username})` : `#${userId}`;
}
