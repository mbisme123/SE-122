export default function Home() {
  return (
    <>
      <a className="skip-link" href="#noi-dung">
        Đến nội dung chính
      </a>
      <header className="site-header">
        <div className="workspace flex items-center justify-between gap-4">
          <p className="wordmark">
            DoAn2 <span>/ Học vụ THPT</span>
          </p>
          <span className="research-label">Bản nghiên cứu</span>
        </div>
      </header>

      <main id="noi-dung" className="workspace">
        <div className="page-heading">
          <h1>Trợ lý học vụ</h1>
          <p>Dành cho học sinh và cán bộ · THPT Nguyễn Thượng Hiền, TP.HCM</p>
        </div>

        <section className="panel" aria-labelledby="trang-thai">
          <h2 id="trang-thai">Đang chuẩn bị nguồn tra cứu</h2>
          <p>
            Tài liệu công khai đang được đối chiếu trước khi đưa vào tra cứu.
            Chưa có chức năng hỏi đáp hoặc kết luận về điều kiện học vụ.
          </p>
          <a className="source-link" href="#nguon-tai-lieu">
            Xem nguồn tài liệu <span aria-hidden="true">↓</span>
          </a>
        </section>

        <section
          id="nguon-tai-lieu"
          className="panel"
          aria-labelledby="nguon-heading"
        >
          <div className="section-heading">
            <h2 id="nguon-heading">Nguồn tài liệu</h2>
            <span className="text-sm text-neutral-600">Chưa công bố</span>
          </div>
          <p className="empty-state">
            Chưa có tài liệu được đưa vào danh mục. Mỗi nguồn sẽ ghi rõ đơn vị
            ban hành, ngày công bố và phạm vi áp dụng sau khi được kiểm tra.
          </p>
        </section>

        <footer>
          Môi trường nghiên cứu DoAn2. Không sử dụng hồ sơ học sinh hoặc dữ liệu
          cá nhân thật.
        </footer>
      </main>
    </>
  );
}
