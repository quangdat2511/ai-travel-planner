import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AuthProvider } from './auth/AuthProvider.js';
import { Layout } from './components/Layout.js';
import { AuthAndProfilePage } from './pages/AuthAndProfilePage.js';
import { CompanionsPage } from './pages/CompanionsPage.js';
import { GroupsPage } from './pages/GroupsPage.js';
import { HomePage } from './pages/HomePage.js';
import { JoinInvitePage } from './pages/JoinInvitePage.js';
import { MyPlacesPage } from './pages/MyPlacesPage.js';
import { OpsPage } from './pages/OpsPage.js';
import { ForgotPasswordPage, ResetPasswordPage } from './pages/PasswordRecoveryPage.js';
import { PlaceDetailPage } from './pages/PlaceDetailPage.js';
import { PlansPage } from './pages/PlansPage.js';
import { PostsPage } from './pages/PostsPage.js';
import { SearchPage } from './pages/SearchPage.js';

function currentPathname(): string {
  return typeof window === 'undefined' ? '/' : window.location.pathname;
}

export function App() {
  const [{ pathname, keepSearch }, setRoute] = useState(() => {
    const path = currentPathname();
    return { pathname: path, keepSearch: path === '/search' };
  });
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const searchScroll = useRef(0);
  const previousPath = useRef(pathname);

  const updateRoute = useCallback((nextPath: string) => {
    setRoute((previous) => ({
      pathname: nextPath,
      keepSearch:
        nextPath === '/search' || (nextPath.startsWith('/places/') && previous.keepSearch),
    }));
  }, []);

  useEffect(() => {
    const onPopState = () => {
      updateRoute(currentPathname());
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
    };
  }, [updateRoute]);

  useLayoutEffect(() => {
    if (pathname === previousPath.current) return;
    document.getElementById('main-content')?.focus({ preventScroll: true });
    const scroller = document.scrollingElement ?? document.documentElement;
    scroller.scrollTop =
      pathname === '/search' && previousPath.current.startsWith('/places/')
        ? searchScroll.current
        : 0;
    if (pathname !== '/search' && !pathname.startsWith('/places/')) searchScroll.current = 0;
    previousPath.current = pathname;
  }, [pathname]);

  const navigate = useCallback(
    (nextPath: string) => {
      if (window.location.pathname === nextPath) return;
      if (window.location.pathname === '/search' && nextPath.startsWith('/places/')) {
        searchScroll.current = window.scrollY;
      }
      window.history.pushState(null, '', nextPath);
      updateRoute(nextPath);
    },
    [updateRoute],
  );

  function renderRoute() {
    if (pathname === '/search') return null;

    if (pathname.startsWith('/places/')) {
      const placeId = decodeURIComponent(pathname.slice('/places/'.length));
      return (
        <PlaceDetailPage
          placeId={placeId}
          onBack={() => {
            if (keepSearch) window.history.back();
            else navigate('/search');
          }}
          onGoToAuth={() => {
            navigate('/account');
          }}
        />
      );
    }

    if (pathname === '/my-places') {
      return (
        <MyPlacesPage
          onGoToAuth={() => {
            navigate('/account');
          }}
          onOpenPlace={(placeId) => {
            navigate(`/places/${encodeURIComponent(placeId)}`);
          }}
          onExplore={() => {
            navigate('/search');
          }}
        />
      );
    }

    if (pathname === '/groups') {
      return (
        <GroupsPage
          initialGroupId={selectedGroupId}
          onGoToAuth={() => {
            navigate('/account');
          }}
          onPlanGroup={(groupId) => {
            setSelectedGroupId(groupId);
            navigate('/plans');
          }}
        />
      );
    }

    if (pathname === '/plans') {
      return (
        <PlansPage
          initialGroupId={selectedGroupId}
          onGoToAuth={() => {
            navigate('/account');
          }}
          onGoToGroups={() => {
            navigate('/groups');
          }}
        />
      );
    }

    if (pathname.startsWith('/join/')) {
      const token = decodeURIComponent(pathname.slice('/join/'.length));
      return (
        <JoinInvitePage
          token={token}
          onJoined={(groupId) => {
            setSelectedGroupId(groupId);
            navigate('/groups');
          }}
        />
      );
    }

    if (pathname === '/ops') return <OpsPage />;

    if (pathname === '/companions') {
      return (
        <CompanionsPage
          onGoToAuth={() => {
            navigate('/account');
          }}
        />
      );
    }

    if (pathname === '/posts') {
      return (
        <PostsPage
          onGoToAuth={() => {
            navigate('/account');
          }}
          onOpenPlace={(placeId) => {
            navigate(`/places/${encodeURIComponent(placeId)}`);
          }}
        />
      );
    }

    if (pathname === '/account') {
      return (
        <AuthAndProfilePage
          onForgotPassword={() => {
            navigate('/forgot-password');
          }}
        />
      );
    }

    if (pathname === '/forgot-password') {
      return (
        <ForgotPasswordPage
          onBack={() => {
            navigate('/account');
          }}
        />
      );
    }

    if (pathname === '/reset-password') {
      return (
        <ResetPasswordPage
          onBack={() => {
            navigate('/account');
          }}
          onRequestLink={() => {
            navigate('/forgot-password');
          }}
        />
      );
    }

    return <HomePage onNavigate={navigate} />;
  }

  return (
    <AuthProvider>
      <Layout currentPath={pathname} onNavigate={navigate}>
        {keepSearch && (
          <div hidden={pathname !== '/search'}>
            <SearchPage
              onSelectPlace={(placeId) => {
                navigate(`/places/${encodeURIComponent(placeId)}`);
              }}
            />
          </div>
        )}
        {renderRoute()}
      </Layout>
    </AuthProvider>
  );
}
