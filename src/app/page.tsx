import references from "../../data/academic-references.json";

export default function Home() {
  return (
    <>
      <a className="skip-link" href="#noi-dung">
        Đến nội dung chính
      </a>
      <header className="site-header">
        <div className="workspace flex flex-wrap items-center justify-between gap-4">
          <p className="wordmark">
            DoAn2 <span>/ Học vụ THPT</span>
          </p>
          <nav
            className="flex flex-wrap items-center gap-4"
            aria-label="Điều hướng"
          >
            <span className="research-label">Bản nghiên cứu</span>
            <a className="source-link" href="/chat">
              Hỏi đáp
            </a>
            <a className="source-link" href="/account">
              Tài khoản
            </a>
          </nav>
        </div>
      </header>

      <main id="noi-dung" className="workspace">
        <div className="page-heading">
          <h1>Trợ lý học vụ</h1>
          <p>Dành cho học sinh và cán bộ · {references.school}</p>
        </div>

        <section className="panel" aria-labelledby="trang-thai">
          <h2 id="trang-thai">Tra cứu tài liệu công khai</h2>
          <p>
            Tài liệu công khai đang được đối chiếu trước khi đưa vào tra cứu.
            Hỏi đáp chỉ phục vụ nghiên cứu, không đưa ra kết luận về điều kiện
            học vụ.
          </p>
          <p>
            Ngày tham chiếu: {references.referenceDate} (24/10/2026). Danh mục
            khởi đầu gồm {references.sources.length} hồ sơ nguồn tham khảo, chưa
            phải bộ tài liệu tra cứu đã nhập hoặc đóng băng 20–40 tài liệu.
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
            <span className="text-sm text-neutral-600">Chỉ tham khảo</span>
          </div>
          <p>
            Mức đối chiếu và hiệu lực bên dưới được ghi nhận tại ngày tham
            chiếu; đã đọc nội dung không đồng nghĩa đã xác nhận bản ký và mọi
            sửa đổi.
          </p>
          <ul className="reference-list">
            {references.sources.map((source) => (
              <li key={source.id} id={source.id}>
                <span className="reference-id">{source.id}</span>
                <h3>
                  <a href={source.url}>{source.title}</a>
                </h3>
                <p>{source.publisher}</p>
                <p>
                  <strong>Phạm vi:</strong> {source.scope}
                </p>
                <p>
                  <strong>Điều/trang:</strong> {source.article}
                </p>
                <p>
                  <strong>Đối chiếu:</strong> {source.verificationNote}
                </p>
                <p>
                  <strong>Ngày ban hành:</strong>{" "}
                  {source.issuedDate ?? "Chưa xác nhận"}
                  {" · "}
                  <strong>Hiệu lực theo hồ sơ:</strong>{" "}
                  {source.effectiveDate ?? "Chưa xác nhận"}
                </p>
                <details>
                  <summary>Xuất xứ và giới hạn</summary>
                  <p>{source.provenance}</p>
                  <p>{source.limitations}</p>
                  <p>Ngày đăng: {source.publishedDate ?? "Chưa xác nhận"}.</p>
                  {source.documentUrl ? (
                    <a className="source-link" href={source.documentUrl}>
                      Tệp PDF · {source.id}
                    </a>
                  ) : null}
                </details>
              </li>
            ))}
          </ul>
        </section>

        <section className="panel" aria-labelledby="quy-tac-heading">
          <h2 id="quy-tac-heading">Ba kiểm tra đang đề xuất</h2>
          <p>
            Chỉ dành cho nghiên cứu hồ sơ giả lập lớp 10–11. Chưa được nhà
            trường xác nhận; chưa dùng để quyết định lên lớp hoặc tốt nghiệp.
          </p>
          <ul className="reference-list">
            {references.rules.map((rule) => (
              <li key={rule.id}>
                <span className="reference-id">
                  Chỉ tham khảo · Chưa kích hoạt
                </span>
                <h3>{rule.title}</h3>
                <p>{rule.criterion}</p>
                <p>
                  <strong>Phạm vi:</strong> {rule.scope}
                </p>
                <p>
                  <strong>Căn cứ:</strong>{" "}
                  <a href={`#${rule.sourceId}`}>{rule.sourceId}</a> ·{" "}
                  {rule.article}
                </p>
                <p>{rule.blockedBy}</p>
              </li>
            ))}
          </ul>
        </section>

        <footer>
          Môi trường nghiên cứu DoAn2. Không sử dụng hồ sơ học sinh hoặc dữ liệu
          cá nhân thật. Đây không phải kênh tư vấn chính thức của nhà trường.
        </footer>
      </main>
    </>
  );
}
