import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/useAuth.js';
import Logo from '../components/common/Logo.jsx';
import { FloatField, FormError, PasswordInput } from '../components/auth/AuthFields.jsx';

export default function LoginPage() {
  const { user, login, logoutNotice } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [form, setForm] = useState({ username: '', password: '' });
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const goTo = location.state?.from ?? '/';
  if (user) return <Navigate to={goTo} replace />;

  const onChange = (e) => setForm((prev) => ({ ...prev, [e.target.name]: e.target.value }));

  const onSubmit = async (e) => {
    e.preventDefault();
    setError('');
    // 빈 칸이면 브라우저 기본 말풍선 대신 우리 안내로 (회원가입과 같게, form noValidate) — 2026-12-09 점검
    if (!form.username.trim() || !form.password) {
      setError(!form.username.trim() ? '아이디를 넣어 주세요.' : '비밀번호를 넣어 주세요.');
      e.currentTarget.querySelector(!form.username.trim() ? '#login-username' : '#login-password')?.focus();
      return;
    }
    setSubmitting(true);
    try {
      // 임시 비밀번호로 들어온 사람은 RequireAuth 가 비밀번호 바꾸기 화면(/password)으로 보낸다
      await login(form.username.trim(), form.password);
      navigate(goTo, { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="page auth-page">
      {/* 로그인 화면은 "로그인" 글자 없이 TAVO 로고(아이콘 + 이름)만 (2026-12-07). 화면 읽기 프로그램에는 "TAVO 로그인" */}
      <h1 className="auth-brand" aria-label="TAVO 로그인">
        <Logo size={44} className="auth-logo" />
      </h1>
      <form className="auth-form" onSubmit={onSubmit} noValidate>
        {/* 1시간 동안 동작이 없어서 로그아웃됐을 때 안내 (AuthContext, 2026-12-11). 다시 로그인하면 사라짐 */}
        {logoutNotice && (
          <p className="auth-notice" role="status">
            {logoutNotice}
          </p>
        )}
        {/* "아이디"·"비밀번호"는 칸 안에 있다가 누르거나 글자를 넣으면 테두리 위로 올라감 (FloatField, 2026-12-09).
            처음 화면에서 "아이디"가 칸 안에 보이도록 자동 커서(autoFocus)는 뺐다 — 있으면 들어오자마자 이름표가 올라가 버림 */}
        <FloatField id="login-username" label="아이디" filled={Boolean(form.username)}>
          <input id="login-username" name="username" value={form.username} onChange={onChange} autoComplete="username" autoCapitalize="none" spellCheck={false} required />
        </FloatField>
        <FloatField id="login-password" label="비밀번호" filled={Boolean(form.password)}>
          <PasswordInput id="login-password" name="password" value={form.password} onChange={onChange} autoComplete="current-password" required />
        </FloatField>
        <FormError>{error}</FormError>
        <button type="submit" className="auth-submit" disabled={submitting}>{submitting ? '로그인 중…' : '로그인'}</button>
        {/* 아이디·비밀번호 찾기 (2026-12-09). 메일 발송이 없어서 비밀번호는 관리자가 임시 비밀번호를 만들어 준다 */}
        <p className="auth-find">
          <Link to="/find?tab=id">아이디 찾기</Link>
          <span className="auth-find-sep" aria-hidden="true">|</span>
          <Link to="/find?tab=password">비밀번호 찾기</Link>
        </p>
      </form>
      <p className="auth-switch">
        계정이 없으신가요? <Link to="/signup" className="auth-switch-link">회원가입</Link>
      </p>
    </main>
  );
}
