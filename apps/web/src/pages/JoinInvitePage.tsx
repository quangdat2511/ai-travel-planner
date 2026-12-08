import { useState } from 'react';
import { acceptInvite } from '../api/groups.js';
import { useAuth } from '../auth/useAuth.js';
import { ProblemBanner } from '../components/ProblemBanner.js';
import { AuthAndProfilePage } from './AuthAndProfilePage.js';

export interface JoinInvitePageProps {
  token: string;
  onJoined: (groupId: string) => void;
}

export function JoinInvitePage({ token, onJoined }: JoinInvitePageProps) {
  const { status } = useAuth();
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function handleAccept() {
    setError(null);
    setJoining(true);
    try {
      const group = await acceptInvite(token);
      onJoined(group.id);
    } catch (err) {
      setError(err);
    } finally {
      setJoining(false);
    }
  }

  if (status !== 'authenticated') {
    return (
      <section className="page-section" aria-labelledby="join-heading">
        <h1 id="join-heading">Tham gia nhóm qua lời mời</h1>
        <div className="card">
          <p>Hãy đăng nhập hoặc tạo tài khoản để chấp nhận lời mời tham gia nhóm.</p>
        </div>
        <AuthAndProfilePage />
      </section>
    );
  }

  return (
    <section className="page-section" aria-labelledby="join-heading">
      <h1 id="join-heading">Tham gia nhóm qua lời mời</h1>
      <ProblemBanner error={error} />
      <div className="card">
        <p>Bạn đã sẵn sàng tham gia nhóm từ liên kết mời này.</p>
        <button
          type="button"
          className="btn-primary"
          disabled={joining}
          onClick={() => {
            void handleAccept();
          }}
        >
          {joining ? 'Đang tham gia...' : 'Tham gia nhóm'}
        </button>
      </div>
    </section>
  );
}
