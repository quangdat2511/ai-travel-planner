export interface HomePageProps {
  onNavigate?: (path: string) => void;
}

export function HomePage({ onNavigate }: HomePageProps) {
  function go(path: string) {
    onNavigate?.(path);
  }

  return (
    <div className="home-page">
      <section className="hero">
        <h1>Lập kế hoạch cuối tuần tại TP. Hồ Chí Minh</h1>
        <p>
          Tìm địa điểm đã kiểm chứng, lập nhóm cùng bạn bè và tạo lịch trình kèm dự toán chi tiêu
          minh bạch theo ngân sách từng thành viên.
        </p>
      </section>

      <section className="feature-grid" aria-label="Các phân hệ chính">
        <article id="search" className="feature-card">
          <h2>Tìm kiếm địa điểm</h2>
          <p>
            Lọc quán ăn, cà phê, bảo tàng, công viên theo quận, khung giờ mở cửa và mức chi tiêu.
          </p>
          {onNavigate !== undefined && (
            <div className="card-cta">
              <a
                href="/search"
                className="btn-secondary"
                onClick={(event) => {
                  event.preventDefault();
                  go('/search');
                }}
              >
                Mở trang tìm kiếm
              </a>
            </div>
          )}
        </article>
        <article id="groups" className="feature-card">
          <h2>Nhóm đi cùng</h2>
          <p>
            Chia sẻ danh sách địa điểm muốn đi, tránh trùng quán đã ghé và giữ riêng tư thông tin cá
            nhân.
          </p>
          {onNavigate !== undefined && (
            <div className="card-cta">
              <a
                href="/groups"
                className="btn-secondary"
                onClick={(event) => {
                  event.preventDefault();
                  go('/groups');
                }}
              >
                Quản lý nhóm
              </a>
            </div>
          )}
        </article>
        <article id="planner" className="feature-card">
          <h2>Hồ sơ &amp; Sở thích</h2>
          <p>
            Đăng ký tài khoản, lưu sở thích cá nhân và sẵn sàng cho việc lập lịch trình cuối tuần.
          </p>
          {onNavigate !== undefined && (
            <div className="card-cta">
              <a
                href="/account"
                className="btn-secondary"
                onClick={(event) => {
                  event.preventDefault();
                  go('/account');
                }}
              >
                Tài khoản &amp; Sở thích
              </a>
            </div>
          )}
        </article>
      </section>
    </div>
  );
}
