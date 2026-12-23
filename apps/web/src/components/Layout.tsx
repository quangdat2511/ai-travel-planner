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
      <a href="#main-content" className="skip-link">
        Đến nội dung chính
      </a>
      <header className="site-header">
        <div className="container header-inner">
          <a
            href="/"
            className="brand"
            onClick={(event) => {
              handleNavClick(event, '/');
            }}
          >
            <span className="brand-mark" aria-hidden="true" />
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
              href="/my-places"
              aria-current={currentPath.startsWith('/my-places') ? 'page' : undefined}
              onClick={(event) => {
                handleNavClick(event, '/my-places');
              }}
            >
              Địa điểm của bạn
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
              href="/companions"
              aria-current={currentPath.startsWith('/companions') ? 'page' : undefined}
              onClick={(event) => {
                handleNavClick(event, '/companions');
              }}
            >
              Bạn đồng hành
            </a>
            <a
              href="/posts"
              aria-current={currentPath.startsWith('/posts') ? 'page' : undefined}
              onClick={(event) => {
                handleNavClick(event, '/posts');
              }}
            >
              Bài đăng
            </a>
            {session?.role === 'admin' && (
              <a
                href="/ops"
                aria-current={currentPath.startsWith('/ops') ? 'page' : undefined}
                onClick={(event) => {
                  handleNavClick(event, '/ops');
                }}
              >
                Vận hành
              </a>
            )}
          </nav>
          <div className="auth-status">
            <a
              href="/account"
              className="btn-secondary account-link"
              aria-current={currentPath === '/account' ? 'page' : undefined}
              onClick={(event) => {
                handleNavClick(event, '/account');
              }}
            >
              {status === 'authenticated' && session !== null
                ? `Hồ sơ (${session.displayName})`
                : 'Đăng nhập'}
            </a>
            {status === 'loading' && <span className="sr-only">Đang kiểm tra phiên...</span>}
            {status === 'anonymous' && <span className="sr-only">Chưa đăng nhập</span>}
            {status === 'authenticated' && session !== null && (
              <>
                <span className="sr-only">Đã đăng nhập ({session.role})</span>
                <button
                  type="button"
                  className="btn-quiet"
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
      <main id="main-content" className="container main-content" tabIndex={-1}>
        {children}
      </main>
      <Footer />
    </div>
  );
}
