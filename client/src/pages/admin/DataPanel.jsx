import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../auth/useAuth.js';
import { api } from '../../lib/api.js';
import Dialog from '../../components/common/Dialog.jsx';

// 관리자 페이지 '데이터' 탭 (/admin/data, 최종 관리자만, 2026-12-11) — 현황 + 보기 + 정해 둔 정리
//   현황: DB 크기 · 표 수 · 줄 수, 드라이브 저장소(R2) 사용량 · 오늘 쓰기 횟수 (추가 요금 상한 대비)
//   정리: 서버가 정해 둔 작업만 (지울 줄 수를 먼저 보여 주고 확인 창)
//   표 보기: 읽기 전용, 최근 줄부터. 비밀 칸(해시 · 토큰)은 •••, 본인만 보는 연락처는 (본인만)
//   고치기 · 지우기는 각 기능 화면에서 (연결된 데이터가 어긋나지 않게)
const fmtBytes = (n) => {
  if (n == null) return '-';
  if (n < 1024) return `${n}B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)}KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)}MB`;
  return `${(n / 1024 ** 3).toFixed(2)}GB`;
};
const num = (n) => Number(n ?? 0).toLocaleString('ko-KR');

export default function DataPanel() {
  const { token } = useAuth();
  const [overview, setOverview] = useState(null);
  const [cleanups, setCleanups] = useState(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState(null);
  const [confirm, setConfirm] = useState(null); // 정리 확인 창
  const [open, setOpen] = useState(null); // 보고 있는 표 이름

  const load = useCallback(() => {
    Promise.all([api('/admin/data', { token }), api('/admin/data/cleanups', { token })])
      .then(([o, c]) => {
        setOverview(o);
        setCleanups(c.cleanups);
        setError('');
      })
      .catch((e) => setError(e.message));
  }, [token]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (!note) return undefined;
    const id = setTimeout(() => setNote(null), 3000);
    return () => clearTimeout(id);
  }, [note]);

  const runCleanup = async (c) => {
    setConfirm(null);
    try {
      const r = await api(`/admin/data/cleanups/${c.key}`, { method: 'POST', token });
      setNote({ text: `${r.label}: ${num(r.deleted)}줄을 지웠어요.` });
      load();
    } catch (e) {
      setNote({ text: e.message, bad: true });
    }
  };

  const totalRows = overview?.tables.reduce((n, t) => n + t.rows, 0) ?? 0;
  const s = overview?.storage;
  const usedPct = s ? Math.min(100, (s.bytes / s.maxBytes) * 100) : 0;
  const areas = overview ? [...new Set(overview.tables.map((t) => t.area))] : [];

  return (
    <>
      {error && <p className="form-error" role="alert">{error}</p>}
      {note && (
        <p className={`adm-note ${note.bad ? 'bad' : ''}`} role="status">
          {note.text}
        </p>
      )}

      {/* 현황 */}
      <div className="adm-stats">
        <div className="adm-stat">
          <span className="adm-stat-label">데이터베이스</span>
          <strong>{overview ? fmtBytes(overview.db.bytes) : '…'}</strong>
          <small className="muted">{overview ? `표 ${overview.tables.length}개 · ${num(totalRows)}줄` : ''}</small>
        </div>
        <div className="adm-stat">
          <span className="adm-stat-label">드라이브 저장소</span>
          <strong>
            {s ? fmtBytes(s.bytes) : '…'} <small className="muted">/ {s ? fmtBytes(s.maxBytes) : ''}</small>
          </strong>
          <span className="adm-meter" aria-hidden="true">
            <i style={{ width: `${Math.max(usedPct, s?.bytes ? 1 : 0)}%` }} />
          </span>
          <small className="muted">{s ? `파일 ${num(s.files)}개 · 휴지통 ${num(s.trashed)}개` : ''}</small>
        </div>
        <div className="adm-stat">
          <span className="adm-stat-label">오늘 저장소 쓰기</span>
          <strong>
            {s ? num(s.writesToday) : '…'} <small className="muted">/ {s ? num(s.maxWritesPerDay) : ''}번</small>
          </strong>
          <small className="muted">넘으면 그날은 올리기가 막혀요 (추가 요금 방지)</small>
        </div>
      </div>

      {/* 정리 */}
      <section className="adm-card" aria-labelledby="adm-cleanups">
        <header className="adm-card-head">
          <h2 id="adm-cleanups">정리</h2>
          <span className="muted">오래된 기록을 지워 데이터베이스를 가볍게 해요</span>
        </header>
        {!cleanups && !error && <p className="muted adm-pad">불러오는 중…</p>}
        <ul className="adm-depts">
          {cleanups?.map((c) => (
            <li key={c.key}>
              <span className="adm-clean-text">
                <strong>{c.label}</strong>
                <small className="muted">{c.desc}</small>
              </span>
              <span className="adm-dept-count">{num(c.count)}줄</span>
              <button type="button" className="adm-btn danger" onClick={() => setConfirm(c)} disabled={c.count === 0} title={c.count === 0 ? '지울 것이 없어요' : undefined}>
                정리
              </button>
            </li>
          ))}
        </ul>
      </section>

      {/* 표 */}
      <section className="adm-card" aria-labelledby="adm-tables">
        <header className="adm-card-head">
          <h2 id="adm-tables">표</h2>
          <span className="muted">누르면 내용을 볼 수 있어요 (읽기 전용)</span>
        </header>
        {!overview && !error && <p className="muted adm-pad">불러오는 중…</p>}
        {/* 묶음별 세로 목록: 이름 ……… 줄 수 (누르면 아래에 표 보기) */}
        <div className="adm-areas">
          {areas.map((area) => (
            <div key={area} className="adm-area">
              <h3>{area}</h3>
              <ul className="adm-tables">
                {overview.tables
                  .filter((t) => t.area === area)
                  .map((t) => (
                    <li key={t.name}>
                      <button type="button" className={`adm-table-row ${open === t.name ? 'on' : ''}`} onClick={() => setOpen(open === t.name ? null : t.name)} title={t.name} aria-pressed={open === t.name}>
                        <span>{t.label}</span>
                        <small>{num(t.rows)}</small>
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      {open && <TableViewer key={open} name={open} token={token} onClose={() => setOpen(null)} />}

      {confirm && (
        <Dialog title="데이터 정리" className="admin-dialog" onClose={() => setConfirm(null)}>
          <p>
            <strong>{confirm.label}</strong> {num(confirm.count)}줄을 지울까요?
            <br />
            <small className="muted">{confirm.desc} · 되돌릴 수 없어요. 관리자 작업 기록에 남아요.</small>
          </p>
          <div className="dialog-buttons">
            <button type="button" onClick={() => setConfirm(null)}>
              취소
            </button>
            <button type="button" className="danger-fill" onClick={() => runCleanup(confirm)}>
              지우기
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

// 표 하나 보기 (읽기 전용): 최근 줄부터 30줄씩, 찾기
const LIMIT = 30;
function TableViewer({ name, token, onClose }) {
  const [offset, setOffset] = useState(0);
  const [keyword, setKeyword] = useState('');
  const [q, setQ] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const box = useRef(null);

  // 표 목록 아래에 열리므로, 열면 그 자리로 내려가 보이게
  useEffect(() => {
    box.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);
  useEffect(() => {
    const id = setTimeout(() => {
      setQ(keyword.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(id);
  }, [keyword]);
  useEffect(() => {
    let alive = true;
    api(`/admin/data/tables/${name}?offset=${offset}&limit=${LIMIT}${q ? `&q=${encodeURIComponent(q)}` : ''}`, { token })
      .then((d) => {
        if (!alive) return;
        setData(d);
        setError('');
      })
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [name, offset, q, token]);

  const from = data ? Math.min(data.total, offset + 1) : 0;
  const to = data ? Math.min(data.total, offset + LIMIT) : 0;

  return (
    <section ref={box} className="adm-card adm-viewer" aria-label={`${data?.label ?? name} 표`}>
      <header className="adm-card-head">
        <h2>{data?.label ?? name}</h2>
        <code className="adm-code">{name}</code>
        <span className="muted">{data ? `${num(data.total)}줄` : ''}</span>
        <input className="adm-search" value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="이 표에서 찾기" aria-label="표에서 찾기" />
        <button type="button" className="adm-icon adm-close" onClick={onClose} aria-label="표 닫기" title="닫기">
          ✕
        </button>
      </header>
      {error && <p className="form-error adm-pad">{error}</p>}
      {!data && !error && <p className="muted adm-pad">불러오는 중…</p>}
      {data && data.rows.length === 0 && <p className="muted adm-pad">{q ? '찾는 줄이 없어요.' : '비어 있어요.'}</p>}
      {data?.rows.length > 0 && (
        <div className="adm-grid-wrap">
          <table className="adm-grid">
            <thead>
              <tr>
                {data.columns.map((c) => (
                  <th key={c.name} title={c.type}>
                    {c.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((v, j) => (
                    <td key={j} className={data.columns[j].hidden ? 'hidden' : v == null ? 'null' : ''} title={v ?? 'NULL'}>
                      {v ?? 'NULL'}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.total > LIMIT && (
        <div className="adm-pager">
          <button type="button" className="adm-btn" onClick={() => setOffset(Math.max(0, offset - LIMIT))} disabled={offset === 0}>
            ← 더 최근
          </button>
          <span className="muted">
            {num(from)}–{num(to)} / {num(data.total)}
          </span>
          <button type="button" className="adm-btn" onClick={() => setOffset(offset + LIMIT)} disabled={to >= data.total}>
            더 오래된 →
          </button>
        </div>
      )}
    </section>
  );
}
