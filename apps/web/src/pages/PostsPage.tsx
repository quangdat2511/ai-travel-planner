import { type SubmitEvent, useEffect, useState } from 'react';
import {
  approvePost,
  createPost,
  createPostComment,
  deletePost,
  likePost,
  listPostComments,
  listPosts,
  type ListPostsParams,
  type PostComment,
  type PostItem,
  type PostKind,
  rejectPost,
  unlikePost,
} from '../api/posts.js';
import { describeApiError } from '../api/problem.js';
import { useAuth } from '../auth/useAuth.js';

export interface PostsPageProps {
  onGoToAuth?: () => void;
  onOpenPlace?: (placeId: string) => void;
}

type FeedTab = 'all' | 'moment' | 'ad' | 'mine' | 'pending' | 'rejected';

const CITY_TIME = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function formatCityTime(iso: string): string {
  return `${CITY_TIME.format(new Date(iso))} (UTC+7)`;
}

function statusLabel(status: PostItem['status']): string {
  if (status === 'pending') return 'Chờ admin duyệt';
  if (status === 'rejected') return 'Đã từ chối';
  return 'Đã duyệt';
}

function roleLabel(role: PostItem['authorRole']): string {
  if (role === 'business') return 'Doanh nghiệp';
  if (role === 'admin') return 'Quản trị viên';
  return 'Thành viên';
}

export function PostsPage({ onGoToAuth, onOpenPlace }: PostsPageProps) {
  const { status: authStatus, session } = useAuth();
  const [tab, setTab] = useState<FeedTab>('all');
  const [posts, setPosts] = useState<PostItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Composer state
  const [kind, setKind] = useState<PostKind>('moment');
  const [content, setContent] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Per-post comments and moderation state
  const [openComments, setOpenComments] = useState<Record<string, boolean>>({});
  const [commentsByPost, setCommentsByPost] = useState<Record<string, PostComment[]>>({});
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [rejectDrafts, setRejectDrafts] = useState<Record<string, string>>({});
  const [busyPostId, setBusyPostId] = useState<string | null>(null);

  const isBusiness = session?.role === 'business';
  const isAdmin = session?.role === 'admin';
  const effectiveKind: PostKind = isBusiness ? kind : 'moment';

  // The API refuses these lists without the session that they need. Leave the tab during the render,
  // so no request goes out and no private post stays on the screen.
  const tabNeedsMore =
    (tab === 'mine' && session === null) || ((tab === 'pending' || tab === 'rejected') && !isAdmin);
  if (tabNeedsMore) {
    setTab('all');
    setPosts([]);
    setLoading(true);
  }

  useEffect(() => {
    const controller = new AbortController();
    const params: ListPostsParams = {};
    if (tab === 'moment') params.kind = 'moment';
    else if (tab === 'ad') params.kind = 'ad';
    else if (tab === 'mine') params.mine = true;
    else if (tab === 'pending') params.status = 'pending';
    else if (tab === 'rejected') params.status = 'rejected';

    listPosts(params, controller.signal)
      .then((response) => {
        setPosts(response.items);
        setError(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(describeApiError(err).detail);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [tab, session?.id]);

  async function handleCreatePost(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = content.trim();
    if (trimmed === '') {
      setError('Hãy nhập nội dung bài đăng.');
      return;
    }
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const created = await createPost({
        kind: effectiveKind,
        content: trimmed,
        photoUrl: photoUrl.trim() === '' ? null : photoUrl.trim(),
      });
      setContent('');
      setPhotoUrl('');
      if (created.kind === 'ad') {
        setNotice(
          'Bài quảng cáo đã được gửi và đang chờ admin duyệt trước khi hiển thị công khai.',
        );
        if (tab === 'mine' || tab === 'pending') {
          setPosts((prev) => [created, ...prev]);
        }
      } else {
        setNotice('Đã đăng khoảnh khắc mới.');
        if (tab === 'all' || tab === 'moment' || tab === 'mine') {
          setPosts((prev) => [created, ...prev]);
        }
      }
    } catch (err) {
      setError(describeApiError(err).detail);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleLike(post: PostItem) {
    if (session === null) {
      onGoToAuth?.();
      return;
    }
    setBusyPostId(post.id);
    setError(null);
    try {
      const result = post.likedByMe ? await unlikePost(post.id) : await likePost(post.id);
      setPosts((prev) =>
        prev.map((item) =>
          item.id === post.id
            ? { ...item, likedByMe: result.likedByMe, likeCount: result.likeCount }
            : item,
        ),
      );
    } catch (err) {
      setError(describeApiError(err).detail);
    } finally {
      setBusyPostId(null);
    }
  }

  async function handleToggleComments(postId: string) {
    const nextOpen = !openComments[postId];
    setOpenComments((prev) => ({ ...prev, [postId]: nextOpen }));
    if (nextOpen && commentsByPost[postId] === undefined) {
      try {
        const res = await listPostComments(postId);
        setCommentsByPost((prev) => ({ ...prev, [postId]: res.items }));
      } catch (err) {
        setError(describeApiError(err).detail);
      }
    }
  }

  async function handleAddComment(event: SubmitEvent<HTMLFormElement>, postId: string) {
    event.preventDefault();
    const draft = (commentDrafts[postId] ?? '').trim();
    if (draft === '') return;
    setBusyPostId(postId);
    setError(null);
    try {
      const created = await createPostComment(postId, draft);
      setCommentsByPost((prev) => ({
        ...prev,
        [postId]: [...(prev[postId] ?? []), created],
      }));
      setCommentDrafts((prev) => ({ ...prev, [postId]: '' }));
      setPosts((prev) =>
        prev.map((item) =>
          item.id === postId ? { ...item, commentCount: item.commentCount + 1 } : item,
        ),
      );
    } catch (err) {
      setError(describeApiError(err).detail);
    } finally {
      setBusyPostId(null);
    }
  }

  async function handleApprove(postId: string) {
    setBusyPostId(postId);
    setError(null);
    setNotice(null);
    try {
      const updated = await approvePost(postId);
      setNotice('Đã duyệt bài quảng cáo. Bài đã hiển thị trên bảng tin công khai.');
      setPosts((prev) =>
        tab === 'pending' || tab === 'rejected'
          ? prev.filter((item) => item.id !== postId)
          : prev.map((item) => (item.id === postId ? updated : item)),
      );
    } catch (err) {
      setError(describeApiError(err).detail);
    } finally {
      setBusyPostId(null);
    }
  }

  async function handleReject(postId: string) {
    setBusyPostId(postId);
    setError(null);
    setNotice(null);
    try {
      const reason = (rejectDrafts[postId] ?? '').trim();
      const updated = await rejectPost(postId, reason === '' ? null : reason);
      setNotice('Đã từ chối bài quảng cáo.');
      setRejectDrafts((prev) => ({ ...prev, [postId]: '' }));
      setPosts((prev) =>
        tab === 'pending' || tab === 'all' || tab === 'ad'
          ? prev.filter((item) => item.id !== postId)
          : prev.map((item) => (item.id === postId ? updated : item)),
      );
    } catch (err) {
      setError(describeApiError(err).detail);
    } finally {
      setBusyPostId(null);
    }
  }

  async function handleDelete(postId: string) {
    setBusyPostId(postId);
    setError(null);
    try {
      await deletePost(postId);
      setPosts((prev) => prev.filter((item) => item.id !== postId));
    } catch (err) {
      setError(describeApiError(err).detail);
    } finally {
      setBusyPostId(null);
    }
  }

  const tabs: { id: FeedTab; label: string }[] = [
    { id: 'all', label: 'Tất cả' },
    { id: 'moment', label: 'Khoảnh khắc' },
    { id: 'ad', label: 'Quảng cáo' },
    ...(session !== null ? [{ id: 'mine' as const, label: 'Bài của tôi' }] : []),
    ...(isAdmin
      ? [
          { id: 'pending' as const, label: 'Chờ duyệt' },
          { id: 'rejected' as const, label: 'Đã từ chối' },
        ]
      : []),
  ];

  return (
    <section className="posts-page" aria-labelledby="posts-heading">
      <div className="page-header">
        <div>
          <h1 id="posts-heading">Bài đăng &amp; Khoảnh khắc</h1>
          <p className="muted">
            Chia sẻ khoảnh khắc chuyến đi, tương tác bằng thích và bình luận. Bài quảng cáo của
            doanh nghiệp chỉ hiển thị sau khi quản trị viên duyệt và không bao giờ đi vào trợ lý lập
            kế hoạch.
          </p>
        </div>
      </div>

      {authStatus === 'authenticated' && session !== null ? (
        <form
          className="card post-composer"
          onSubmit={(event) => {
            void handleCreatePost(event);
          }}
        >
          <h2>{isBusiness ? 'Tạo bài đăng mới' : 'Chia sẻ khoảnh khắc'}</h2>
          {isBusiness && (
            <div className="post-kind-picker" role="radiogroup" aria-label="Loại bài đăng">
              <label>
                <input
                  type="radio"
                  name="post-kind"
                  value="moment"
                  checked={kind === 'moment'}
                  onChange={() => {
                    setKind('moment');
                  }}
                />{' '}
                Khoảnh khắc (hiển thị ngay)
              </label>
              <label>
                <input
                  type="radio"
                  name="post-kind"
                  value="ad"
                  checked={kind === 'ad'}
                  onChange={() => {
                    setKind('ad');
                  }}
                />{' '}
                Quảng cáo doanh nghiệp (cần admin duyệt)
              </label>
            </div>
          )}
          <label className="field">
            <span>Nội dung</span>
            <textarea
              rows={3}
              maxLength={2000}
              placeholder={
                effectiveKind === 'ad'
                  ? 'Giới thiệu ưu đãi, sự kiện hoặc địa điểm của doanh nghiệp...'
                  : 'Chia sẻ trải nghiệm hoặc khoảnh khắc đáng nhớ tại TP.HCM...'
              }
              value={content}
              onChange={(event) => {
                setContent(event.target.value);
              }}
            />
          </label>
          <label className="field">
            <span>Đường dẫn ảnh HTTPS (không bắt buộc)</span>
            <input
              type="url"
              placeholder="https://..."
              value={photoUrl}
              onChange={(event) => {
                setPhotoUrl(event.target.value);
              }}
            />
          </label>
          <div className="form-actions">
            <button type="submit" className="btn-primary" disabled={submitting}>
              {submitting
                ? 'Đang gửi...'
                : effectiveKind === 'ad'
                  ? 'Gửi quảng cáo chờ duyệt'
                  : 'Đăng khoảnh khắc'}
            </button>
          </div>
        </form>
      ) : (
        <div className="card">
          <p>
            Đăng nhập để chia sẻ khoảnh khắc, thích hoặc bình luận bài đăng.{' '}
            {onGoToAuth !== undefined && (
              <button type="button" className="btn-secondary" onClick={onGoToAuth}>
                Đăng nhập
              </button>
            )}
          </p>
        </div>
      )}

      {notice !== null && (
        <div className="banner banner-info" role="status">
          {notice}
        </div>
      )}
      {error !== null && (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      )}

      <div className="plan-tabs" role="tablist" aria-label="Bộ lọc bài đăng">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            className="tab-btn"
            aria-selected={tab === item.id}
            onClick={() => {
              if (tab !== item.id) {
                setLoading(true);
                setTab(item.id);
              }
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      {loading ? (
        <p>Đang tải bài đăng...</p>
      ) : posts.length === 0 ? (
        <div className="card">
          <p className="muted">Chưa có bài đăng nào trong mục này.</p>
        </div>
      ) : (
        <div className="posts-list">
          {posts.map((post) => {
            const canDelete =
              session !== null && (session.id === post.authorId || session.role === 'admin');
            const isCommentsOpen = openComments[post.id] === true;
            const comments = commentsByPost[post.id] ?? [];
            const busy = busyPostId === post.id;

            return (
              <article key={post.id} className="card post-card">
                <header className="post-card-header">
                  <div>
                    <strong>{post.authorDisplayName}</strong>{' '}
                    <span className="pill">{roleLabel(post.authorRole)}</span>{' '}
                    {post.kind === 'ad' && <span className="pill pill-ad">Quảng cáo</span>}{' '}
                    {post.status !== 'approved' && (
                      <span className={`pill pill-status-${post.status}`}>
                        {statusLabel(post.status)}
                      </span>
                    )}
                    <div className="muted post-meta">{formatCityTime(post.createdAt)}</div>
                  </div>
                  {canDelete && (
                    <button
                      type="button"
                      className="btn-quiet"
                      disabled={busy}
                      onClick={() => {
                        void handleDelete(post.id);
                      }}
                    >
                      Xoá
                    </button>
                  )}
                </header>

                <p className="post-content">{post.content}</p>

                {post.placeId !== null && (
                  <p className="post-place">
                    Địa điểm:{' '}
                    {onOpenPlace !== undefined ? (
                      <button
                        type="button"
                        className="btn-link"
                        onClick={() => {
                          if (post.placeId !== null) onOpenPlace(post.placeId);
                        }}
                      >
                        {post.placeName ?? post.placeId}
                      </button>
                    ) : (
                      <span>{post.placeName ?? post.placeId}</span>
                    )}
                  </p>
                )}

                {post.photoUrl !== null && (
                  <figure className="post-photo">
                    <img src={post.photoUrl} alt={`Ảnh bài đăng của ${post.authorDisplayName}`} />
                  </figure>
                )}

                {post.status === 'rejected' && post.rejectionReason !== null && (
                  <p className="muted">Lý do từ chối: {post.rejectionReason}</p>
                )}

                {isAdmin && post.kind === 'ad' && post.status !== 'approved' && (
                  <div className="post-moderation">
                    <input
                      type="text"
                      placeholder="Lý do từ chối (không bắt buộc)"
                      value={rejectDrafts[post.id] ?? ''}
                      onChange={(event) => {
                        setRejectDrafts((prev) => ({ ...prev, [post.id]: event.target.value }));
                      }}
                    />
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={busy}
                      onClick={() => {
                        void handleApprove(post.id);
                      }}
                    >
                      Duyệt bài
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={busy}
                      onClick={() => {
                        void handleReject(post.id);
                      }}
                    >
                      Từ chối
                    </button>
                  </div>
                )}

                {post.status === 'approved' && (
                  <div className="post-actions">
                    <button
                      type="button"
                      className={post.likedByMe ? 'btn-primary' : 'btn-secondary'}
                      aria-pressed={post.likedByMe}
                      disabled={busy}
                      onClick={() => {
                        void handleToggleLike(post);
                      }}
                    >
                      {post.likedByMe ? 'Đã thích' : 'Thích'} ({post.likeCount})
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      aria-expanded={isCommentsOpen}
                      onClick={() => {
                        void handleToggleComments(post.id);
                      }}
                    >
                      Bình luận ({post.commentCount})
                    </button>
                  </div>
                )}

                {post.status === 'approved' && isCommentsOpen && (
                  <div className="post-comments">
                    {comments.length === 0 ? (
                      <p className="muted">Chưa có bình luận nào.</p>
                    ) : (
                      <ul className="comment-list">
                        {comments.map((comment) => (
                          <li key={comment.id} className="comment-item">
                            <strong>{comment.authorDisplayName}</strong>{' '}
                            <span className="muted">{formatCityTime(comment.createdAt)}</span>
                            <p>{comment.content}</p>
                          </li>
                        ))}
                      </ul>
                    )}
                    {session !== null && (
                      <form
                        className="comment-form"
                        onSubmit={(event) => {
                          void handleAddComment(event, post.id);
                        }}
                      >
                        <input
                          type="text"
                          maxLength={1000}
                          placeholder="Viết bình luận..."
                          aria-label="Viết bình luận"
                          value={commentDrafts[post.id] ?? ''}
                          onChange={(event) => {
                            setCommentDrafts((prev) => ({
                              ...prev,
                              [post.id]: event.target.value,
                            }));
                          }}
                        />
                        <button type="submit" className="btn-secondary" disabled={busy}>
                          Gửi
                        </button>
                      </form>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
