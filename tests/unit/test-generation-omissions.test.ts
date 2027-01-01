import assert from "node:assert/strict";
import { test } from "node:test";
import { omissions } from "../../src/modules/test-generation/domain/omissions.ts";

const part = (text: string, ref = "S001", label = "Trả sách") => ({
  ref,
  label,
  text,
});
const need = (statement: string, quote = "", segmentRef = "S001") => ({
  segmentRef,
  statement,
  quote,
});
const RETURN = "Thủ thư quét mã sách để ghi nhận trả sách.";
const FINE = "Trả trễ bị phạt 2000 đồng mỗi ngày, tối đa 100000 đồng.";

test("a sentence no requirement speaks of is reported with its numbers", () => {
  assert.deepEqual(
    omissions([part(`Trả sách\n\n${RETURN} ${FINE}`)], [need(RETURN)]),
    [{ ref: "S001", sentence: FINE, numbers: ["2000", "100000"] }],
  );
});

test("a sentence said in other words, or over two requirements, is not", () => {
  assert.deepEqual(
    omissions(
      [part(`${RETURN} ${FINE}`)],
      [
        need("Khi quét mã, hệ thống ghi nhận sách đã trả.", RETURN),
        need("Mỗi ngày trả trễ bị phạt 2.000 đồng."),
        need("Tiền phạt trả trễ tối đa là 100.000 đồng."),
      ],
    ),
    [],
  );
});

test("one dropped limit is reported although the words are there", () => {
  const found = omissions(
    [part(FINE)],
    [need("Trả trễ bị phạt 2000 đồng mỗi ngày, có mức tối đa.")],
  );
  assert.deepEqual(
    found.map((item) => item.numbers),
    [["100000"]],
  );
});

test("requirements of another part do not count", () => {
  const found = omissions(
    [part(`${RETURN} ${FINE}`), part(RETURN, "S002")],
    [need(RETURN), need(FINE, "", "S002")],
  );
  assert.deepEqual(
    found.map((item) => [item.ref, item.sentence]),
    [["S001", FINE]],
  );
});

test("headings, item numbers, names and repeated table rows are not limits", () => {
  const head = "Hoạt động | Mã quy tắc | Mô tả | Ghi chú thêm";
  assert.deepEqual(
    omissions(
      [
        part(
          `Trả sách\n${head}\n1. ${RETURN}\nPOL\u201102 | ${RETURN} Xem UC-03.`,
        ),
        part(`${head}\n${RETURN}`, "S002"),
      ],
      [need(RETURN), need(RETURN, "", "S002")],
    ),
    [],
  );
});

test("an empty first cell of a table row is not shown", () => {
  const [found] = omissions(
    [part(`${RETURN}\n| BR23 | ${FINE}`)],
    [need(RETURN)],
  );
  assert.equal(found!.sentence, `BR23 | ${FINE}`);
});

test("a part without any requirement is left to the other report", () => {
  assert.deepEqual(omissions([part(FINE)], []), []);
});

const page = (text: string) => ({ ...part(text), page: 1 });
const sentences = (text: string, said: string, pdf = true) =>
  omissions([pdf ? page(text) : part(text)], [need(said)]).map(
    (item) => item.sentence,
  );
const SIGN_OUT = "Đăng xuất thì xóa phiên, mã cũ không dùng lại được.";

test("rows saying who acts or what starts it are not behaviour", () => {
  assert.deepEqual(
    sentences(
      [
        "Tác nhân Học sinh, giáo viên, cán bộ.",
        "Kích hoạt Chọn “Đăng xuất” ở trang Tài khoản.",
        "Hình 6. Biểu đồ hoạt động UC‑02 Đăng xuất",
        "Actor | Reader, librarian and system admin.",
        SIGN_OUT,
      ].join("\n"),
      SIGN_OUT,
    ),
    [],
  );
});

test("a limit behind a label is still reported", () => {
  for (const row of [
    "Tiền điều kiện Mượn dưới 5 cuốn",
    "Tiền điều kiện: thẻ thư viện còn hạn và không nợ sách.",
    "Tác nhân Chỉ thủ thư được phân công quầy mượn.",
    "Tiền điều kiện Có quyền sửa hồ sơ bạn đọc.",
    "Tiền điều kiện Phiếu mượn ở trạng thái đã duyệt.",
    "Tiền điều kiện Thẻ thư viện đang hoạt động bình thường.",
    "Kích hoạt Mỗi ngày lúc 23 giờ, máy chủ gửi thư nhắc.",
    "Hình 2. Mức phạt 2000 đồng mỗi ngày trễ hạn.",
  ])
    assert.deepEqual(sentences(`${row}\n${SIGN_OUT}`, SIGN_OUT), [row], row);
  // A verb that opens a sentence is not a label.
  const verb = "Kích hoạt thẻ mới gửi thư xác nhận cho bạn đọc.";
  assert.deepEqual(sentences(`${verb}\n${SIGN_OUT}`, SIGN_OUT), [verb]);
});

test("a sentence cut by the printed lines of a PDF is read whole", () => {
  const text = `${SIGN_OUT} Phiên đăng nhập tại\nKeycloak và ở máy chủ của nhà trường vẫn còn hiệu lực trong\nsuốt một ngày.`;
  assert.deepEqual(sentences(text, SIGN_OUT), [
    "Phiên đăng nhập tại Keycloak và ở máy chủ của nhà trường vẫn còn hiệu lực trong suốt một ngày.",
  ]);
  assert.deepEqual(
    sentences(
      "Không xác nhận được thì báo lỗi, không báo\nthành công.",
      "Không xác nhận được thì báo lỗi, không báo thành công.",
    ),
    [],
  );
});

test("short table rows of a PDF are not run together", () => {
  const rows = [
    "chat lưu hội thoại và trích dẫn nguồn",
    "tickets giữ phiếu tư vấn và phản hồi",
  ];
  const wide =
    "Đăng xuất thì xóa phiên, mã cũ không dùng lại được ở mọi màn hình của ứng dụng.";
  assert.deepEqual(sentences([wide, ...rows].join("\n"), wide), rows);
  // A line that names its own rule is a new one, wherever the last one ended.
  const rules = [
    "POL-08 Gửi phiếu cần đúng người xác nhận trên đúng nội dung đang hiện tại",
    "POL-09 Bạn đọc chỉ xem phiếu của mình, thủ thư xem phiếu được giao xử lý",
  ];
  assert.deepEqual(sentences(rules.join("\n"), wide), rules);
  // A narrow cell that ends on "của" goes on.
  assert.deepEqual(
    sentences(`${wide}\nLịch sử mượn và phiếu phạt của\nriêng bạn đọc.`, wide),
    ["Lịch sử mượn và phiếu phạt của riêng bạn đọc."],
  );
});

test("separate items are not run together", () => {
  const items = [
    "mật khẩu mới ghi vào nhật ký kiểm toán",
    "thư nhắc gửi cho phụ huynh học sinh",
  ];
  // Only a PDF breaks lines where the page ends them.
  assert.deepEqual(sentences(items.join("\n"), SIGN_OUT, false), items);
  const listed = items.map((item) => `– ${item}`);
  assert.deepEqual(sentences(listed.join("\n"), SIGN_OUT), listed);
});

test("a precondition is never hidden, nor a login or state behind a label", () => {
  for (const row of [
    "Tiền điều kiện Có phiên cần kết thúc.",
    "Tiền điều kiện Bạn đọc đã đăng nhập.",
    "Điều kiện tiên quyết Thẻ được thủ thư xác thực.",
    "Tác nhân Bạn đọc đăng nhập bằng tài khoản trường.",
    "Kích hoạt Mở một phiếu mượn đã duyệt.",
    "Hình 3. Bạn đọc phải xác thực trước khi gia hạn sách.",
  ])
    assert.deepEqual(sentences(`${row}\n${SIGN_OUT}`, SIGN_OUT), [row], row);
});

test("a real constraint written in two parts is reported in both", () => {
  const rule = "Mỗi bạn đọc chỉ giữ tối đa 5 cuốn sách.";
  const head = "Hoạt động | Mã quy tắc | Mô tả | Ghi chú thêm";
  const text = `${head}\n${rule}\n${RETURN}`;
  assert.deepEqual(
    omissions(
      [part(text), part(text, "S002")],
      [need(RETURN), need(RETURN, "", "S002")],
    ).map((item) => [item.ref, item.sentence]),
    [
      ["S001", rule],
      ["S002", rule],
    ],
  );
});
