import { Navigate, NavLink, useParams } from 'react-router-dom';
import { useAuth } from '../../auth/useAuth.js';
import { useResetCount } from '../../lib/useResetCount.js';
import { isAdmin, isOwner, roleLabel } from '../../lib/roles.js';
import OrgPanel from './OrgPanel.jsx';
import AccountsPanel from './AccountsPanel.jsx';
import LogsPanel from './LogsPanel.jsx';
import DataPanel from './DataPanel.jsx';

// 관리자 페이지 (/admin/:tab, 관리자 이상) — 2026-12-11 틀
//   탭마다 담당이 나눠 채운다 (12/11 팀 회의): 탭 하나 = 파일 하나 (pages/admin/○○Panel.jsx)
//   org      조직 — 부서 · 직책 · 권한 (OrgPanel)
//   accounts 계정 — 비밀번호 찾기 요청 · 임시 비밀번호 (AccountsPanel, 12/09)
//   users    사용자 — 로그인 기록 · 세션 · 강제 로그아웃 · 차단 (준비 중)
//   logs     로그 — 관리자 작업 · 드라이브 활동 · 업무 처리 · 로그인(준비 중) (LogsPanel)
//   data     데이터 — DB · 저장소 현황, 표 보기(읽기 전용), 정해 둔 정리 (최종 관리자만, DataPanel)
//   policy   정책 — 약관 버전 · 비밀번호 정책 (최종 관리자만, 준비 중)
// 새 탭은 TABS 에 한 줄 + Panel 파일 하나
const TABS = [
  { key: 'org', label: '조직', desc: '부서를 만들고 사람의 부서 · 직책 · 권한을 정해요.' },
  { key: 'accounts', label: '계정', desc: '비밀번호를 잊은 사람에게 임시 비밀번호를 만들어 줘요.' },
  { key: 'users', label: '사용자', desc: '로그인 기록 · 접속 중인 곳 · 차단을 관리해요.' },
  { key: 'logs', label: '로그', desc: '누가 언제 무엇을 했는지 기록을 봐요. 관리자 작업은 모두 여기에 남아요.' },
  { key: 'data', label: '데이터', desc: '데이터베이스 · 저장소 현황을 보고, 표 내용을 확인하고, 오래된 기록을 정리해요.', ownerOnly: true },
  { key: 'policy', label: '정책', desc: '약관과 비밀번호 규칙을 정해요.', ownerOnly: true },
];

export default function AdminPage() {
  const { user, token } = useAuth();
  const { tab } = useParams();
  const resetCount = useResetCount(token, isAdmin(user));

  if (!isAdmin(user)) return <Navigate to="/" replace />;
  const tabs = TABS.filter((t) => !t.ownerOnly || isOwner(user));
  const current = tabs.find((t) => t.key === tab); // /admin 처럼 탭이 없거나 모르는 탭이면 '조직'으로 (탭 표시가 맞게 주소도 바꿈)
  if (!current) return <Navigate to="/admin/org" replace />;

  return (
    <main className="page adm-page">
      <header className="adm-head">
        <h1>관리자 페이지</h1>
        <span className={`adm-role-tag ${user.role}`}>{roleLabel(user.role)}</span>
      </header>
      <nav className="adm-tabs" aria-label="관리자 메뉴">
        {tabs.map((t) => (
          <NavLink key={t.key} to={`/admin/${t.key}`} className={({ isActive }) => (isActive ? 'on' : '')}>
            {t.label}
            {t.key === 'accounts' && resetCount > 0 && <span className="adm-tab-badge">{resetCount}</span>}
            {t.ownerOnly && <span className="adm-tab-owner">최종</span>}
          </NavLink>
        ))}
      </nav>
      <p className="muted adm-desc">{current.desc}</p>
      <div className="adm-body" key={current.key}>
        {current.key === 'org' && <OrgPanel />}
        {current.key === 'accounts' && <AccountsPanel />}
        {current.key === 'logs' && <LogsPanel />}
        {current.key === 'data' && <DataPanel />}
        {current.key === 'users' && <ComingSoon what="로그인 기록 · 지금 로그인된 곳 · 강제 로그아웃 · 사용자 차단 (사유 · 이력)" />}
        {current.key === 'policy' && <ComingSoon what="약관 버전 관리 · 비밀번호 규칙 (조합 · 변경 주기)" />}
      </div>
    </main>
  );
}

// 아직 기능이 들어오지 않은 탭 (담당 PR 이 들어오면 Panel 로 바꿈)
function ComingSoon({ what }) {
  return (
    <section className="adm-card adm-soon">
      <span className="adm-soon-icon" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      </span>
      <strong>준비 중이에요</strong>
      <p className="muted">{what}</p>
    </section>
  );
}
