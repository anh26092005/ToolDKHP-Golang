# ⚡ Tool Đăng Ký Học Phần Tự Động UTH (Web-DKHP Pro)

<div align="center">

![Version](https://img.shields.io/badge/Version-6.5_Pro-blue.svg?style=for-the-badge)
![Go](https://img.shields.io/badge/Go-1.21%2B-green.svg?style=for-the-badge&logo=go)
![Theme](https://img.shields.io/badge/Design-Modern_Clean-blue.svg?style=for-the-badge)
![Status](https://img.shields.io/badge/Status-Ultra_Fast_Sniper-brightgreen.svg?style=for-the-badge)

<p align="center">
  <strong>Giải pháp tự động hóa đăng ký học phần thông minh, siêu tốc, chống nghẽn mạng dành cho sinh viên Đại học Giao thông Vận tải TP.HCM (UTH).</strong>
</p>

</div>

---

## 📸 SƠ ĐỒ HƯỚNG DẪN CHI TIẾT TỪ A - Z

![Hướng dẫn sử dụng Tool ĐKHP UTH](./public/images/huong_dan_chi_tiet_a_z.jpg)

---

## 🌟 ĐẶC ĐIỂM NỔI BẬT (KEY HIGHLIGHTS)

- ⚡ **Sniper Mở Cổng Siêu Tốc (High-Speed Sniper Loop):** Hẹn giờ chính xác tới từng mili-giây, tự động kích hoạt spam request ngay thời khắc cổng mở.
- 🔥 **Cơ chế Warmup Token 30s:** Tự động gửi gói tin làm nóng kết nối và làm mới phiên 30 giây trước giờ mở cổng, triệt tiêu độ trễ mạng ban đầu.
- 🛡️ **Tự Động Tự Phục Hồi (Self-Healing & Auto Re-login):** Tự động phát hiện phiên hết hạn (401 Unauthorized) và đăng nhập lại ngay lập tức mà không làm gián đoạn tiến trình.
- 🎯 **Tự Động Dispatching & Loại Bỏ Môn Đã ĐK:** Tự động điều hướng API phù hợp (môn chính quy vs. môn điều kiện) và gạt bỏ môn đã thành công ra khỏi vòng lặp để dồn toàn lực đăng ký các môn còn lại.
- 🕶️ **Đăng Ký Mã Lớp Bị Ẩn (Hidden Classes Enrollment):** Hỗ trợ tra cứu và đăng ký trực tiếp bằng ID lớp 6 số cho các lớp học phần bị ẩn trên giao diện Portal sinh viên.
- 📅 **Xem Trước Thời Khóa Biểu Tuần:** Trực quan hóa toàn bộ các lớp đã chọn lên ma trận thời khóa biểu tuần, tự động phát hiện và cảnh báo xung đột lịch học.
- 🌐 **Một cổng, nhiều phiên:** Backend Go phục vụ request đồng thời trên một cổng, mặc định `3000`; có thể đổi bằng biến môi trường `PORT`.

---

## 🏗️ KIẾN TRÚC HỆ THỐNG & PIPELINE HOẠT ĐỘNG

```
                   ┌──────────────────────────────────────┐
                   │        GIAO DIỆN NGƯỜI DÙNG          │
                   │ (HTML5 / Vanilla CSS / ES6 UI)       │
                   └──────────────────┬───────────────────┘
                                      │
               ┌──────────────────────┴──────────────────────┐
               ▼                                             ▼
 ┌───────────────────────────┐                 ┌───────────────────────────┐
 │   BƯỚC 1: LỌC MÔN HỌC     │                 │   BƯỚC 2: CHỌN CHI TIẾT   │
 │ • Môn chính & Môn ĐK/GDTC │                 │ • Mã lớp HP to & ID 6 số  │
 │ • Tải tự động theo học kỳ │                 │ • Xem trước TKB trực quan │
 └─────────────┬─────────────┘                 └─────────────┬─────────────┘
               │                                             │
               └──────────────────────┬──────────────────────┘
                                      ▼
                   ┌──────────────────────────────────────┐
                   │    MODULE SNIPER & HẸN GIỜ (TIME)    │
                   │ • Đếm ngược mili-giây                │
                   │ • Warmup Session trước 30s           │
                   └──────────────────┬───────────────────┘
                                      │
                                      ▼
                   ┌──────────────────────────────────────┐
                   │   VÒNG LẶP SPAM REQUEST ĐA LUỒNG     │
                   │ • Delay tùy chỉnh: 150ms / 350ms     │
                   │ • Auto-Dispatch: Regular vs Cond API │
                   │ • Auto Retry & Re-login on 401       │
                   │ • Gạt bỏ môn thành công (Filter)     │
                   └──────────────────┬───────────────────┘
                                      │
                                      ▼
                   ┌──────────────────────────────────────┐
                   │      KẾT QUẢ & LIVE STREAM LOG       │
                   │ • Báo âm thanh chuông chúc mừng 🔔   │
                   │ • Cập nhật danh sách môn đã lưu      │
                   └──────────────────────────────────────┘
```

---

## 🚀 HƯỚNG DẪN CÀI ĐẶT & KHỞI CHẠY (SETUP & RUN)

### 1. Yêu cầu hệ thống
- **Go:** Phiên bản 1.21 trở lên khi chạy hoặc build từ mã nguồn. Bản `.exe` đã build không cần cài Go.
- Trình duyệt web hiện đại (Chrome, Edge, Brave, Firefox, Cốc Cốc...).

### 2. Build bản Windows
Chạy `build-go.bat` để tạo `dkhp-tool-golang.exe` từ mã nguồn hiện tại.

### 3. Khởi chạy ứng dụng
Chạy `run-go.bat`, hoặc chạy trực tiếp từ mã nguồn:
```powershell
cd go-backend
go run main.go
```

### 4. Truy cập hệ thống
Mở trình duyệt và truy cập vào đường dẫn:
```
http://localhost:3000
```
Server chỉ mở **một cổng**. Đặt `PORT` trước khi chạy nếu cần dùng cổng khác.

#### Tùy chọn đo độ trễ & retry upstream (Go backend)
- `ENABLE_TIMING_LOG=1` *(mặc định tắt)*: bật middleware log JSON có cấu trúc (`total_ms`, `upstream_ms`, `json_ms`, `route_type`, `status`, `bytes`) cho từng HTTP request.
- `UPSTREAM_RETRY_MAX` *(mặc định `2`, tối đa `5`)*: số lần retry tự động (chỉ áp dụng cho method idempotent `GET`/`HEAD`/`OPTIONS` khi gặp lỗi mạng tạm thời hoặc HTTP 408/429/5xx).
- `UPSTREAM_RETRY_BASE_MS` *(mặc định `150`)* và `UPSTREAM_RETRY_MAX_MS` *(mặc định `1000`)*: cấu hình exponential backoff có jitter giữa các lần retry.

### 5. Triển khai Cloudflare
Worker được cấu hình tại `wrangler.toml`, entrypoint `cloudflare-entry.js`:
```powershell
wrangler deploy
```
Cloudflare phục vụ giao diện và gateway JavaScript; tiến trình tự động chạy trong tab người dùng. Chi tiết backend Go và cơ chế phục hồi: [HUONG_DAN_GOLANG.md](./HUONG_DAN_GOLANG.md).

### 6. Cấu hình Turnstile (SolverCF hoặc Peak)

Portal UT yêu cầu header `X-Turnstile-Token` khi gọi `/api/v1/user/login`. Backend
(Go, Vercel và Cloudflare Function) tự giải Turnstile rồi gắn token vào header —
không cần mở trình duyệt.

Có thể dùng **SolverCF** hoặc **Peak**. Nếu có `SOLVERCF_CLIENT_KEY`, backend tự
chọn SolverCF; muốn ép dùng Peak thì đặt `TURNSTILE_PROVIDER=peak`.

#### Cách A — SolverCF (có free trial)

1. Đăng ký tại https://solvercf.com và lấy **Client Key** ở
   https://solvercf.com/dashboard.
2. Đặt biến môi trường cho nơi chạy backend:

   **Go local:** thêm vào `go-backend/.env`:
   ```dotenv
   TURNSTILE_PROVIDER=solvercf
   SOLVERCF_CLIENT_KEY=...
   ```

   **Render / Fly / VPS / Docker:** thêm `SOLVERCF_CLIENT_KEY` vào Environment
   Variables (và `TURNSTILE_PROVIDER=solvercf` nếu muốn chắc chắn).

   **Vercel:** Project Settings → Environment Variables → `SOLVERCF_CLIENT_KEY`.

   **Cloudflare Pages/Worker:**
   ```powershell
   wrangler secret put SOLVERCF_CLIENT_KEY
   ```
   (và đặt `TURNSTILE_PROVIDER=solvercf` trong Variables nếu cần).

3. SolverCF trả token kèm `userAgent`; backend tự gửi đúng `User-Agent` khi login.
   Không cần cấu hình thêm.

#### Cách B — Peak

1. Lấy Peak API key tại https://peak.fo — key dạng `pk_...`.
2. Đặt `PEAK_API_KEY` như trên.
3. Nếu Peak báo `insufficient_balance`, nạp credit hoặc chuyển sang SolverCF.

#### File local (đã gitignore, không commit)
- `go-backend/.env` cho backend Go (tự nạp khi khởi động).
- `.env.local` cho `vercel dev`.
- `.dev.vars` cho `wrangler dev`.

#### Biến tùy chọn

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `TURNSTILE_PROVIDER` | tự chọn | `solvercf` hoặc `peak` |
| `TURNSTILE_SITEKEY` | `0x4AAAAAAGd32OKhCqk1NV_D` | sitekey của Portal |
| `TURNSTILE_PAGE_URL` | `https://portal.ut.edu.vn/` | URL trang chứa widget |
| `TURNSTILE_ACTION` | (trống) | action của widget (chỉ Peak) |
| `TURNSTILE_CDATA` | (trống) | cdata của widget (chỉ Peak) |
| `SOLVERCF_CLIENT_KEY` | (trống) | client key SolverCF |
| `SOLVERCF_BASE_URL` | `https://solvercf.com` | endpoint SolverCF |
| `SOLVERCF_TIMEOUT_SECONDS` | `90` | timeout giải bên Go |
| `SOLVERCF_TIMEOUT_MS` | `60000` (Vercel) / `20000` (Cloudflare) | timeout giải bên JS |
| `SOLVERCF_PROXY` | (trống) | proxy cho SolverCF, dạng `host:port[:user:pass]` |
| `SOLVERCF_POLL_MS` | `1500` | chu kỳ poll (chủ yếu để test) |
| `PEAK_SOLVE_URL` | `https://api.peak.fo/solve` | endpoint Peak |
| `PEAK_PROXY` | (trống) | proxy truyền cho Peak khi giải |
| `PEAK_TIMEOUT_SECONDS` | `90` | timeout giải bên Go |
| `PEAK_TIMEOUT_MS` | `60000` (Vercel) / `20000` (Cloudflare) | timeout giải bên JS |

Lưu ý:
- Token Turnstile chỉ dùng **một lần** (~5 phút); mỗi lần login/auto-relogin sẽ tốn
  thêm credit/lượt free trial. JWT sau login dùng ~30 ngày.
- Không commit `PEAK_API_KEY` hay `SOLVERCF_CLIENT_KEY` vào repo. Nếu key lộ, hãy
  thu hồi/tạo key mới.
- Nếu backend thiếu key, API login trả lỗi rõ ràng (503) thay vì 403 khó hiểu.
- SolverCF có free trial (số lượt/thời hạn có thể đổi; xem
  https://solvercf.com/free-trial). Hết trial thì nạp tiền ở Dashboard → Deposit.
- Nếu Portal bật kiểm tra `remoteip`, token và request login phải cùng IP.
  Với Go, đặt `SOLVERCF_PROXY` (hoặc `PEAK_PROXY`) để backend dùng cùng proxy cho
  cả lúc giải và lúc login. Vercel/Cloudflare không hỗ trợ proxy tùy ý cho `fetch`,
  nên khi gặp 403 hãy chuyển login sang backend Go.
- Vercel Hobby có thể giới hạn thời gian function thấp hơn 60 giây. Nếu login bị
  timeout, hãy dùng backend Go/Cloudflare hoặc nâng `maxDuration` (gói Pro).

---

## 📖 HƯỚNG DẪN SỬ DỤNG TỪ A - Z (USER MANUAL)

### 🔑 Bước 1: Đăng nhập
1. Nhập **Tên đăng nhập** (Mã số sinh viên - MSSV).
2. Nhập **Mật khẩu Portal** của trường.
3. Tích chọn **"Ghi nhớ & Tự động đăng nhập lại khi mất phiên"** để duy trì kết nối xuyên suốt.
4. *(Tùy chọn)* Bấm vào biểu tượng 🌙/☀️ góc trên bên phải để chuyển sang chế độ **Dark Night**.

### 📚 Bước 2: Tích chọn môn học (Bước 1)
1. Tại tab **📚 Check môn học**, hệ thống sẽ tự động tải danh sách toàn bộ môn học trong kỳ.
2. Tích chọn các môn mong muốn tại danh mục **📘 Môn học chính**.
3. Chuyển sang danh mục **📗 Môn học điều kiện** để chọn thêm Giáo dục thể chất, Tiếng Anh hoặc các môn điều kiện khác.
4. Bấm **Tiếp tục sang Bước 2 (Chi tiết lớp) ➔**.

### 🔍 Bước 3: Chọn lớp học phần & Xem trước TKB
1. Xem thông tin lớp học phần:
   - **Mã lớp HP** (ví dụ: `010112400602`): Được hiển thị cỡ chữ lớn, in đậm nổi bật.
   - **ID lớp** (ví dụ: `208061`): Mã định danh 6 số dùng để bắn request đăng ký.
   - **Sĩ số:** Thanh trực quan hiển thị số lượng chỗ còn trống.
2. Tích chọn lớp ưu tiên hoặc các lớp dự phòng.
3. Bấm **"Xem trước TKB tuần"** tại thanh công cụ phía dưới để kiểm tra trực quan bảng lịch học, tránh bị trùng giờ.

### ⏰ Bước 4: Hẹn giờ Sniper hoặc Chạy ngay
- **Cách 1 - Hẹn giờ Sniper (Khuyên dùng trước giờ mở cổng):**
  1. Cài đặt giờ hẹn (ví dụ cổng mở lúc 09:00:00 thì đặt `08:59:58`).
  2. Bấm **⏰ BẬT HẸN GIỜ**.
  3. Hệ thống kích hoạt đồng hồ đếm ngược mili-giây, tự động warmup token trước 30 giây và tự động phóng request ngay khi đến giờ.
- **Cách 2 - Chạy ngay (Khi cổng trường đang mở):**
  1. Bấm **⚡ CHẠY NGAY**.
  2. Hệ thống mở cửa sổ Spam Request và liên tục bắn dữ liệu đăng ký.

### 📊 Bước 5: Theo dõi tiến trình & Hoàn tất
- Môn học khi đăng ký thành công sẽ chuyển sang **màu xanh lá**, có dấu `✓`, phát **chuông thông báo 🔔** và được tự động gạt ra khỏi vòng lặp spam.
- Toàn bộ chi tiết phản hồi từ máy chủ trường được hiển thị theo thời gian thực tại khung **Nhật ký trực tiếp (Live Stream Log)**.

---

## 👑 QUẢN LÝ KEY

Trang quản trị key được quản lý trong dự án key riêng, không nằm trong repo này.

---

## 📁 CẤU TRÚC THƯ MỤC DỰ ÁN

```
web-dkhp/
├── go-backend/                       # Backend Go: HTTP server một cổng, handlers và workers
├── public/                           # Giao diện HTML/CSS/JS dùng chung
│   └── js/
│       ├── api.js                    # API client, token và tự đăng nhập lại
│       ├── app.js                    # Chọn lớp, lịch học và tự đăng ký học phần
│       └── events.js                 # Vòng lặp đăng ký sự kiện trong tab
├── functions/api/[[path]].js          # Cloudflare gateway tới Portal
├── cloudflare-entry.js               # Cloudflare Worker entrypoint
├── wrangler.toml                     # Worker và static assets
├── api/index.js                      # API adapter cho Vercel
├── tests/                            # Kiểm thử browser logic và gateway với Portal giả lập
├── build-go.bat                      # Biên dịch bản Windows
├── run-go.bat                        # Chạy bản Go trên một cổng
└── HUONG_DAN_GOLANG.md                # Hướng dẫn Go và xử lý timeout
```

---

## 🤖 PROMPTS TẠO ẢNH & SƠ ĐỒ HỆ THỐNG (AI PROMPTS)

Nếu bạn muốn tạo lại hoặc mở rộng các hình ảnh banner, infographic sơ đồ hệ thống bằng các công cụ AI (như Midjourney, DALL-E 3, Flux Pro, Nanobanana):

### Prompt 1: Infographic Sơ Đồ Quy Trình 6 Bước (Horizontal / Vertical Layout)
```text
A professional, ultra-clean UI/UX infographic poster explaining a 6-step automated course registration pipeline for university students. Modern glassmorphism technology theme with deep navy and cyan glowing accents. The 6 numbered sequential steps are clearly rendered: 1. Secure Login & Activation Key, 2. Course Catalog Filter (Main & Conditional Subjects), 3. Select Class Schedule & Live Weekly Preview, 4. Millisecond Sniper Countdown Timer with 30s Auto Warmup, 5. High-Speed Request Loop & Auto Re-login, 6. Registration Success with Green Checkmark and Bell Notification. Include sleek vector icons, high-tech dashboard elements, crisp typography, 8k resolution, vector art style, clean infographics design.
```

### Prompt 2: Banner Công Nghệ Sniper Tốc Độ Cao
```text
Futuristic dashboard concept art of an automated high-speed sniper bot interface for college course enrollment. Featuring modern technology theme with neon cyan, emerald green, and sapphire blue highlights, glassmorphism cards, glowing countdown timer display, floating weekly schedule matrix, and animated lightning speed connection waves. Ultra-modern, premium software interface aesthetic, high-end SaaS product style, 8k resolution, hyper-detailed.
```

---

## ⚠️ LƯU Ý BẢO MẬT & TUYÊN BỐ MIỄN TRỪ (DISCLAIMER)

- 🔒 **Bảo mật tuyệt đối thông tin sinh viên:** Công cụ chạy hoàn toàn trên máy cục bộ (Localhost). Mật khẩu và thông tin tài khoản được lưu trữ an toàn trong LocalStorage của trình duyệt, **không bao giờ** bị gửi tới bất kỳ máy chủ bên thứ ba nào.
- ⚡ **Khuyến nghị tốc độ gửi:** Khi trường vừa mở cổng, nên đặt tốc độ **Nhanh (~150ms)**. Sau khi đã săn được các môn chính, nên chuyển sang **Vừa (~350ms)** hoặc **An toàn (~700ms)** để đảm bảo ổn định đường truyền mạng.

---

<div align="center">
  <strong>Được phát triển với niềm đam mê công nghệ & hỗ trợ sinh viên UTH đạt kết quả học tập tốt nhất! 🚀</strong>
</div>
