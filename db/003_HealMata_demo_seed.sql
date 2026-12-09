-- HealMata - Local-only seed dữ liệu minh họa cho 10 bảng từ 8 migration SQL.
-- Đây KHÔNG phải dữ liệu máy chủ Render và KHÔNG dùng để đăng nhập vào backend thật.
-- Tất cả tên, e-mail (miền .test), ID, giá trị thuốc, token hash và OTP đều là dữ liệu mẫu giả.
-- password_hash = NULL: script chỉ mô phỏng cấu trúc dữ liệu, không thiết lập mật khẩu đăng nhập.
-- Không chứa thông tin sức khỏe thật; không gửi lên production.
-- Chạy 01_HealMata_schema.sql trước và chỉ dùng database healmata_local.
-- Chạy lại an toàn: ON CONFLICT DO NOTHING; không xóa bản ghi.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'healmata_local' THEN
    RAISE EXCEPTION 'Hãy chạy script này trong database healmata_local, hiện tại: %', current_database();
  END IF;
END $$;
SET LOCAL search_path TO public;

-- users: 5 dòng mẫu
INSERT INTO users (id, full_name, email, phone, password_hash, status, first_setup_completed, created_at) VALUES
    ('8f26d6ee-b6f1-5df1-b92b-b12f46f04a0c', 'Ngọc Mai', 'mai@healmata.example.test', NULL, NULL, 'active', TRUE, '2026-10-15 08:20:00+07'),
    ('d2882c31-81b9-503b-963c-5a03418e4f2c', 'Minh Trần', 'minh@healmata.example.test', NULL, NULL, 'active', TRUE, '2026-10-16 09:10:00+07'),
    ('b54ef942-47fc-5329-a5a9-592d0e25c15c', 'Lan Nguyễn', 'lan@healmata.example.test', NULL, NULL, 'active', TRUE, '2026-10-17 09:10:00+07'),
    ('e80c4745-39c2-5ea2-b419-8ec273a8c206', 'Hoa Phạm', 'hoa@healmata.example.test', NULL, NULL, 'active', TRUE, '2026-11-01 09:10:00+07'),
    ('651ab331-f10b-54ed-832b-481a34cd7325', 'Linh Đỗ', 'linh@healmata.example.test', NULL, NULL, 'active', FALSE, '2026-11-27 08:30:00+07')
ON CONFLICT DO NOTHING;

-- social_accounts: 3 dòng mẫu
INSERT INTO social_accounts (id, user_id, provider, provider_user_id, provider_email, created_at) VALUES
    ('9455f355-3809-5c96-a5b0-ed391d87e4ed', '8f26d6ee-b6f1-5df1-b92b-b12f46f04a0c', 'google', 'demo-google-mai-0001', 'mai@healmata.example.test', '2026-11-04 10:00:00+07'),
    ('bea4e7c5-817a-5d78-8227-0486903cff7d', 'd2882c31-81b9-503b-963c-5a03418e4f2c', 'facebook', 'demo-facebook-minh-0001', 'minh@healmata.example.test', '2026-11-04 10:00:00+07'),
    ('b0deb92f-e6ec-5de4-ba71-deef94aa3f6e', 'b54ef942-47fc-5329-a5a9-592d0e25c15c', 'google', 'demo-google-lan-0001', 'lan@healmata.example.test', '2026-11-04 10:00:00+07')
ON CONFLICT DO NOTHING;

-- refresh_tokens: 4 dòng mẫu
INSERT INTO refresh_tokens (id, user_id, token_hash, device_id, expires_at, revoked_at, created_at) VALUES
    ('19c0d210-a633-5c6b-b351-81cea98314d5', '8f26d6ee-b6f1-5df1-b92b-b12f46f04a0c', 'bfba82312504307662abd80c3c25f5e4ec3204f50242f9f50c5ccf5f1928e6dd', 'demo-device-mai', '2026-12-30 18:00:00+07', NULL, '2026-11-24 08:30:00+07'),
    ('17aeea5f-20b6-50d1-bd01-00f8dc5aa730', 'd2882c31-81b9-503b-963c-5a03418e4f2c', '0cb270ddfe8edd7e63df11808b1457c540442c9e1d877ffd48ae859d9af6fab8', 'demo-device-minh', '2026-12-30 18:00:00+07', NULL, '2026-11-24 08:30:00+07'),
    ('1074b626-148f-521a-92fa-5810414ab96c', 'b54ef942-47fc-5329-a5a9-592d0e25c15c', 'a388892370b40e6f0f939e1cd178bdb80c30131cf6230486e37bc0e73bbf3a5f', 'demo-device-lan', '2026-12-30 18:00:00+07', NULL, '2026-11-24 08:30:00+07'),
    ('ea544b86-9c6c-5374-a6f8-41223b778045', 'e80c4745-39c2-5ea2-b419-8ec273a8c206', '2070683e5ac3792bc57470982faeddeeac2f7e667a66c0fbcdade1f82a791269', 'demo-device-hoa', '2026-12-30 18:00:00+07', NULL, '2026-11-24 08:30:00+07')
ON CONFLICT DO NOTHING;

-- otp_requests: 4 dòng mẫu
INSERT INTO otp_requests (id, identifier, otp_hash, purpose, attempts, expires_at, verified_at, created_at) VALUES
    ('0e19cfdd-598b-5405-a7c0-944c15a2dd99', 'mai@healmata.example.test', '6ce97a1fbb2b8ade25fcd89d78b0954db26a7c50c8630c076f0be54592a9f1df', 'VERIFY_EMAIL', 1, '2026-11-28 20:00:00+07', '2026-11-28 18:30:00+07', '2026-11-28 18:00:00+07'),
    ('fabd82b3-ca45-5080-b630-37f9b030450a', 'linh@healmata.example.test', '7d27100c31f2cd86d2720bcc2566d353f4a4517326e8bd90f4f2fa7b9d642582', 'VERIFY_EMAIL', 0, '2026-11-28 20:00:00+07', NULL, '2026-11-28 18:00:00+07'),
    ('1d478162-76f8-56ac-83e9-9ef2328c071d', 'hoa@healmata.example.test', 'cab271873e5865da45dfab15168465776940f54bf8dd6971aa39c00ba8e0e9e7', 'RECOVER_PASSWORD', 1, '2026-11-28 20:00:00+07', '2026-11-28 18:30:00+07', '2026-11-28 18:00:00+07'),
    ('b717d0dd-e1e4-5c3a-bc14-0cd4b096bae0', 'minh@healmata.example.test', '4bf7ee6a985cc508631b5b964760a0c7064243a539add6671b041a87b6935bd7', 'RECOVER_PASSWORD', 2, '2026-11-28 20:00:00+07', NULL, '2026-11-28 18:00:00+07')
ON CONFLICT DO NOTHING;

-- user_sessions: 4 dòng mẫu
INSERT INTO user_sessions (id, user_id, refresh_token_id, device_id, platform, ip_address, user_agent, last_active_at, revoked_at, created_at) VALUES
    ('94c362af-6f0a-5e1e-a9d4-84ad430d42ca', '8f26d6ee-b6f1-5df1-b92b-b12f46f04a0c', '19c0d210-a633-5c6b-b351-81cea98314d5', 'demo-device-mai', 'android', NULL, 'HealMata/Demo-Local', '2026-11-28 18:45:00+07', NULL, '2026-11-24 08:30:00+07'),
    ('70677b91-0fab-5030-b92f-0d02ff2e708d', 'd2882c31-81b9-503b-963c-5a03418e4f2c', '17aeea5f-20b6-50d1-bd01-00f8dc5aa730', 'demo-device-minh', 'ios', NULL, 'HealMata/Demo-Local', '2026-11-28 18:45:00+07', NULL, '2026-11-24 08:30:00+07'),
    ('6ee74fe2-5e4f-5975-b10e-af437e09c60f', 'b54ef942-47fc-5329-a5a9-592d0e25c15c', '1074b626-148f-521a-92fa-5810414ab96c', 'demo-device-lan', 'ios', NULL, 'HealMata/Demo-Local', '2026-11-28 18:45:00+07', NULL, '2026-11-24 08:30:00+07'),
    ('5c5fa6c0-aa87-5de5-9177-04e436d0d0a9', 'e80c4745-39c2-5ea2-b419-8ec273a8c206', 'ea544b86-9c6c-5374-a6f8-41223b778045', 'demo-device-hoa', 'android', NULL, 'HealMata/Demo-Local', '2026-11-28 18:45:00+07', NULL, '2026-11-24 08:30:00+07')
ON CONFLICT DO NOTHING;

-- profiles: 6 dòng mẫu
INSERT INTO profiles (id, owner_account_id, display_name, timezone, created_at) VALUES
    ('c85e5188-b1a2-54d5-9331-e72e636123be', '8f26d6ee-b6f1-5df1-b92b-b12f46f04a0c', 'Ngọc Mai', 'Asia/Ho_Chi_Minh', '2026-10-19 09:00:00+07'),
    ('4883454a-d579-5036-aba4-786fd4839129', '8f26d6ee-b6f1-5df1-b92b-b12f46f04a0c', 'Mẹ - Bà Lan', 'Asia/Ho_Chi_Minh', '2026-10-19 09:00:00+07'),
    ('3b3a8512-8b31-5522-a305-96be4ef3b266', 'd2882c31-81b9-503b-963c-5a03418e4f2c', 'Minh Trần', 'Asia/Ho_Chi_Minh', '2026-10-19 09:00:00+07'),
    ('7db4851a-7818-5c1c-8f8a-6ab7ca7558ab', 'b54ef942-47fc-5329-a5a9-592d0e25c15c', 'Lan Nguyễn', 'Asia/Ho_Chi_Minh', '2026-10-19 09:00:00+07'),
    ('75cd82f8-d2fb-5a57-b438-23414599bc06', 'e80c4745-39c2-5ea2-b419-8ec273a8c206', 'Hoa Phạm', 'Asia/Ho_Chi_Minh', '2026-10-19 09:00:00+07'),
    ('bbdb9505-2106-5eaf-aea6-3ab357473453', '651ab331-f10b-54ed-832b-481a34cd7325', 'Linh Đỗ', 'Asia/Ho_Chi_Minh', '2026-10-19 09:00:00+07')
ON CONFLICT DO NOTHING;

-- medication_schedules: 8 dòng mẫu
INSERT INTO medication_schedules (id, profile_id, current_version, status, created_at, updated_at) VALUES
    ('27126020-79e5-57d3-878f-11195d8521a3', 'c85e5188-b1a2-54d5-9331-e72e636123be', 2, 'ACTIVE', '2026-11-20 07:00:00+07', '2026-11-28 07:30:00+07'),
    ('d6a08b2b-d210-52b4-b2c5-b89824e32cd4', 'c85e5188-b1a2-54d5-9331-e72e636123be', 1, 'ACTIVE', '2026-11-20 07:00:00+07', '2026-11-28 07:30:00+07'),
    ('7e6a7b75-1299-58ec-938e-b2819d4545a7', 'c85e5188-b1a2-54d5-9331-e72e636123be', 1, 'ACTIVE', '2026-11-20 07:00:00+07', '2026-11-28 07:30:00+07'),
    ('e7b63354-06ed-5170-9a0a-246ffddb6307', '4883454a-d579-5036-aba4-786fd4839129', 1, 'ACTIVE', '2026-11-20 07:00:00+07', '2026-11-28 07:30:00+07'),
    ('f408bc64-5e2c-5228-a77d-989aa1d20a8e', '3b3a8512-8b31-5522-a305-96be4ef3b266', 1, 'ACTIVE', '2026-11-20 07:00:00+07', '2026-11-28 07:30:00+07'),
    ('79c999ab-e852-55d2-9240-7d418b00e988', '7db4851a-7818-5c1c-8f8a-6ab7ca7558ab', 2, 'ACTIVE', '2026-11-20 07:00:00+07', '2026-11-28 07:30:00+07'),
    ('d5de5c90-6e65-5a9b-aec1-eaaf1e573b83', '75cd82f8-d2fb-5a57-b438-23414599bc06', 2, 'STOPPED', '2026-11-20 07:00:00+07', '2026-11-28 07:30:00+07'),
    ('95f15efc-eb07-5686-a22d-5e7b9d7f7e1e', '75cd82f8-d2fb-5a57-b438-23414599bc06', 1, 'ACTIVE', '2026-11-20 07:00:00+07', '2026-11-28 07:30:00+07')
ON CONFLICT DO NOTHING;

-- schedule_revisions: 11 dòng mẫu
INSERT INTO schedule_revisions (id, schedule_id, version, effective_at, medication_name, instructions, recurrence_type, recurrence_rule, timezone, actor_account_id, created_at) VALUES
    ('ebdb48c8-3a8b-5306-a505-62ee20a1ed2a', '27126020-79e5-57d3-878f-11195d8521a3', 1, '2026-11-20 07:00:00+07', 'Amlodipine 5 mg', 'Sau bữa sáng; theo đơn bác sĩ', 'DAILY', '{"end_date": "2026-12-20", "local_times": ["07:30"], "start_date": "2026-11-20", "type": "DAILY"}'::jsonb, 'Asia/Ho_Chi_Minh', '8f26d6ee-b6f1-5df1-b92b-b12f46f04a0c', '2026-11-20 07:00:00+07'),
    ('05e88625-b6a6-57ad-a901-bf972c0ca1a0', '27126020-79e5-57d3-878f-11195d8521a3', 2, '2026-11-25 10:00:00+07', 'Amlodipine 5 mg', 'Sau bữa sáng; theo đơn bác sĩ', 'DAILY', '{"end_date": "2026-12-20", "local_times": ["08:00"], "start_date": "2026-11-20", "type": "DAILY"}'::jsonb, 'Asia/Ho_Chi_Minh', '8f26d6ee-b6f1-5df1-b92b-b12f46f04a0c', '2026-11-25 10:00:00+07'),
    ('a7f569d4-4f7b-5cf5-9534-bedb03f8934b', 'd6a08b2b-d210-52b4-b2c5-b89824e32cd4', 1, '2026-11-20 07:00:00+07', 'Vitamin C 500 mg', 'Sau bữa ăn', 'WEEKDAYS', '{"days_of_week": [1, 2, 3, 4, 5], "local_times": ["09:00"], "start_date": "2026-11-20", "type": "WEEKDAYS"}'::jsonb, 'Asia/Ho_Chi_Minh', '8f26d6ee-b6f1-5df1-b92b-b12f46f04a0c', '2026-11-20 07:00:00+07'),
    ('47006c4d-eebf-59f2-b477-c62b29efb282', '7e6a7b75-1299-58ec-938e-b2819d4545a7', 1, '2026-11-20 07:00:00+07', 'Thuốc mẫu dùng một lần', 'Ví dụ minh họa theo lịch', 'ONE_TIME', '{"local_times": ["21:00"], "start_date": "2026-11-27", "type": "ONE_TIME"}'::jsonb, 'Asia/Ho_Chi_Minh', '8f26d6ee-b6f1-5df1-b92b-b12f46f04a0c', '2026-11-20 07:00:00+07'),
    ('1e1a77fb-2f38-52ba-b3c1-833dde3dfb87', 'e7b63354-06ed-5170-9a0a-246ffddb6307', 1, '2026-11-20 07:00:00+07', 'Canxi 600 mg', 'Uống cùng nước sau ăn', 'DAILY', '{"local_times": ["07:30", "19:30"], "start_date": "2026-11-20", "type": "DAILY"}'::jsonb, 'Asia/Ho_Chi_Minh', '8f26d6ee-b6f1-5df1-b92b-b12f46f04a0c', '2026-11-20 07:00:00+07'),
    ('fd6f0886-400f-5acc-80d4-fa8bb7994c87', 'f408bc64-5e2c-5228-a77d-989aa1d20a8e', 1, '2026-11-20 07:00:00+07', 'Vitamin D3', 'Sử dụng theo hướng dẫn trên nhãn', 'DAILY', '{"local_times": ["08:15"], "start_date": "2026-11-20", "type": "DAILY"}'::jsonb, 'Asia/Ho_Chi_Minh', 'd2882c31-81b9-503b-963c-5a03418e4f2c', '2026-11-20 07:00:00+07'),
    ('39fe9ac1-55d4-59f3-bd5c-903ec0b0aac0', '79c999ab-e852-55d2-9240-7d418b00e988', 1, '2026-11-20 07:00:00+07', 'Omega-3 (mẫu)', 'Sau bữa tối', 'DAILY', '{"local_times": ["19:30"], "start_date": "2026-11-20", "type": "DAILY"}'::jsonb, 'Asia/Ho_Chi_Minh', 'b54ef942-47fc-5329-a5a9-592d0e25c15c', '2026-11-20 07:00:00+07'),
    ('af5676b1-6da0-5b5f-a3be-58bc0e687292', '79c999ab-e852-55d2-9240-7d418b00e988', 2, '2026-11-25 10:00:00+07', 'Omega-3 (mẫu)', 'Sau bữa tối', 'DAILY', '{"local_times": ["20:15"], "start_date": "2026-11-20", "type": "DAILY"}'::jsonb, 'Asia/Ho_Chi_Minh', 'b54ef942-47fc-5329-a5a9-592d0e25c15c', '2026-11-25 10:00:00+07'),
    ('70118b3f-cbd4-5d26-9a67-6212bbcb9065', 'd5de5c90-6e65-5a9b-aec1-eaaf1e573b83', 1, '2026-11-20 07:00:00+07', 'Thuốc mẫu đã dừng', 'Đã kết thúc liệu trình', 'WEEKDAYS', '{"days_of_week": [1, 2, 3, 4, 5], "end_date": "2026-11-25", "local_times": ["06:45"], "start_date": "2026-11-01", "type": "WEEKDAYS"}'::jsonb, 'Asia/Ho_Chi_Minh', 'e80c4745-39c2-5ea2-b419-8ec273a8c206', '2026-11-20 07:00:00+07'),
    ('2002d3e9-96cc-599d-a5f0-a2a405d6d2ea', 'd5de5c90-6e65-5a9b-aec1-eaaf1e573b83', 2, '2026-11-25 10:00:00+07', 'Thuốc mẫu đã dừng', 'Đã kết thúc liệu trình', 'WEEKDAYS', '{"days_of_week": [1, 2, 3, 4, 5], "end_date": "2026-11-25", "local_times": ["06:45"], "start_date": "2026-11-01", "type": "WEEKDAYS"}'::jsonb, 'Asia/Ho_Chi_Minh', 'e80c4745-39c2-5ea2-b419-8ec273a8c206', '2026-11-25 10:00:00+07'),
    ('72d6e322-8e06-5e7e-aa30-7e74c7a89dc9', '95f15efc-eb07-5686-a22d-5e7b9d7f7e1e', 1, '2026-11-20 07:00:00+07', 'Magie (mẫu)', 'Sau bữa tối', 'DAILY', '{"local_times": ["21:00"], "start_date": "2026-11-24", "type": "DAILY"}'::jsonb, 'Asia/Ho_Chi_Minh', 'e80c4745-39c2-5ea2-b419-8ec273a8c206', '2026-11-20 07:00:00+07')
ON CONFLICT DO NOTHING;

-- dose_occurrences: 25 dòng mẫu
INSERT INTO dose_occurrences (id, schedule_id, schedule_version, profile_id, scheduled_at, timezone, status, version, created_at) VALUES
    ('demo-sch-mai-bp-2026-11-26-0800', '27126020-79e5-57d3-878f-11195d8521a3', 2, 'c85e5188-b1a2-54d5-9331-e72e636123be', '2026-11-26 08:00:00+07', 'Asia/Ho_Chi_Minh', 'TAKEN', 2, '2026-11-20 07:05:00+07'),
    ('demo-sch-mai-bp-2026-11-27-0800', '27126020-79e5-57d3-878f-11195d8521a3', 2, 'c85e5188-b1a2-54d5-9331-e72e636123be', '2026-11-27 08:00:00+07', 'Asia/Ho_Chi_Minh', 'SKIPPED', 2, '2026-11-20 07:05:00+07'),
    ('demo-sch-mai-bp-2026-11-28-0800', '27126020-79e5-57d3-878f-11195d8521a3', 2, 'c85e5188-b1a2-54d5-9331-e72e636123be', '2026-11-28 08:00:00+07', 'Asia/Ho_Chi_Minh', 'TAKEN', 2, '2026-11-20 07:05:00+07'),
    ('demo-sch-mai-bp-2026-11-29-0800', '27126020-79e5-57d3-878f-11195d8521a3', 2, 'c85e5188-b1a2-54d5-9331-e72e636123be', '2026-11-29 08:00:00+07', 'Asia/Ho_Chi_Minh', 'PENDING', 1, '2026-11-20 07:05:00+07'),
    ('demo-sch-mai-bp-2026-11-30-0800', '27126020-79e5-57d3-878f-11195d8521a3', 2, 'c85e5188-b1a2-54d5-9331-e72e636123be', '2026-11-30 08:00:00+07', 'Asia/Ho_Chi_Minh', 'PENDING', 1, '2026-11-20 07:05:00+07'),
    ('demo-sch-mai-vitamin-2026-11-26-0900', 'd6a08b2b-d210-52b4-b2c5-b89824e32cd4', 1, 'c85e5188-b1a2-54d5-9331-e72e636123be', '2026-11-26 09:00:00+07', 'Asia/Ho_Chi_Minh', 'TAKEN', 2, '2026-11-20 07:05:00+07'),
    ('demo-sch-mai-vitamin-2026-11-27-0900', 'd6a08b2b-d210-52b4-b2c5-b89824e32cd4', 1, 'c85e5188-b1a2-54d5-9331-e72e636123be', '2026-11-27 09:00:00+07', 'Asia/Ho_Chi_Minh', 'TAKEN', 2, '2026-11-20 07:05:00+07'),
    ('demo-sch-mai-vitamin-2026-11-30-0900', 'd6a08b2b-d210-52b4-b2c5-b89824e32cd4', 1, 'c85e5188-b1a2-54d5-9331-e72e636123be', '2026-11-30 09:00:00+07', 'Asia/Ho_Chi_Minh', 'PENDING', 1, '2026-11-20 07:05:00+07'),
    ('demo-sch-mai-once-2026-11-27-2100', '7e6a7b75-1299-58ec-938e-b2819d4545a7', 1, 'c85e5188-b1a2-54d5-9331-e72e636123be', '2026-11-27 21:00:00+07', 'Asia/Ho_Chi_Minh', 'TAKEN', 2, '2026-11-20 07:05:00+07'),
    ('demo-sch-mother-calcium-2026-11-27-0730', 'e7b63354-06ed-5170-9a0a-246ffddb6307', 1, '4883454a-d579-5036-aba4-786fd4839129', '2026-11-27 07:30:00+07', 'Asia/Ho_Chi_Minh', 'TAKEN', 2, '2026-11-20 07:05:00+07'),
    ('demo-sch-mother-calcium-2026-11-27-1930', 'e7b63354-06ed-5170-9a0a-246ffddb6307', 1, '4883454a-d579-5036-aba4-786fd4839129', '2026-11-27 19:30:00+07', 'Asia/Ho_Chi_Minh', 'SKIPPED', 2, '2026-11-20 07:05:00+07'),
    ('demo-sch-mother-calcium-2026-11-28-0730', 'e7b63354-06ed-5170-9a0a-246ffddb6307', 1, '4883454a-d579-5036-aba4-786fd4839129', '2026-11-28 07:30:00+07', 'Asia/Ho_Chi_Minh', 'PENDING', 1, '2026-11-20 07:05:00+07'),
    ('demo-sch-mother-calcium-2026-11-28-1930', 'e7b63354-06ed-5170-9a0a-246ffddb6307', 1, '4883454a-d579-5036-aba4-786fd4839129', '2026-11-28 19:30:00+07', 'Asia/Ho_Chi_Minh', 'PENDING', 1, '2026-11-20 07:05:00+07'),
    ('demo-sch-minh-vitamind-2026-11-27-0815', 'f408bc64-5e2c-5228-a77d-989aa1d20a8e', 1, '3b3a8512-8b31-5522-a305-96be4ef3b266', '2026-11-27 08:15:00+07', 'Asia/Ho_Chi_Minh', 'TAKEN', 2, '2026-11-20 07:05:00+07'),
    ('demo-sch-minh-vitamind-2026-11-28-0815', 'f408bc64-5e2c-5228-a77d-989aa1d20a8e', 1, '3b3a8512-8b31-5522-a305-96be4ef3b266', '2026-11-28 08:15:00+07', 'Asia/Ho_Chi_Minh', 'PENDING', 1, '2026-11-20 07:05:00+07'),
    ('demo-sch-minh-vitamind-2026-11-29-0815', 'f408bc64-5e2c-5228-a77d-989aa1d20a8e', 1, '3b3a8512-8b31-5522-a305-96be4ef3b266', '2026-11-29 08:15:00+07', 'Asia/Ho_Chi_Minh', 'PENDING', 1, '2026-11-20 07:05:00+07'),
    ('demo-sch-lan-omega-2026-11-27-2015', '79c999ab-e852-55d2-9240-7d418b00e988', 2, '7db4851a-7818-5c1c-8f8a-6ab7ca7558ab', '2026-11-27 20:15:00+07', 'Asia/Ho_Chi_Minh', 'TAKEN', 2, '2026-11-20 07:05:00+07'),
    ('demo-sch-lan-omega-2026-11-28-2015', '79c999ab-e852-55d2-9240-7d418b00e988', 2, '7db4851a-7818-5c1c-8f8a-6ab7ca7558ab', '2026-11-28 20:15:00+07', 'Asia/Ho_Chi_Minh', 'PENDING', 1, '2026-11-20 07:05:00+07'),
    ('demo-sch-lan-omega-2026-11-29-2015', '79c999ab-e852-55d2-9240-7d418b00e988', 2, '7db4851a-7818-5c1c-8f8a-6ab7ca7558ab', '2026-11-29 20:15:00+07', 'Asia/Ho_Chi_Minh', 'PENDING', 1, '2026-11-20 07:05:00+07'),
    ('demo-sch-hoa-stopped-2026-11-21-0645', 'd5de5c90-6e65-5a9b-aec1-eaaf1e573b83', 2, '75cd82f8-d2fb-5a57-b438-23414599bc06', '2026-11-21 06:45:00+07', 'Asia/Ho_Chi_Minh', 'TAKEN', 2, '2026-11-20 07:05:00+07'),
    ('demo-sch-hoa-stopped-2026-11-24-0645', 'd5de5c90-6e65-5a9b-aec1-eaaf1e573b83', 2, '75cd82f8-d2fb-5a57-b438-23414599bc06', '2026-11-24 06:45:00+07', 'Asia/Ho_Chi_Minh', 'SKIPPED', 2, '2026-11-20 07:05:00+07'),
    ('demo-sch-hoa-stopped-2026-11-25-0645', 'd5de5c90-6e65-5a9b-aec1-eaaf1e573b83', 2, '75cd82f8-d2fb-5a57-b438-23414599bc06', '2026-11-25 06:45:00+07', 'Asia/Ho_Chi_Minh', 'TAKEN', 2, '2026-11-20 07:05:00+07'),
    ('demo-sch-hoa-active-2026-11-27-2100', '95f15efc-eb07-5686-a22d-5e7b9d7f7e1e', 1, '75cd82f8-d2fb-5a57-b438-23414599bc06', '2026-11-27 21:00:00+07', 'Asia/Ho_Chi_Minh', 'TAKEN', 2, '2026-11-20 07:05:00+07'),
    ('demo-sch-hoa-active-2026-11-28-2100', '95f15efc-eb07-5686-a22d-5e7b9d7f7e1e', 1, '75cd82f8-d2fb-5a57-b438-23414599bc06', '2026-11-28 21:00:00+07', 'Asia/Ho_Chi_Minh', 'PENDING', 1, '2026-11-20 07:05:00+07'),
    ('demo-sch-hoa-active-2026-11-29-2100', '95f15efc-eb07-5686-a22d-5e7b9d7f7e1e', 1, '75cd82f8-d2fb-5a57-b438-23414599bc06', '2026-11-29 21:00:00+07', 'Asia/Ho_Chi_Minh', 'PENDING', 1, '2026-11-20 07:05:00+07')
ON CONFLICT DO NOTHING;

-- operations: 7 dòng mẫu
INSERT INTO operations (id, actor_account_id, resource_scope, command_type, payload_hash, status, response_payload, created_at) VALUES
    ('demo-op-001', '8f26d6ee-b6f1-5df1-b92b-b12f46f04a0c', 'MEDICATION_SCHEDULE', 'CREATE_SCHEDULE', 'd859f2fc8da5cf848a01f998f8d7e15c1f223ac6e5aacf65a31da5b8036486cd', 'SUCCEEDED', '{"note": "Local sample only; not a real API result", "operation_status": "SUCCEEDED", "schedule_id": "27126020-79e5-57d3-878f-11195d8521a3"}'::jsonb, '2026-11-28 09:00:00+07'),
    ('demo-op-002', '8f26d6ee-b6f1-5df1-b92b-b12f46f04a0c', 'MEDICATION_SCHEDULE', 'UPDATE_SCHEDULE', 'becac43df1893bdbfc59396a568ea68f857a2756fa319e6f950227cceb79c5b9', 'SUCCEEDED', '{"note": "Local sample only; not a real API result", "operation_status": "SUCCEEDED", "schedule_id": "27126020-79e5-57d3-878f-11195d8521a3"}'::jsonb, '2026-11-28 09:00:00+07'),
    ('demo-op-003', '8f26d6ee-b6f1-5df1-b92b-b12f46f04a0c', 'MEDICATION_SCHEDULE', 'CREATE_SCHEDULE', 'a1ff348868ff9073f71d28e38669ff23827c1f44c757d0039b642355cddfed2a', 'SUCCEEDED', '{"note": "Local sample only; not a real API result", "operation_status": "SUCCEEDED", "schedule_id": "d6a08b2b-d210-52b4-b2c5-b89824e32cd4"}'::jsonb, '2026-11-28 09:00:00+07'),
    ('demo-op-004', 'b54ef942-47fc-5329-a5a9-592d0e25c15c', 'MEDICATION_SCHEDULE', 'UPDATE_SCHEDULE', 'e5f75a2164842fda679017ad631f1e9585af6b6605ef0b6cd8582151854e7bfc', 'SUCCEEDED', '{"note": "Local sample only; not a real API result", "operation_status": "SUCCEEDED", "schedule_id": "79c999ab-e852-55d2-9240-7d418b00e988"}'::jsonb, '2026-11-28 09:00:00+07'),
    ('demo-op-005', 'e80c4745-39c2-5ea2-b419-8ec273a8c206', 'MEDICATION_SCHEDULE', 'STOP_SCHEDULE', '66fa9b66c518b3811ab61184db09d172a4b4fa7befd340e0e61648befc6d26eb', 'SUCCEEDED', '{"note": "Local sample only; not a real API result", "operation_status": "SUCCEEDED", "schedule_id": "d5de5c90-6e65-5a9b-aec1-eaaf1e573b83"}'::jsonb, '2026-11-28 09:00:00+07'),
    ('demo-op-006', 'd2882c31-81b9-503b-963c-5a03418e4f2c', 'MEDICATION_SCHEDULE', 'CREATE_SCHEDULE', 'bd297fb269556daee1143dffceedc54bf559ce025d78e424ad5312b004231797', 'SUCCEEDED', '{"note": "Local sample only; not a real API result", "operation_status": "SUCCEEDED", "schedule_id": "f408bc64-5e2c-5228-a77d-989aa1d20a8e"}'::jsonb, '2026-11-28 09:00:00+07'),
    ('demo-op-007', 'e80c4745-39c2-5ea2-b419-8ec273a8c206', 'MEDICATION_SCHEDULE', 'UPDATE_SCHEDULE', 'a0511f883c1a39723cb24f239fdca535241efb499523134e924f2c24907a7046', 'REJECTED', '{"note": "Local sample only; not a real API result", "operation_status": "REJECTED", "schedule_id": "95f15efc-eb07-5686-a22d-5e7b9d7f7e1e"}'::jsonb, '2026-11-28 09:00:00+07')
ON CONFLICT DO NOTHING;

COMMIT;
