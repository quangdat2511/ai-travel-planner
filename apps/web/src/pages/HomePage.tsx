export function HomePage() {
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
        </article>
        <article id="groups" className="feature-card">
          <h2>Nhóm đi cùng</h2>
          <p>
            Chia sẻ danh sách địa điểm muốn đi, tránh trùng quán đã ghé và giữ riêng tư thông tin cá
            nhân.
          </p>
        </article>
        <article id="planner" className="feature-card">
          <h2>Lịch trình &amp; Ngân sách</h2>
          <p>
            Xếp lịch theo ngày, di chuyển hợp lý và kiểm tra tổng chi phí bằng VND trước khi xác
            nhận.
          </p>
        </article>
      </section>
    </div>
  );
}
