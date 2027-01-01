import assert from "node:assert/strict";
import { test } from "node:test";
import { maskSecrets } from "../../src/modules/test-generation/public.ts";

// Every value here is made up for the test.
const SECRET = "Zq7vT2mK9xLp";

const LEAKS: [string, "text" | "code" | "yaml", string][] = [
  ["phần tử XML", "code", `<password>${SECRET}</password>`],
  [
    "phần tử XML có thuộc tính",
    "code",
    `<db.apiKey env="x"> ${SECRET} </db.apiKey>`,
  ],
  ["CDATA", "code", `<secret><![CDATA[${SECRET}]]></secret>`],
  ["XML name/value", "code", `<add key="DbPassword" value="${SECRET}"/>`],
  ["không nháy trong properties của mã", "code", `db.password=${SECRET}`],
  ["không nháy trong chú thích", "code", `// api_key: ${SECRET}`],
  ["không nháy trong SRS", "text", `Tài khoản admin, mật khẩu: ${SECRET}`],
  ["không nháy tiếng Anh trong SRS", "text", `API_KEY = ${SECRET}.`],
  ["nhãn tiếng Việt nhiều chữ", "text", `Mật khẩu mặc định: ${SECRET}`],
  [
    "gạch nối trong trường mật khẩu",
    "code",
    'password = "quite-long-secret-phrase"',
  ],
  ["gạch nối trong YAML", "yaml", "password: quite-long-secret-phrase"],
  [
    "gạch nối trong XML",
    "code",
    "<password>quite-long-secret-phrase</password>",
  ],
  ["có nháy trong SRS", "text", `password = "${SECRET}"`],
  ["nháy cong trong Word", "text", `Mật khẩu: “${SECRET}”`],
  ["PASSWORD trong SQL", "code", `CREATE USER a PASSWORD '${SECRET}';`],
];

test("che các dạng bí mật thông dụng", () => {
  for (const [name, source, text] of LEAKS) {
    const masked = maskSecrets(text, source);
    assert.ok(
      !masked.text.includes(SECRET) && !masked.text.includes("secret-phrase"),
      `${name}: ${masked.text}`,
    );
    assert.equal(masked.count, 1, name);
    assert.equal(masked.text.split("\n").length, text.split("\n").length, name);
  }
});

const KEEP: [string, "text" | "code" | "yaml"][] = [
  ["Mật khẩu: tối thiểu 8 ký tự", "text"],
  ["Mật khẩu: 8-64 ký tự, có ít nhất một chữ số.", "text"],
  ["Password: at least 8 characters", "text"],
  ["Mật khẩu: bắt buộc", "text"],
  ["password: required", "text"],
  ["Mật khẩu phải có chữ hoa, chữ thường và chữ số.", "text"],
  ["Token: hết hạn sau 30 phút", "text"],
  ['passwordError: "Mật khẩu không đúng"', "code"],
  [
    '<input type="password" autocomplete="new-password" name="password">',
    "code",
  ],
  ['const csrfHeader = "x-csrf-token";', "code"],
  ['const token = "x-csrf-token";', "code"],
  ["password = req.body.password;", "code"],
  ["const token = createToken(user);", "code"],
  ["password: PasswordField", "code"],
  ["<password></password>", "code"],
  ["<passwordPolicy>min 8 characters</passwordPolicy>", "code"],
  ["password: ${DB_PASSWORD}", "yaml"],
];

test("không che câu yêu cầu và mã bình thường", () => {
  for (const [text, source] of KEEP) {
    const masked = maskSecrets(text, source);
    assert.equal(masked.text, text);
    assert.equal(masked.count, 0, text);
  }
});

test("che bí mật không bị treo ở cỡ file lớn nhất", () => {
  const units = [
    "token",
    "a.",
    "password: ",
    "mật khẩu ",
    "<password",
    "<password>",
    "<token ",
    '<add key="token" ',
    "password=a1",
    "password = '",
    "eyJ-",
    "-----BEGIN ",
    "x://y:",
    "<![CDATA[",
  ];
  for (const unit of units) {
    const text = unit.repeat(Math.ceil(250_000 / unit.length));
    const started = Date.now();
    for (const source of ["text", "code", "yaml"] as const)
      maskSecrets(text, source);
    assert.ok(Date.now() - started < 4000, unit);
  }
});

test("mã lỗi viết sau nhãn token là yêu cầu, không phải bí mật", () => {
  for (const text of [
    "Token: ERR_TOKEN_401",
    "token: AUTH-401-EXPIRED",
    'API key: "INVALID_API_KEY_2"',
    "Mã lỗi token = ERR401",
    "token: auth.error.token_401",
    "Secret: E_SECRET_07.",
  ])
    assert.equal(maskSecrets(text).text, text, text);
  // A password field hides them, and so does a value with mixed groups.
  for (const text of [
    "password: ERR_TOKEN_401",
    "token: A7F3-K9Q2-M4X8",
    'token = "Zq7vT2mK9xLp"',
  ])
    assert.equal(maskSecrets(text).count, 1, text);
});

test("mã lỗi IN HOA một từ được giữ khi dòng nói rõ đó là mã lỗi", () => {
  for (const text of [
    'Report the error code token: "TOKENEXPIRED".',
    "Mã lỗi token: INVALIDTOKEN",
    'Trả mã lỗi khi API key = "MISSINGAPIKEY"',
  ])
    assert.equal(maskSecrets(text).text, text, text);
  // Without that context, or without an error word, it stays hidden.
  for (const [text, source] of [
    ['token: "TOKENEXPIRED"', "text"],
    ['token = "TOKENEXPIRED" // error code', "code"],
    ['Error code token: "QWKPZMTRXBNV"', "text"],
    ['Mã lỗi password: "INVALIDTOKEN"', "text"],
  ] as const)
    assert.equal(maskSecrets(text, source).count, 1, text);
});
