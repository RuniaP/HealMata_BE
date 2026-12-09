# HealMata back-end (bản dev, Node.js)

Back-end chạy trên chính database PostgreSQL của dự án, phục vụ **toàn bộ hợp đồng API mà app HealMata_FE đang dùng (Flow 01–17)**. Dùng để nối app chạy đầy đủ khi chưa có API thật cho Flow 03–17.

> Đây là **bản dev**, không phải thay thế cho back-end Go của nhóm (`RuniaP/HealMata_be`, hiện có Flow 01–02). Nó cùng hợp đồng cho Flow 01–02 để app đổi qua lại bằng một biến môi trường, và có thể dùng làm **đặc tả chạy được** (kèm bộ kiểm hợp đồng) cho các flow còn thiếu. Một số phần được **mô phỏng** (xem mục "Mô phỏng và giới hạn").

## Yêu cầu
- Node.js **22 trở lên** (`node -v`)
- PostgreSQL 13+ với database trống, mã hóa UTF8 (ví dụ `healmata_local`)

## Chạy nhanh (PowerShell)
```powershell
# 1) Tạo database trống (pgAdmin hoặc psql):  CREATE DATABASE healmata_local ENCODING 'UTF8';
cd healmata-backend
npm install
Copy-Item .env.example .env      # sửa DATABASE_URL (mật khẩu postgres của bạn) và JWT_SECRET

# 2) Dựng bảng (schema gốc + schema mở rộng) và nạp dữ liệu mẫu
npm run db:setup -- --seed
npm run db:passwords             # đặt mật khẩu dev cho 5 tài khoản seed
npm run db:seed-doctors          # nạp 3 bác sĩ mẫu và khung giờ 09:00, 14:30, 16:00

# 3) Chạy
npm start                        # http://localhost:3000/api/v1
```
Kiểm tra: `Invoke-RestMethod http://localhost:3000/health`.

Nếu bạn đã chạy các file SQL bằng pgAdmin từ trước, bỏ qua bước `db:setup` (database đã đủ 40 bảng). Làm lại từ đầu: `npm run db:setup -- --reset --seed` (chỉ cho database tên kết thúc `_local`, `_test` hoặc `_dev`).

## Tài khoản thử
Sau `npm run db:passwords`, đăng nhập bằng email và mật khẩu **`CorrectPassword123!`** (đổi bằng `$env:DEV_PASSWORD`):
`mai@`, `minh@`, `lan@`, `hoa@`, `linh@` + `healmata.example.test`.

Tạo tài khoản mới (backend chính chưa có đăng ký email): 
```powershell
Invoke-RestMethod -Method Post http://localhost:3000/api/v1/dev/register -ContentType 'application/json' `
  -Body '{"email":"toi@example.com","password":"Mat-khau-1!","full_name":"Tôi"}'
```

## Nối app
Xem `docs/backend-local.md` trong dự án app (ba biến môi trường: `EXPO_PUBLIC_API_BASE_URL`, `EXPO_PUBLIC_USE_MOCK_AUTH=false`, `EXPO_PUBLIC_BACKEND_FULL=true`).

## Giả lập phía bác sĩ và nhân viên (chỉ ngoài production)
App người dùng không làm được các việc này nên có endpoint thử (cần `Authorization: Bearer <access token>` của bất kỳ người dùng):
```powershell
$h = @{ Authorization = "Bearer $token" }; $api = 'http://localhost:3000/api/v1/dev'
Invoke-RestMethod -Method Post "$api/consult/HM-2812-123/service-confirmed" -Headers $h   # bác sĩ xác nhận dịch vụ
Invoke-RestMethod -Method Post "$api/consult/HM-2812-123/publish-document" -Headers $h    # bác sĩ công bố tài liệu
Invoke-RestMethod -Method Post "$api/consult/HM-2812-123/amend-document" -Headers $h      # bác sĩ hiệu chỉnh (v2)
Invoke-RestMethod -Method Post "$api/consult/HM-2812-123/interrupt" -Headers $h          # gián đoạn kết nối
Invoke-RestMethod -Method Post "$api/support/CASE-0001/route" -Headers $h                # phân tuyến ca hỗ trợ
Invoke-RestMethod -Method Post "$api/support/CASE-0001/decide" -Headers $h -ContentType 'application/json' `
  -Body '{"measure":"REFUND_REVIEW"}'     # EXPLAIN | REFUND_REVIEW | AMEND_REVIEW | HOLD
```

## Kiểm thử
```powershell
npm test      # 31 test: xác thực, phân quyền, đồng thời, idempotency, lịch thuốc, đặt lịch, xóa tài khoản
```
Test chạy trên database thật (`DATABASE_URL`) và tự tạo tài khoản `@backend.test`; không xóa dữ liệu test. Chỉ dùng database local.

Kiểm hợp đồng với app (chạy trong thư mục app, cần back-end đang chạy): `npx tsx test/backend-contract.test.ts`. Kịch bản gọi chính các hàm API thật của app và kiểm mọi phản hồi theo schema sinh từ kiểu DTO (`test/contract/schemas`).

## Endpoint (tiền tố `/api/v1`)
| Nhóm | Đường dẫn |
|---|---|
| Xác thực | `GET /auth/health` · `POST /auth/sign-in/email` · `POST /auth/sign-in/social` · `POST /auth/providers/link` · `POST /auth/session/restore` · `POST /auth/recovery` · `DELETE /auth/session` |
| Hồ sơ | `GET, POST /profiles` |
| Lịch thuốc | `GET, POST /profiles/{p}/medication-schedules` · `GET, PATCH /…/{id}` · `POST /…/{id}/stop` |
| Hôm nay, lần dùng | `GET /profiles/{p}/today?date=` · `GET /profiles/{p}/dose-occurrences/{id}` · `POST /…/{id}/events` · `GET /profiles/{p}/dose-history?from=&to=` |
| Sức khỏe | `GET, POST /profiles/{p}/health-records` · `GET /…/{id}` · `POST /…/{id}/revisions` |
| Gia đình | `GET, POST /profiles/{p}/invitations` · `GET /profiles/{p}/access-grants` · `GET /invitations/received` · `GET /access-grants/received` · `GET /invitations/{id}` · `DELETE /invitations/{id}` · `POST /invitations/{id}/accept\|decline\|confirm\|reject` · `GET, PATCH /access-grants/{id}` · `POST /access-grants/{id}/revoke\|leave` |
| Chăm sóc | `GET /profiles/{p}/care-candidates` · `GET, POST /profiles/{p}/care-tasks` · `GET /…/{id}` · `POST /…/{id}/accept\|decline\|complete\|cancel\|handoff\|handoff/accept\|handoff/decline\|reassign` |
| Family Plus | `GET /account/family-plus` · `POST /account/family-plus/purchases\|verify\|cancel-renewal\|restore` |
| Xóa tài khoản | `POST /account/deletion-requests` · `GET /account/deletion-requests/{id}` (không cần Bearer) |
| Đặt lịch | `GET /doctors` · `GET /doctors/{id}` · `GET /doctors/{id}/slots?date=` · `POST /bookings/holds` · `GET /bookings/holds/{id}` · `POST /bookings/holds/{id}/pay` · `GET /bookings` · `GET /bookings/{id}` · `POST /bookings/{id}/check\|refund-requests\|reschedule\|cancellations\|refund/check` · `GET /bookings/{id}/policy` |
| Tư vấn | `GET /bookings/{id}/packet\|session\|document` · `POST /bookings/{id}/packet/shares\|revocations` · `POST /bookings/{id}/session/join\|reconnect\|leave` |
| Hỗ trợ | `GET, POST /cases` · `GET /cases/{id}` · `POST /cases/{id}/supplements\|appeals` |

Định dạng: thành công `{ success, data, message }`, lỗi `{ success:false, error:{ code, message, fields? } }`. Mọi lệnh ghi cần header `Idempotency-Key` (tối đa 64 ký tự); cùng key và cùng nội dung trả lại kết quả cũ, cùng key khác nội dung trả `409 OPERATION_KEY_REUSED`. Sổ thao tác dùng bảng `operations` có sẵn.

## Mô phỏng và giới hạn (cần biết)
- **Thanh toán đặt lịch và biên nhận Family Plus được mô phỏng** (chưa có cổng thanh toán, chưa xác minh Apple/Google). Ngoài production, thanh toán thành công ngay; ở production các endpoint này trả `501`.
- **Đăng nhập Google/Facebook** chỉ nhận token mô phỏng `dev:google:<mã>:<email>` (ngoài production); production trả `501` cho đến khi gắn xác minh thật.
- **Cuộc gọi hình không có**: server chỉ giữ trạng thái phiên (chờ, đang kết nối, gián đoạn, kết thúc). Phía bác sĩ và nhân viên hỗ trợ chỉ có endpoint `/dev/*`.
- **Xóa tài khoản**: khóa phiên, thu hồi quyền chia sẻ, ngừng lịch thuốc, đóng yêu cầu theo dõi (mô phỏng "xong" mỗi lần kiểm tra ngoài production). **Chưa xóa vật lý dữ liệu** (cần job riêng và chính sách giữ chứng từ).
- **Khôi phục mật khẩu**: tạo mã nhưng chưa gửi email (mã in ra console khi dev). Chưa có endpoint đặt lại mật khẩu bằng mã.
- **Báo cáo** (Flow 12), nhắc thuốc, xuất dữ liệu: nằm trên máy người dùng, không có API.
- Giới hạn đăng nhập sai nằm trong bộ nhớ một instance. Chạy sau proxy: đặt `TRUST_PROXY` đúng số lớp proxy.
- Một instance, chưa có graceful shutdown, chưa có job nền (ví dụ hết hạn giữ chỗ xử lý lúc đọc/ghi).

## Khác với back-end Go của nhóm (theo review mã)
| Điểm | Go | Bản Node này |
|---|---|---|
| `Idempotency-Key` | tùy chọn (tự sinh khi thiếu) | bắt buộc, thiếu thì 400 |
| `WEEKDAYS` + `days_of_week` | bỏ qua, luôn thứ 2–6 | dùng đúng giá trị 1–7; bỏ trống thì thứ 2–6 |
| Cửa sổ sinh lần dùng | 30 ngày từ `start_date` | từ `max(start_date, hôm nay)`, sinh thêm khi đọc Hôm nay |
| Access token sau đăng xuất | còn hiệu lực tới 15 phút | vô hiệu ngay (JWT có `sid`) |
| Dùng lại refresh token đã đăng xuất | thu hồi mọi phiên | chỉ từ chối; chỉ token đã xoay vòng bị dùng lại mới thu hồi mọi phiên |
| `/profiles` và Flow 03–17 | chưa có | có |

## Cấu trúc
```
src/app.js, server.js, config.js, db.js
src/http/      middleware (xác thực, Idempotency-Key), lỗi, định dạng phản hồi
src/lib/       phân quyền hồ sơ (access.js), múi giờ, sinh lần dùng, kiểm dữ liệu
src/modules/   auth, profiles, medication, health, family, care, plus, account, booking, consult, support, dev
db/            SQL: schema gốc, schema mở rộng (30 bảng), seed, hoàn tác
scripts/       db-setup, set-dev-passwords, seed-doctors
test/          *.test.js và contract/schemas (schema sinh từ kiểu DTO của app)
```

## Trước khi dùng cho người dùng thật
Đặt `NODE_ENV=production` (tắt mọi chế độ mô phỏng) và `JWT_SECRET` mạnh; gắn xác minh Google/Facebook, cổng thanh toán và Apple/Google; chạy sau HTTPS; đặt `TRUST_PROXY`; thay `cors()` bằng danh sách origin cần thiết; thêm job xóa dữ liệu thật và theo dõi hết hạn giữ chỗ; xem lại schema mở rộng với backend team (xem `HealMata_schema_extension_ghi_chu.md`).
