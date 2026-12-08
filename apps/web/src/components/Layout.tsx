import type { MouseEvent, ReactNode } from 'react';
import { useAuth } from '../auth/useAuth.js';
import { Footer } from './Footer.js';

export interface LayoutProps {
  children: ReactNode;
  currentPath?: string;
  onNavigate?: (path: string) => void;
}

export function Layout({ children, currentPath = '/', onNavigate }: LayoutProps) {
  const { status, session, signOut } = useAuth();

  function handleNavClick(event: MouseEvent<HTMLAnchorElement>, path: string) {
    if (onNavigate === undefined) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(path);
  }

  return (
    <div className="app-shell">
      <header className="site-header">
        <div className="container header-inner">
          <a
            href="/"
            className="brand"
            onClick={(event) => {
              handleNavClick(event, '/');
            }}
          >
            AI Travel Planner
          </a>
          <nav className="nav-links" aria-label="Điều hướng chính">
            <a
              href="/search"
              aria-current={
                currentPath.startsWith('/search') || currentPath.startsWith('/places/')
                  ? 'page'
                  : undefined
              }
              onClick={(event) => {
                handleNavClick(event, '/search');
              }}
            >
              Tìm địa điểm
            </a>
            <a
              href="/groups"
              aria-current={currentPath.startsWith('/groups') ? 'page' : undefined}
              onClick={(event) => {
                handleNavClick(event, '/groups');
              }}
            >
              Nhóm
            </a>
            <a
              href="/plans"
              aria-current={currentPath.startsWith('/plans') ? 'page' : undefined}
              onClick={(event) => {
                handleNavClick(event, '/plans');
              }}
            >
              Lập kế hoạch
            </a>
            <a
              href="/account"
              aria-current={currentPath === '/account' ? 'page' : undefined}
              onClick={(event) => {
                handleNavClick(event, '/account');
              }}
            >
              {status === 'authenticated' && session !== null
                ? `Hồ sơ (${session.displayName})`
                : 'Đăng nhập / Đăng ký'}
            </a>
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
