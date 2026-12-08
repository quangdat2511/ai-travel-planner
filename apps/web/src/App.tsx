import { useCallback, useEffect, useState } from 'react';
import { AuthProvider } from './auth/AuthProvider.js';
import { Layout } from './components/Layout.js';
import { AuthAndProfilePage } from './pages/AuthAndProfilePage.js';
import { GroupsPage } from './pages/GroupsPage.js';
import { HomePage } from './pages/HomePage.js';
import { JoinInvitePage } from './pages/JoinInvitePage.js';
import { PlaceDetailPage } from './pages/PlaceDetailPage.js';
import { PlansPage } from './pages/PlansPage.js';
import { SearchPage } from './pages/SearchPage.js';

function currentPathname(): string {
  return typeof window === 'undefined' ? '/' : window.location.pathname;
}

export function App() {
  const [pathname, setPathname] = useState<string>(currentPathname);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);

  useEffect(() => {
    const onPopState = () => {
      setPathname(currentPathname());
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
    };
  }, []);

  const navigate = useCallback((nextPath: string) => {
    if (typeof window !== 'undefined' && window.location.pathname !== nextPath) {
      window.history.pushState(null, '', nextPath);
    }
    setPathname(nextPath);
  }, []);

  function renderRoute() {
    if (pathname === '/search') {
      return (
        <SearchPage
          onSelectPlace={(placeId) => {
            navigate(`/places/${encodeURIComponent(placeId)}`);
          }}
        />
      );
    }

    if (pathname.startsWith('/places/')) {
      const placeId = decodeURIComponent(pathname.slice('/places/'.length));
      return (
        <PlaceDetailPage
          placeId={placeId}
          onBack={() => {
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

    if (pathname === '/account') {
      return <AuthAndProfilePage />;
    }

    return <HomePage onNavigate={navigate} />;
  }

  return (
    <AuthProvider>
      <Layout currentPath={pathname} onNavigate={navigate}>
        {renderRoute()}
      </Layout>
    </AuthProvider>
  );
}
