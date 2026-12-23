import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setAuthToken } from '../src/api/client.js';
import { AuthProvider } from '../src/auth/AuthProvider.js';
import { PostsPage } from '../src/pages/PostsPage.js';

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const TRAVELER = {
  id: 'u-an',
  email: 'an@example.test',
  displayName: 'An',
  role: 'traveler' as const,
  interests: ['history'],
  createdAt: '2026-12-05T14:00:00+07:00',
};

const BUSINESS = {
  id: 'u-biz',
  email: 'biz@example.test',
  displayName: 'Saigon Roastery',
  role: 'business' as const,
  interests: ['cafe'],
  createdAt: '2026-12-05T14:00:00+07:00',
};

const ADMIN = {
  id: 'u-admin',
  email: 'admin@example.test',
  displayName: 'Admin',
  role: 'admin' as const,
  interests: [],
  createdAt: '2026-12-05T14:00:00+07:00',
};

const SAMPLE_MOMENT = {
  id: 'post-1',
  kind: 'moment' as const,
  status: 'approved' as const,
  authorId: 'u-an',
  authorDisplayName: 'An',
  authorRole: 'traveler' as const,
  content: 'Cà phê sáng ở Quận 1',
  placeId: null,
  placeName: null,
  photoUrl: null,
  likeCount: 1,
  commentCount: 0,
  likedByMe: false,
  reviewedAt: null,
  rejectionReason: null,
  createdAt: '2026-12-23T19:00:00+07:00',
};

const PENDING_AD = {
  id: 'post-ad-1',
  kind: 'ad' as const,
  status: 'pending' as const,
  authorId: 'u-biz',
  authorDisplayName: 'Saigon Roastery',
  authorRole: 'business' as const,
  content: 'Giảm 20% cuối tuần này!',
  placeId: null,
  placeName: null,
  photoUrl: null,
  likeCount: 0,
  commentCount: 0,
  likedByMe: false,
  reviewedAt: null,
  rejectionReason: null,
  createdAt: '2026-12-23T19:05:00+07:00',
};

describe('Issue #84 web posts, business ads, likes and comments', () => {
  afterEach(() => {
    setAuthToken(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('lets a traveler publish a moment, like a post, and add a comment', async () => {
    setAuthToken('tok-an');
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';
      if (url.endsWith('/v1/me') && method === 'GET') {
        return Promise.resolve(jsonResponse(TRAVELER, 200));
      }
      if (url.endsWith('/v1/posts') && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [SAMPLE_MOMENT] }, 200));
      }
      if (url.endsWith('/v1/posts') && method === 'POST') {
        return Promise.resolve(
          jsonResponse(
            {
              ...SAMPLE_MOMENT,
              id: 'post-2',
              content: 'Chiều hoàng hôn bên sông Sài Gòn',
              likeCount: 0,
            },
            201,
          ),
        );
      }
      if (url.endsWith('/v1/posts/post-1/like') && method === 'PUT') {
        return Promise.resolve(
          jsonResponse({ postId: 'post-1', likedByMe: true, likeCount: 2 }, 200),
        );
      }
      if (url.endsWith('/v1/posts/post-1/comments') && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [] }, 200));
      }
      if (url.endsWith('/v1/posts/post-1/comments') && method === 'POST') {
        return Promise.resolve(
          jsonResponse(
            {
              id: 'cmt-1',
              postId: 'post-1',
              authorId: 'u-an',
              authorDisplayName: 'An',
              authorRole: 'traveler',
              content: 'Quán rất đẹp!',
              createdAt: '2026-12-23T19:10:00+07:00',
            },
            201,
          ),
        );
      }
      return Promise.reject(new Error(`Unexpected ${method} ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider loadSession={() => Promise.resolve(TRAVELER)}>
        <PostsPage />
      </AuthProvider>,
    );

    await screen.findByText('Cà phê sáng ở Quận 1');

    // Create a new moment
    fireEvent.change(screen.getByLabelText('Nội dung'), {
      target: { value: 'Chiều hoàng hôn bên sông Sài Gòn' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng khoảnh khắc' }));
    await screen.findByText('Chiều hoàng hôn bên sông Sài Gòn');

    // Like post-1
    fireEvent.click(screen.getByRole('button', { name: 'Thích (1)' }));
    await screen.findByRole('button', { name: 'Đã thích (2)' });

    // Open comments and add a comment on post-1
    const commentButtons = screen.getAllByRole('button', { name: 'Bình luận (0)' });
    const post1CommentButton = commentButtons[1];
    if (post1CommentButton === undefined) throw new Error('Expected comment button for post-1');
    fireEvent.click(post1CommentButton);
    const commentInput = await screen.findByLabelText('Viết bình luận');
    fireEvent.change(commentInput, { target: { value: 'Quán rất đẹp!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    await screen.findByText('Quán rất đẹp!');
  });

  it('lets a business account submit an ad that starts pending', async () => {
    setAuthToken('tok-biz');
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';
      if (url.endsWith('/v1/me') && method === 'GET') {
        return Promise.resolve(jsonResponse(BUSINESS, 200));
      }
      if (url.endsWith('/v1/posts') && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [] }, 200));
      }
      if (url.endsWith('/v1/posts') && method === 'POST') {
        return Promise.resolve(jsonResponse(PENDING_AD, 201));
      }
      return Promise.reject(new Error(`Unexpected ${method} ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider loadSession={() => Promise.resolve(BUSINESS)}>
        <PostsPage />
      </AuthProvider>,
    );

    const adRadio = await screen.findByLabelText(/Quảng cáo doanh nghiệp/);
    fireEvent.click(adRadio);
    fireEvent.change(screen.getByLabelText('Nội dung'), {
      target: { value: 'Giảm 20% cuối tuần này!' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi quảng cáo chờ duyệt' }));

    await screen.findByText(/đang chờ admin duyệt/);
  });

  it('lets an admin view pending ads and approve one', async () => {
    setAuthToken('tok-admin');
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';
      if (url.endsWith('/v1/me') && method === 'GET') {
        return Promise.resolve(jsonResponse(ADMIN, 200));
      }
      if (url.endsWith('/v1/posts') && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [] }, 200));
      }
      if (url.endsWith('/v1/posts?status=pending') && method === 'GET') {
        return Promise.resolve(jsonResponse({ items: [PENDING_AD] }, 200));
      }
      if (url.endsWith('/v1/posts/post-ad-1/approve') && method === 'POST') {
        return Promise.resolve(
          jsonResponse(
            { ...PENDING_AD, status: 'approved', reviewedAt: '2026-12-23T19:15:00+07:00' },
            200,
          ),
        );
      }
      return Promise.reject(new Error(`Unexpected ${method} ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider loadSession={() => Promise.resolve(ADMIN)}>
        <PostsPage />
      </AuthProvider>,
    );

    const pendingTab = await screen.findByRole('tab', { name: 'Chờ duyệt' });
    fireEvent.click(pendingTab);
    await screen.findByText('Giảm 20% cuối tuần này!');

    fireEvent.click(screen.getByRole('button', { name: 'Duyệt bài' }));
    await waitFor(() => {
      expect(screen.queryByText('Giảm 20% cuối tuần này!')).toBeNull();
    });
    await screen.findByText(/Đã duyệt bài quảng cáo/);
  });
});
