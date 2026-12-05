import type { ReactNode } from 'react';
import { useAuth } from '../auth/useAuth.js';
import { Footer } from './Footer.js';

export interface LayoutProps {
  children: ReactNode;
}

export function Layout({ children }: LayoutProps) {
  const { status, session, signOut } = useAuth();

  return (
    <div className="app-shell">
      <header className="site-header">
        <div className="container header-inner">
          <a href="/" className="brand">
            AI Travel Planner
          </a>
          <nav className="nav-links" aria-label="Điều hướng chính">
            <a href="#search">Tìm địa điểm</a>
            <a href="#groups">Nhóm</a>
            <a href="#planner">Lịch trình cuối tuần</a>
          </nav>
          <div className="auth-status">
            {status === 'loading' && <span>Đang kiểm tra phiên...</span>}
            {status === 'anonymous' && <span>Chưa đăng nhập</span>}
            {status === 'authenticated' && session !== null && (
              <>
                <span>Đã đăng nhập ({session.role})</span>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    void signOut();
                  }}
                >
                  Đăng xuất
                </button>
              </>
            )}
          </div>
        </div>
      </header>
      <main className="container main-content">{children}</main>
      <Footer />
    </div>
  );
}
