import { Routes, Route, NavLink, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './auth/useAuth.js';
import RequireAuth from './auth/RequireAuth.jsx';
import Toasts from './notifications/Toasts.jsx';
import StatusPage from './pages/StatusPage.jsx';
import LoginPage from './pages/LoginPage.jsx';
import SignupPage from './pages/SignupPage.jsx';
import FindAccountPage from './pages/FindAccountPage.jsx';
import PasswordPage from './pages/PasswordPage.jsx';
import AdminPage from './pages/admin/AdminPage.jsx';
import ChatWidget from './chat/ChatWidget.jsx';
import ProfilePage from './pages/ProfilePage.jsx';
import DrivePage from './pages/DrivePage.jsx';
import { confirmLeave } from './editors/unsaved.js';
import MainPage from './workspace/MainPage.jsx';
import AppRail from './workspace/AppRail.jsx';
import Logo from './components/common/Logo.jsx';
import DemoProvider from './workspace/DemoProvider.jsx';
import { ProfileCardProvider } from './components/users/ProfileCard.jsx';
import { isMessengerPath } from './workspace/paths.js';

export default function App() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const messenger = isMessengerPath(pathname);
  // 임시 비밀번호로 들어와 새 비밀번호를 정해야 하는 동안은 비밀번호 화면만 (아이콘 줄·채팅·알림 숨김 — 눌러도 서버가 막아서, 2026-12-09)
  const locked = Boolean(user?.mustChangePassword);
  const shell = user && !locked;

  // [편집기 시험판 A] 저장 안 한 탭이 있을 때 위쪽 메뉴로 드라이브를 떠나면(프로필·상태·로그아웃) 한 번 묻기
  const guardLeave = (e) => {
    const link = e.target.closest('a[href]');
    const leaving = link ? !new URL(link.href).pathname.startsWith('/drive') : Boolean(e.target.closest('button'));
    if (leaving && !confirmLeave()) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  return (
    <DemoProvider>
      {/* 사진·이름을 누르면 뜨는 프로필 카드 (로그인했을 때만 — 로그인 전에는 누를 사람이 없음) */}
      <ProfileCardProvider enabled={Boolean(user)}>
      {/* 로그인하면 왼쪽 아이콘 줄(피그마 시안) + 오른쪽 화면, 로그인 전에는 위쪽에 얇은 메뉴 */}
      <div className={`app-shell ${shell ? 'with-rail' : ''}`}>
        {shell ? (
          <AppRail onClickCapture={guardLeave} />
        ) : (
          <nav className="topnav">
            <NavLink to="/" end className="brand" aria-label="TAVO 처음으로"><Logo size={28} /></NavLink>
            {/* 로그인 전 위쪽 "상태"(개발용 서버 상태 화면) 링크는 사용자에게 필요 없어서 뺐다 (2026-12-09). 주소 /status 는 그대로 */}
            {/* 로그인·회원가입 바로가기는 두 화면 아래쪽 "계정이 없으신가요? / 이미 계정이 있으신가요?" 링크와 겹쳐서 뺐다 */}
          </nav>
        )}
        <div className="app-content">
          <Routes>
            {/* 메인 = 메신저 (초안): 오늘 · 채널 대화 · 업무 메뉴. 드라이브·편집기는 /drive (채팅은 오른쪽 아래 팝업) */}
            <Route path="/" element={<RequireAuth><MainPage /></RequireAuth>} />
            <Route path="/chat" element={<RequireAuth><MainPage /></RequireAuth>} />
            <Route path="/rooms/:roomId" element={<RequireAuth><MainPage /></RequireAuth>} />
            <Route path="/w/:menu" element={<RequireAuth><MainPage /></RequireAuth>} />
            <Route path="/status" element={<StatusPage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/signup" element={<SignupPage />} />
            {/* 아이디·비밀번호 찾기 · 비밀번호 바꾸기 · 계정 관리(관리자) — 2026-12-09 */}
            <Route path="/find" element={<FindAccountPage />} />
            <Route path="/password" element={<RequireAuth><PasswordPage /></RequireAuth>} />
            {/* 관리자 페이지 (관리자 이상): /admin/org · accounts · users · policy */}
            <Route path="/admin" element={<RequireAuth><AdminPage /></RequireAuth>} />
            <Route path="/admin/:tab" element={<RequireAuth><AdminPage /></RequireAuth>} />
            <Route path="/profile" element={<RequireAuth><ProfilePage /></RequireAuth>} />
            <Route path="/drive" element={<RequireAuth><DrivePage /></RequireAuth>} />
            <Route path="/drive/trash" element={<RequireAuth><DrivePage key="trash" trash /></RequireAuth>} />
            <Route path="/drive/:folderId" element={<RequireAuth><DrivePage /></RequireAuth>} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
      </div>
      {shell && <Toasts />}
      {/* 메인(메신저)에서는 채팅이 가운데에 있으니 팝업을 띄우지 않는다 */}
      {!messenger && !locked && <ChatWidget />}
      </ProfileCardProvider>
    </DemoProvider>
  );
}
