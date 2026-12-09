# Đề xuất mở rộng schema PostgreSQL theo hợp đồng API của app (migration 000009–000018)

**Trạng thái: đề xuất của phía Frontend, chưa được Backend Team xác nhận.** Tên bảng, cột và ràng buộc có thể đổi. Nguồn là các giả định API trong `docs/*-api-assumptions.md` của HealMata_FE và các DTO trong `src/features/*/types`.

## Gồm những gì
| File | Nội dung |
|---|---|
| `HealMata_schema_extension_10_migrations.sql` | 10 migration (000009–000018): **30 bảng mới**, 1 view, 1 sequence, 1 cột mới (`users.email_verified_at`). Chạy lại an toàn (`IF NOT EXISTS`). Chỉ chứa cấu trúc, không có dữ liệu |
| `HealMata_schema_extension_down.sql` | Hoàn tác (xóa 30 bảng mới, view, sequence, cột). **Chỉ dùng trên database local** |
| file này | Ánh xạ hợp đồng → bảng, điểm khác với schema gốc, câu hỏi cho backend |

## Cách chạy (PowerShell, database local)
```powershell
psql -U postgres -d healmata_local -f HealMata_schema_8_migrations.sql
psql -U postgres -d healmata_local -f HealMata_schema_extension_10_migrations.sql
```
Làm lại từ đầu: `HealMata_schema_extension_down.sql`, rồi chạy lại file mở rộng. Không chạy trên production khi chưa được backend cho phép.

## Ánh xạ hợp đồng → bảng
| Migration | Flow | Bảng mới | Hợp đồng app dùng |
|---|---|---|---|
| 000009 | 01, 08 | `audit_events`, `notification_devices`; cột `users.email_verified_at` | đăng ký, xác minh email (`email_verified`); thiết bị nhận nhắc; audit dùng chung |
| 000010 | 03 | `dose_events`, view `v_dose_latest_event` | `CONFIRM_TAKEN`, `AMEND_TAKEN`, `RETRACT_CONFIRMATION`; lịch sử lần dùng |
| 000011 | 04 | `health_records`, `health_record_revisions`, `health_checkin_answers` | bản ghi sức khỏe, hiệu chỉnh, đáp án hỏi đáp theo mã |
| 000012 | 05–07 | `invitations`, `access_grants`, `access_grant_revisions` | lời mời, quyền chia sẻ, giảm quyền, thu hồi, rời quyền |
| 000013 | 11 | `care_tasks`, `care_task_handoffs`, `care_task_events` | việc chăm sóc, bàn giao, dòng thời gian |
| 000014 | 13 | `plus_transactions`, `plus_entitlements` | mua, xác minh, hủy gia hạn, khôi phục Family Plus |
| 000015 | 10 | `account_deletion_requests` | yêu cầu xóa tài khoản và theo dõi (không cần Bearer) |
| 000016 | 14–15 | `doctors`, `doctor_slot_templates`, `booking_holds`, `booking_payments`, `bookings`, `booking_refunds`, `booking_events` | bác sĩ, khung giờ, giữ chỗ, thanh toán, lịch, đổi, hủy, hoàn tiền |
| 000017 | 16 | `consult_packets`, `consult_packet_revisions`, `consult_sessions`, `consult_documents`, `consult_document_versions` | packet, phiên tư vấn, xác nhận dịch vụ, tài liệu |
| 000018 | 17 | `support_cases`, `support_case_events`, `support_case_appeals` | phản ánh, bổ sung, kháng nghị (mã ca `CASE-0001` sinh từ sequence) |

Sổ Idempotency-Key dùng lại bảng `operations` có sẵn. Giá trị `resource_scope` đề nghị cho các lệnh mới ghi ở đầu file SQL.

## Quy tắc đã khóa ở tầng database (ngoài khóa ngoại)
- **Trạng thái nhất quán:** lịch (`bookings`), phiên tư vấn, tài liệu, quyền chia sẻ, yêu cầu hoàn tiền, yêu cầu xóa tài khoản, quyền lợi Plus có CHECK để không lưu tổ hợp vô lý (ví dụ `CONFIRMED` mà thiếu `confirmed_at`; `COMPLETE` khi còn kho chưa xử lý).
- **Chống trùng bằng chỉ mục một phần:** một khung giờ chỉ có một giữ chỗ `HELD` và một lịch `PENDING/CONFIRMED`; một tài khoản chỉ giữ một chỗ; một lời mời mở cho mỗi email (không phân biệt hoa thường); một quyền `ACTIVE` cho mỗi người nhận trên mỗi hồ sơ; một yêu cầu bàn giao đang chờ cho mỗi việc; một yêu cầu xóa đang xử lý cho mỗi tài khoản.
- **Mỗi thao tác đúng một lần:** một giữ chỗ chỉ một thanh toán và một lịch; một lịch chỉ một yêu cầu hoàn; mỗi quyết định chỉ một kháng nghị; giao dịch cửa hàng duy nhất theo (nhà cung cấp, mã giao dịch).
- **Dữ liệu theo hợp đồng:** huyết áp lưu hai số (người dùng thấy "118 / 76"); lý do bắt buộc khi hiệu chỉnh (sức khỏe, lần dùng, tài liệu từ phiên bản 2); packet chia sẻ phải có phạm vi, và `REPORT` đi cùng mã báo cáo.

## Quy tắc để API kiểm (không đặt ở CHECK)
Phụ thuộc giữa các scope (ví dụ `edit` cần `write`), không mời chính tài khoản mình, ai được kháng nghị, `reported_taken_at` không ở tương lai, giữ chỗ hết hạn sau 5 phút (cần job hoặc xử lý khi đọc để chuyển `HELD` thành `EXPIRED`; chỉ mục khóa khung giờ chỉ tính dòng `HELD`), chính sách đổi hoặc hủy trước 2 giờ, tính `allowed_actions` và `my_role` theo người gọi.

## Khác với 8 migration gốc (có chủ ý)
1. **Bảng tiền và chứng từ dùng `ON DELETE RESTRICT`** (thanh toán, lịch, hoàn tiền, giao dịch Plus, ca hỗ trợ) thay vì `CASCADE`, để xóa người dùng không làm mất chứng từ. Hệ quả: xóa vật lý người dùng hoặc hồ sơ còn lịch sẽ bị chặn; cần dùng `users.status = 'deleted'` (xóa mềm) và chốt chính sách giữ lại khi làm luồng xóa tài khoản.
2. **Mảng `TEXT[]`** cho `scopes` (quyền chia sẻ) và `scope`/`report_ids` (packet), có CHECK giá trị hợp lệ. Nếu backend muốn chuẩn hóa thành bảng con thì đổi được.
3. **Mã công khai dạng chuỗi:** `bookings.id` (ví dụ `HM-2810-042`, backend sinh) và `support_cases.id` (`CASE-0001`) theo tiền lệ `dose_occurrences.id` là `VARCHAR`.

## Cố ý không có trong đề xuất
- **Báo cáo (Flow 12), lời nhắc thuốc (Flow 08), nhắc phối hợp (Flow 11), tùy chọn riêng của app:** đang chỉ nằm trên máy, chưa có hợp đồng server.
- **Xuất dữ liệu (Flow 10):** app dựng tệp trên máy, không có bảng.
- **Phía nhân viên, tài chính, bác sĩ** (Flow 18: đối soát, chi trả, sao kê nhà cung cấp; duyệt ca hỗ trợ): không thuộc app người dùng. `booking_payments`, `booking_refunds`, `plus_transactions` là chỗ để các luồng đó bám vào sau.
- **Ngân hàng câu hỏi có phiên bản:** app dùng bộ cố định `demo-1`; mới lưu `questionnaire_version` và mã đáp án.

## Câu hỏi cần backend/BA chốt
1. **Báo cáo trong packet tư vấn:** báo cáo đã lưu hiện chỉ nằm trên máy người dùng, nên `consult_packets.report_ids` mới chỉ là danh sách mã. Cần quyết định tải nội dung báo cáo lên server khi chia sẻ, hoặc chuyển báo cáo về server.
2. **Mã lời mời** (`invitations.code`): lưu mã gốc để người gửi xem lại được, hay chỉ lưu hash và hiển thị một lần?
3. **Biên nhận cửa hàng:** chỉ lưu hash (`receipt_hash`) hay phải giữ biên nhận gốc để đối soát với Apple, Google?
4. **Bác sĩ:** nguồn dữ liệu thật (bảng `doctors` này hay hệ thống khác), tài khoản bác sĩ có thuộc `users` không (`doctors.account_id`), khung giờ theo mẫu cố định hay theo lịch làm việc từng ngày.
5. **Nhân viên hỗ trợ:** `support_case_events.actor_account_id` trỏ tới `users`; nhân viên có phải tài khoản `users` không?
6. **Chính sách giữ lại khi xóa tài khoản:** dữ liệu tiền và chứng từ giữ bao lâu, ai gỡ liên kết; hiện đang chặn xóa vật lý (xem mục "Khác với schema gốc").
7. **Mức hoàn tiền sau mốc 2 giờ:** chưa có trong schema vì chưa có quy tắc; `booking_refunds.amount_vnd` chấp nhận bất kỳ số không âm.
8. **Hồ sơ của người được chia sẻ:** ánh xạ `access_grants` với `/profiles` (danh sách hồ sơ gồm cả hồ sơ được chia sẻ) vẫn là câu hỏi mở ở `docs/backend-integration.md`.

## Đã kiểm chứng
Trên PostgreSQL 16, database `healmata_local` dựng từ `HealMata_schema_8_migrations.sql` và `HealMata_demo_seed.sql`:
- Chạy file mở rộng 2 lần liên tiếp không lỗi; số bảng từ 10 lên 40; dữ liệu seed (5 người dùng, 25 lần dùng thuốc, 7 thao tác) không đổi.
- **110 phép kiểm ràng buộc đều đạt** (chạy trong transaction rồi hủy). Gồm các trường hợp phải bị chặn (thiếu lý do hiệu chỉnh, trùng giữ chỗ, hai quyền `ACTIVE`, hủy lịch đã xác nhận rồi đặt lại khung giờ đó, kháng nghị lần hai...) và các trường hợp hợp lệ liền kề.
- Rollback đưa về đúng 10 bảng gốc, dữ liệu seed nguyên vẹn; chạy rollback hai lần và chạy lại mở rộng đều không lỗi.
- Phép kiểm này phát hiện một lỗi thật trong bản nháp đầu (ràng buộc `ck_bookings_state` chặn việc hủy lịch đã xác nhận); đã sửa trước khi giao.

**Chưa kiểm chứng:** chạy trên backend thật (chưa có code backend để nối), hiệu năng với dữ liệu lớn, và việc backend team chấp nhận tên cột. Cần so lại với các hợp đồng thực khi backend chốt.
