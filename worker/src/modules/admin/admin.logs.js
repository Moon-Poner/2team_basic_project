import { pool } from '../../lib/db.js';

// 관리자 페이지 '로그' 탭 (관리자 이상, 2026-12-11) — 이미 쌓이는 기록을 한 모양으로 보여 줌
//   admin  관리자 작업 기록 (admin_audit, 0013)
//   drive  드라이브 활동 (file_activity)
//   work   업무 처리 기록 (결재 처리 이력 approval_history + 공문 자동 기록 official_doc_notes kind='event')
//   login  로그인 기록 — 세션 작업이 들어오면 채움 (지금은 빈 목록 + soon)
// 한 줄 모양: { id, at, who, action, target, detail }  (action 은 키 — 화면이 글로 바꿈)
// 최근 것부터, offset · limit 로 더 보기. q: 사람 · 대상 · 내용에서 글자 찾기
export const LOG_KINDS = ['admin', 'drive', 'work', 'login'];

const like = (q) => `%${String(q ?? '').trim().slice(0, 50)}%`;

export async function listLogs(kind, { offset = 0, limit = 50, q = '' } = {}) {
  const word = String(q ?? '').trim();
  if (kind === 'login') return { logs: [], soon: true };

  if (kind === 'admin') {
    const where = word ? 'WHERE actor_name LIKE ? OR target LIKE ? OR detail LIKE ?' : '';
    const args = word ? [like(word), like(word), like(word)] : [];
    const [rows] = await pool.query(`SELECT id, created_at AS at, actor_name AS who, action, target, detail FROM admin_audit ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, [...args, limit + 1, offset]);
    return page(rows, limit);
  }

  if (kind === 'drive') {
    // 대상: 파일 이름(없으면 폴더 이름), 자세히: detail JSON 에서 사람이 읽을 만한 것만 (예전 이름 · 새 이름 · 크기 …)
    const base = `SELECT a.id, a.created_at AS at, COALESCE(u.nickname, '알 수 없음') AS who, a.action,
                         COALESCE(fi.original_name, fo.name, '') AS target, COALESCE(a.detail, '') AS detail
                    FROM file_activity a
                    LEFT JOIN users u ON u.id = a.user_id
                    LEFT JOIN files fi ON fi.id = a.file_id
                    LEFT JOIN folders fo ON fo.id = a.folder_id`;
    const where = word ? 'WHERE u.nickname LIKE ? OR fi.original_name LIKE ? OR fo.name LIKE ? OR a.detail LIKE ?' : '';
    const args = word ? [like(word), like(word), like(word), like(word)] : [];
    const [rows] = await pool.query(`${base} ${where} ORDER BY a.id DESC LIMIT ? OFFSET ?`, [...args, limit + 1, offset]);
    return page(rows.map((r) => ({ ...r, detail: driveDetail(r.detail) })), limit);
  }

  if (kind === 'work') {
    // 두 기록을 시각 순으로 합침. id 가 겹치지 않게 'a12' · 'd34'
    const sql = `SELECT * FROM (
        SELECT 'a' || h.id AS id, h.created_at AS at, h.user_name AS who, 'approval:' || h.action AS action,
               d.doc_no || ' ' || d.title AS target, h.comment AS detail
          FROM approval_history h JOIN approval_docs d ON d.id = h.doc_id
        UNION ALL
        SELECT 'd' || n.id AS id, n.created_at AS at, COALESCE(u.nickname, '자동') AS who, 'document:event' AS action,
               o.doc_no || ' ' || o.title AS target, n.body AS detail
          FROM official_doc_notes n JOIN official_docs o ON o.id = n.doc_id LEFT JOIN users u ON u.id = n.user_id
         WHERE n.kind = 'event'
      ) ${word ? 'WHERE who LIKE ? OR target LIKE ? OR detail LIKE ?' : ''}
      ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`;
    const args = word ? [like(word), like(word), like(word)] : [];
    const [rows] = await pool.query(sql, [...args, limit + 1, offset]);
    return page(rows, limit);
  }
  return null;
}

// limit + 1 개를 받아서 더 있는지 알려 줌
function page(rows, limit) {
  return { logs: rows.slice(0, limit), more: rows.length > limit };
}

// file_activity.detail(JSON) → 짧은 글
function driveDetail(raw) {
  if (!raw) return '';
  let d = raw;
  if (typeof raw === 'string') {
    try {
      d = JSON.parse(raw);
    } catch {
      return raw.slice(0, 120);
    }
  }
  if (!d || typeof d !== 'object') return String(d).slice(0, 120);
  const parts = [];
  if (d.from && d.to) parts.push(`${d.from} → ${d.to}`);
  else if (d.oldName && d.newName) parts.push(`${d.oldName} → ${d.newName}`);
  if (d.name && !parts.length) parts.push(String(d.name));
  if (d.size) parts.push(`${Math.round(Number(d.size) / 1024)}KB`);
  if (d.subject) parts.push(String(d.subject));
  if (d.level) parts.push(String(d.level));
  return (parts.length ? parts.join(' · ') : JSON.stringify(d)).slice(0, 120);
}
