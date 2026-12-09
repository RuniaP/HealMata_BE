-- HealMata: DE XUAT mo rong cau truc PostgreSQL (migration 000009 den 000018).
-- Nguon: cac hop dong API ma app dang gia dinh (thu muc docs/*-api-assumptions.md cua HealMata_FE).
-- DAY LA DE XUAT cua phia Frontend, CHUA duoc Backend Team xac nhan. Ten bang, cot va rang buoc co the doi.
-- Chi tao bang, khoa, rang buoc, index, 1 view va 1 sequence; KHONG CHUA du lieu nguoi dung.
-- Chay SAU HealMata_schema_8_migrations.sql, trong database RONG da tao truoc, vi du: healmata_local.
-- Su dung PostgreSQL 13+ (gen_random_uuid() san co). Chay lai an toan (IF NOT EXISTS).
-- KHONG chay tren database production neu chua duoc backend team cho phep.
--
-- Quy uoc giu nguyen tu 8 migration goc: khoa chinh UUID DEFAULT gen_random_uuid(), TIMESTAMPTZ, VARCHAR + CHECK cho trang thai,
-- rang buoc dat ten fk_/uq_/idx_, cot version (INT) cho kiem soat dong thoi (expected_version).
-- Khac voi migration goc (co chu y): bang tien, chung tu va lich su dung ON DELETE RESTRICT thay vi CASCADE de khong mat chung tu khi xoa nguoi dung;
-- tai khoan bi xoa nen dung users.status = 'deleted' (xoa mem), khong DELETE vat ly.
--
-- Gia tri operations.resource_scope de nghi cho cac lenh ghi moi (bang operations co san lam so Idempotency-Key):
--   DOSE, HEALTH_RECORD, FAMILY_INVITATION, ACCESS_GRANT, CARE_TASK, FAMILY_PLUS, ACCOUNT, BOOKING, CONSULT, SUPPORT_CASE.

BEGIN;
SET search_path TO public;

-- ===== 000009_extend_users_audit_devices.up.sql =====
-- Flow 01 (xac minh email) va Flow 08 (thiet bi nhan nhac). audit_events dung chung cho nhieu luong (thu hoi quyen, ...).
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS audit_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_account_id UUID,
    profile_id UUID,
    action VARCHAR(60) NOT NULL,
    resource_type VARCHAR(50) NOT NULL,
    resource_id VARCHAR(64) NOT NULL,
    detail JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_audit_events_actor FOREIGN KEY (actor_account_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT fk_audit_events_profile FOREIGN KEY (profile_id) REFERENCES profiles (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_events_resource ON audit_events (resource_type, resource_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_events_profile ON audit_events (profile_id, created_at);

CREATE TABLE IF NOT EXISTS notification_devices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL,
    device_id VARCHAR(255) NOT NULL,
    platform VARCHAR(50),
    push_token TEXT,
    reminders_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_notification_devices_account FOREIGN KEY (account_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT uq_notification_devices_account_device UNIQUE (account_id, device_id)
);

-- ===== 000010_create_dose_events_table.up.sql =====
-- Flow 03: moi hieu chinh la MOT SU KIEN MOI, ban goc va dau vet giu nguyen. Trang thai hien tai van nam o dose_occurrences.
-- Anh xa app: NOT_REPORTED = PENDING, CONFIRMED = TAKEN. occurrence_version la version cua lan dung SAU su kien nay.
CREATE TABLE IF NOT EXISTS dose_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    occurrence_id VARCHAR(64) NOT NULL,
    profile_id UUID NOT NULL,
    event_type VARCHAR(30) NOT NULL CHECK (event_type IN ('CONFIRM_TAKEN', 'AMEND_TAKEN', 'RETRACT_CONFIRMATION')),
    reported_taken_at TIMESTAMPTZ,
    reason TEXT,
    occurrence_version INT NOT NULL CHECK (occurrence_version >= 1),
    actor_account_id UUID NOT NULL,
    operation_id VARCHAR(64),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_dose_events_occurrence FOREIGN KEY (occurrence_id) REFERENCES dose_occurrences (id) ON DELETE CASCADE,
    CONSTRAINT fk_dose_events_profile FOREIGN KEY (profile_id) REFERENCES profiles (id) ON DELETE CASCADE,
    CONSTRAINT fk_dose_events_actor FOREIGN KEY (actor_account_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT fk_dose_events_operation FOREIGN KEY (actor_account_id, operation_id) REFERENCES operations (actor_account_id, id),
    CONSTRAINT uq_dose_events_version UNIQUE (occurrence_id, occurrence_version),
    CONSTRAINT ck_dose_events_payload CHECK (
        (event_type = 'CONFIRM_TAKEN' AND reported_taken_at IS NOT NULL)
        OR (event_type = 'AMEND_TAKEN' AND reported_taken_at IS NOT NULL AND char_length(btrim(COALESCE(reason, ''))) > 0)
        OR (event_type = 'RETRACT_CONFIRMATION' AND reported_taken_at IS NULL AND char_length(btrim(COALESCE(reason, ''))) > 0)
    )
);

CREATE INDEX IF NOT EXISTS idx_dose_events_occurrence ON dose_events (occurrence_id, occurrence_version);
CREATE INDEX IF NOT EXISTS idx_dose_events_profile_time ON dose_events (profile_id, created_at);

-- Su kien moi nhat cua tung lan dung (gio tu bao hien tai). Sau RETRACT_CONFIRMATION reported_taken_at la NULL.
CREATE OR REPLACE VIEW v_dose_latest_event AS
SELECT DISTINCT ON (occurrence_id)
    occurrence_id, event_type, reported_taken_at, reason, actor_account_id, occurrence_version, created_at
FROM dose_events
ORDER BY occurrence_id, occurrence_version DESC;

-- ===== 000011_create_health_tables.up.sql =====
-- Flow 04: ban ghi suc khoe, lich su hieu chinh va dap an hoi dap. Huyet ap luu hai so (tam thu, tam truong); app ghep thanh "118 / 76".
-- version 1 cua health_record_revisions la ban goc (reason NULL); tu version 2 bat buoc co ly do.
CREATE TABLE IF NOT EXISTS health_records (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    profile_id UUID NOT NULL,
    kind VARCHAR(20) NOT NULL CHECK (kind IN ('MEASUREMENT', 'CHECKIN')),
    metric VARCHAR(30) NOT NULL CHECK (metric IN ('BLOOD_PRESSURE', 'HEART_RATE', 'WEIGHT', 'TEMPERATURE', 'CHECKIN')),
    value_primary NUMERIC(8, 2),
    value_secondary NUMERIC(8, 2),
    unit VARCHAR(20),
    measured_at TIMESTAMPTZ NOT NULL,
    timezone VARCHAR(50) NOT NULL,
    source VARCHAR(20) NOT NULL CHECK (source IN ('SELF_ENTRY', 'EXTERNAL_DEVICE', 'CAREGIVER_ENTRY', 'SELF_REPORT')),
    actor_account_id UUID NOT NULL,
    version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
    client_entry_id VARCHAR(64),
    questionnaire_version VARCHAR(50),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_health_records_profile FOREIGN KEY (profile_id) REFERENCES profiles (id) ON DELETE CASCADE,
    CONSTRAINT fk_health_records_actor FOREIGN KEY (actor_account_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT uq_health_records_client_entry UNIQUE (profile_id, client_entry_id),
    CONSTRAINT ck_health_records_shape CHECK (
        (kind = 'CHECKIN' AND metric = 'CHECKIN' AND value_primary IS NULL AND value_secondary IS NULL AND unit IS NULL)
        OR (kind = 'MEASUREMENT' AND metric <> 'CHECKIN' AND value_primary IS NOT NULL AND unit IS NOT NULL
            AND ((metric = 'BLOOD_PRESSURE') = (value_secondary IS NOT NULL)))
    )
);

CREATE INDEX IF NOT EXISTS idx_health_records_profile_time ON health_records (profile_id, measured_at DESC);

CREATE TABLE IF NOT EXISTS health_record_revisions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    record_id UUID NOT NULL,
    version INT NOT NULL CHECK (version >= 1),
    value_primary NUMERIC(8, 2) NOT NULL,
    value_secondary NUMERIC(8, 2),
    measured_at TIMESTAMPTZ NOT NULL,
    reason TEXT,
    actor_account_id UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_health_record_revisions_record FOREIGN KEY (record_id) REFERENCES health_records (id) ON DELETE CASCADE,
    CONSTRAINT fk_health_record_revisions_actor FOREIGN KEY (actor_account_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT uq_health_record_revisions_version UNIQUE (record_id, version),
    CONSTRAINT ck_health_record_revisions_reason CHECK (
        (version = 1 AND reason IS NULL) OR (version > 1 AND char_length(btrim(COALESCE(reason, ''))) > 0)
    )
);

-- Dap an luu theo MA on dinh (feeling 1-5, symptom none/headache/..., ...). answer_value NULL = da bo qua cau do.
-- Khong dat CHECK cho question_code vi bo cau hoi co phien ban (record.questionnaire_version).
CREATE TABLE IF NOT EXISTS health_checkin_answers (
    record_id UUID NOT NULL,
    question_code VARCHAR(30) NOT NULL,
    answer_value VARCHAR(100),
    CONSTRAINT pk_health_checkin_answers PRIMARY KEY (record_id, question_code),
    CONSTRAINT fk_health_checkin_answers_record FOREIGN KEY (record_id) REFERENCES health_records (id) ON DELETE CASCADE
);

-- ===== 000012_create_family_tables.up.sql =====
-- Flow 05-07: loi moi, quyen chia se (A -> B doc lap voi B -> A) va lich su quyen. Thu hoi la trang thai REVOKED + mot dong revision.
-- scopes: schedule, medicine, health, write, edit. Quy tac phu thuoc giua cac scope (vi du edit can write) do API kiem, khong dat o CHECK.
-- invitations.code: ma loi moi nguoi gui xem lai duoc (cau hoi mo: luu ma goc hay chi luu hash va hien mot lan).
CREATE TABLE IF NOT EXISTS invitations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    profile_id UUID NOT NULL,
    inviter_account_id UUID NOT NULL,
    recipient_name VARCHAR(255) NOT NULL,
    recipient_email VARCHAR(255) NOT NULL,
    recipient_account_id UUID,
    scopes TEXT[] NOT NULL CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY['schedule', 'medicine', 'health', 'write', 'edit']::text[]),
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED', 'REJECTED', 'COMPLETED')),
    code VARCHAR(32) NOT NULL,
    version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_invitations_profile FOREIGN KEY (profile_id) REFERENCES profiles (id) ON DELETE CASCADE,
    CONSTRAINT fk_invitations_inviter FOREIGN KEY (inviter_account_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT fk_invitations_recipient FOREIGN KEY (recipient_account_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT uq_invitations_code UNIQUE (code)
);

-- Moi ho so chi co mot loi moi dang mo (PENDING hoac ACCEPTED) cho cung mot email (API tra 409 INVITATION_ALREADY_EXISTS).
CREATE UNIQUE INDEX IF NOT EXISTS uq_invitations_open_per_email ON invitations (profile_id, lower(recipient_email)) WHERE status IN ('PENDING', 'ACCEPTED');
CREATE INDEX IF NOT EXISTS idx_invitations_profile_id ON invitations (profile_id);
CREATE INDEX IF NOT EXISTS idx_invitations_recipient_email ON invitations (lower(recipient_email));

CREATE TABLE IF NOT EXISTS access_grants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    profile_id UUID NOT NULL,
    grantor_account_id UUID NOT NULL,
    grantee_account_id UUID NOT NULL,
    invitation_id UUID,
    relation VARCHAR(50),
    scopes TEXT[] NOT NULL CHECK (cardinality(scopes) > 0 AND scopes <@ ARRAY['schedule', 'medicine', 'health', 'write', 'edit']::text[]),
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVOKED')),
    end_reason VARCHAR(20) CHECK (end_reason IN ('OWNER_REVOKED', 'GRANTEE_LEFT')),
    version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
    activated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ended_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_access_grants_profile FOREIGN KEY (profile_id) REFERENCES profiles (id) ON DELETE CASCADE,
    CONSTRAINT fk_access_grants_grantor FOREIGN KEY (grantor_account_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT fk_access_grants_grantee FOREIGN KEY (grantee_account_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT fk_access_grants_invitation FOREIGN KEY (invitation_id) REFERENCES invitations (id) ON DELETE SET NULL,
    CONSTRAINT ck_access_grants_distinct CHECK (grantor_account_id <> grantee_account_id),
    CONSTRAINT ck_access_grants_end CHECK (
        (status = 'ACTIVE' AND ended_at IS NULL AND end_reason IS NULL)
        OR (status = 'REVOKED' AND ended_at IS NOT NULL AND end_reason IS NOT NULL)
    )
);

-- Mot nguoi nhan chi co mot quyen DANG HIEU LUC tren moi ho so.
CREATE UNIQUE INDEX IF NOT EXISTS uq_access_grants_active ON access_grants (profile_id, grantee_account_id) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS idx_access_grants_grantee ON access_grants (grantee_account_id, status);
CREATE INDEX IF NOT EXISTS idx_access_grants_profile ON access_grants (profile_id, status);

CREATE TABLE IF NOT EXISTS access_grant_revisions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    grant_id UUID NOT NULL,
    version INT NOT NULL CHECK (version >= 1),
    change_type VARCHAR(20) NOT NULL CHECK (change_type IN ('GRANTED', 'REDUCED', 'REVOKED', 'LEFT')),
    scopes TEXT[] NOT NULL,
    actor_account_id UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_access_grant_revisions_grant FOREIGN KEY (grant_id) REFERENCES access_grants (id) ON DELETE CASCADE,
    CONSTRAINT fk_access_grant_revisions_actor FOREIGN KEY (actor_account_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT uq_access_grant_revisions_version UNIQUE (grant_id, version)
);

-- ===== 000013_create_care_tables.up.sql =====
-- Flow 11: viec cham soc va ban giao. allowed_actions va my_role do API tinh theo nguoi goi, khong luu.
-- Cac khoa ngoai toi nguoi khac chu ho so dung ON DELETE RESTRICT (khong xoa vat ly nguoi dung dang giu viec).
CREATE TABLE IF NOT EXISTS care_tasks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    profile_id UUID NOT NULL,
    owner_account_id UUID NOT NULL,
    title VARCHAR(255) NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    due_at TIMESTAMPTZ,
    timezone VARCHAR(50) NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING_ACCEPT' CHECK (status IN ('PENDING_ACCEPT', 'ACCEPTED', 'NEEDS_REASSIGN', 'COMPLETED', 'CANCELLED')),
    assignee_account_id UUID,
    invited_account_id UUID,
    version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_care_tasks_profile FOREIGN KEY (profile_id) REFERENCES profiles (id) ON DELETE CASCADE,
    CONSTRAINT fk_care_tasks_owner FOREIGN KEY (owner_account_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT fk_care_tasks_assignee FOREIGN KEY (assignee_account_id) REFERENCES users (id) ON DELETE RESTRICT,
    CONSTRAINT fk_care_tasks_invited FOREIGN KEY (invited_account_id) REFERENCES users (id) ON DELETE RESTRICT,
    CONSTRAINT ck_care_tasks_people CHECK (
        (status <> 'ACCEPTED' OR assignee_account_id IS NOT NULL)
        AND (status <> 'PENDING_ACCEPT' OR invited_account_id IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_care_tasks_profile_status ON care_tasks (profile_id, status);
CREATE INDEX IF NOT EXISTS idx_care_tasks_assignee ON care_tasks (assignee_account_id);
CREATE INDEX IF NOT EXISTS idx_care_tasks_invited ON care_tasks (invited_account_id);

CREATE TABLE IF NOT EXISTS care_task_handoffs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id UUID NOT NULL,
    sender_account_id UUID NOT NULL,
    recipient_account_id UUID NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_at TIMESTAMPTZ,
    CONSTRAINT fk_care_task_handoffs_task FOREIGN KEY (task_id) REFERENCES care_tasks (id) ON DELETE CASCADE,
    CONSTRAINT fk_care_task_handoffs_sender FOREIGN KEY (sender_account_id) REFERENCES users (id) ON DELETE RESTRICT,
    CONSTRAINT fk_care_task_handoffs_recipient FOREIGN KEY (recipient_account_id) REFERENCES users (id) ON DELETE RESTRICT,
    CONSTRAINT ck_care_task_handoffs_distinct CHECK (sender_account_id <> recipient_account_id),
    CONSTRAINT ck_care_task_handoffs_resolved CHECK ((status = 'PENDING') = (resolved_at IS NULL))
);

-- Moi viec chi co mot yeu cau ban giao dang cho.
CREATE UNIQUE INDEX IF NOT EXISTS uq_care_task_handoffs_pending ON care_task_handoffs (task_id) WHERE status = 'PENDING';

CREATE TABLE IF NOT EXISTS care_task_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id UUID NOT NULL,
    event_type VARCHAR(30) NOT NULL CHECK (event_type IN (
        'CREATED', 'ACCEPTED', 'DECLINED', 'COMPLETED', 'HANDOFF_REQUESTED', 'HANDOFF_ACCEPTED', 'HANDOFF_DECLINED', 'REASSIGNED', 'CANCELLED', 'NEEDS_REASSIGN')),
    actor_account_id UUID,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_care_task_events_task FOREIGN KEY (task_id) REFERENCES care_tasks (id) ON DELETE CASCADE,
    CONSTRAINT fk_care_task_events_actor FOREIGN KEY (actor_account_id) REFERENCES users (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_care_task_events_task ON care_task_events (task_id, created_at);

-- ===== 000014_create_plus_tables.up.sql =====
-- Flow 13: Family Plus. Quyen loi do SERVER xac minh; app chi gui bien nhan. Chi luu hash bien nhan (cau hoi mo: co can luu bien nhan goc de doi soat khong).
-- store_provider SIMULATED chi danh cho moi truong thu (cong cua hang mo phong cua app).
CREATE TABLE IF NOT EXISTS plus_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL,
    store_provider VARCHAR(20) NOT NULL CHECK (store_provider IN ('APPLE', 'GOOGLE', 'SIMULATED')),
    transaction_ref VARCHAR(100) NOT NULL,
    receipt_hash VARCHAR(64) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'VERIFIED', 'REFUNDED', 'REVOKED', 'REJECTED')),
    price_vnd INT NOT NULL CHECK (price_vnd >= 0),
    period VARCHAR(20) NOT NULL DEFAULT 'MONTHLY' CHECK (period IN ('MONTHLY')),
    purchased_at TIMESTAMPTZ,
    verified_at TIMESTAMPTZ,
    refunded_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_plus_transactions_account FOREIGN KEY (account_id) REFERENCES users (id) ON DELETE RESTRICT,
    CONSTRAINT uq_plus_transactions_store_ref UNIQUE (store_provider, transaction_ref)
);

CREATE INDEX IF NOT EXISTS idx_plus_transactions_account ON plus_transactions (account_id, created_at);

-- Mot dong cho moi tai khoan. CANCELLED = da tat gia han nhung con quyen loi den expires_on.
CREATE TABLE IF NOT EXISTS plus_entitlements (
    account_id UUID PRIMARY KEY,
    status VARCHAR(20) NOT NULL DEFAULT 'INACTIVE' CHECK (status IN ('INACTIVE', 'PENDING', 'ACTIVE', 'CANCELLED', 'REFUNDED')),
    transaction_id UUID,
    verified BOOLEAN NOT NULL DEFAULT FALSE,
    renew BOOLEAN NOT NULL DEFAULT FALSE,
    expires_on DATE,
    price_vnd INT NOT NULL CHECK (price_vnd >= 0),
    period VARCHAR(20) NOT NULL DEFAULT 'MONTHLY' CHECK (period IN ('MONTHLY')),
    version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_plus_entitlements_account FOREIGN KEY (account_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT fk_plus_entitlements_transaction FOREIGN KEY (transaction_id) REFERENCES plus_transactions (id) ON DELETE SET NULL,
    CONSTRAINT ck_plus_entitlements_active CHECK (status NOT IN ('ACTIVE', 'CANCELLED') OR (verified AND expires_on IS NOT NULL)),
    CONSTRAINT ck_plus_entitlements_cancelled CHECK (status <> 'CANCELLED' OR renew = FALSE)
);

-- ===== 000015_create_account_deletion_requests_table.up.sql =====
-- Flow 10: yeu cau xoa tai khoan. id (request_id) la ma theo doi KHONG CAN Bearer nen phai kho doan (UUID).
-- Yeu cau phai song sau khi tai khoan bi xoa nen account_id dung ON DELETE SET NULL.
-- COMPLETE chi khi ca ba kho (ho so, suc khoe, tep) da xu ly xong.
CREATE TABLE IF NOT EXISTS account_deletion_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID,
    status VARCHAR(20) NOT NULL DEFAULT 'PROCESSING' CHECK (status IN ('PROCESSING', 'COMPLETE')),
    profile_done BOOLEAN NOT NULL DEFAULT FALSE,
    health_done BOOLEAN NOT NULL DEFAULT FALSE,
    files_done BOOLEAN NOT NULL DEFAULT FALSE,
    received_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMPTZ,
    CONSTRAINT fk_account_deletion_requests_account FOREIGN KEY (account_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT ck_account_deletion_requests_complete CHECK (
        (status = 'COMPLETE') = (profile_done AND health_done AND files_done AND completed_at IS NOT NULL)
    )
);

-- Mot tai khoan chi co mot yeu cau dang xu ly.
CREATE UNIQUE INDEX IF NOT EXISTS uq_account_deletion_requests_open ON account_deletion_requests (account_id) WHERE status = 'PROCESSING';

-- ===== 000016_create_booking_tables.up.sql =====
-- Flow 14-15: bac si, khung gio, giu cho, thanh toan, lich, hoan tien. Gio tinh theo Viet Nam, moi khung 30 phut.
-- Giu cho het han sau 5 phut: ung dung/job phai chuyen HELD -> EXPIRED (chi muc duy nhat ben duoi chi tinh cac dong HELD).
-- bookings.id la ma lich cong khai (vi du HM-2810-042), do backend sinh. Tien va chung tu dung ON DELETE RESTRICT.
CREATE TABLE IF NOT EXISTS doctors (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID,
    display_name VARCHAR(255) NOT NULL,
    specialty VARCHAR(100) NOT NULL,
    experience_years SMALLINT CHECK (experience_years >= 0),
    rating NUMERIC(2, 1) CHECK (rating BETWEEN 0 AND 5),
    price_vnd INT NOT NULL CHECK (price_vnd >= 0),
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_doctors_account FOREIGN KEY (account_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT uq_doctors_account UNIQUE (account_id)
);

CREATE TABLE IF NOT EXISTS doctor_slot_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    doctor_id UUID NOT NULL,
    local_time TIME NOT NULL,
    duration_minutes INT NOT NULL DEFAULT 30 CHECK (duration_minutes > 0),
    timezone VARCHAR(50) NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    active BOOLEAN NOT NULL DEFAULT TRUE,
    CONSTRAINT fk_doctor_slot_templates_doctor FOREIGN KEY (doctor_id) REFERENCES doctors (id) ON DELETE CASCADE,
    CONSTRAINT uq_doctor_slot_templates_time UNIQUE (doctor_id, local_time)
);

CREATE TABLE IF NOT EXISTS booking_holds (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL,
    doctor_id UUID NOT NULL,
    patient_profile_id UUID NOT NULL,
    patient_name VARCHAR(255) NOT NULL,
    payer_name VARCHAR(255) NOT NULL,
    start_at TIMESTAMPTZ NOT NULL,
    timezone VARCHAR(50) NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    reason TEXT NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
    confirmed_patient BOOLEAN NOT NULL CHECK (confirmed_patient),
    fee_vnd INT NOT NULL CHECK (fee_vnd >= 0),
    total_vnd INT NOT NULL CHECK (total_vnd >= 0),
    status VARCHAR(20) NOT NULL DEFAULT 'HELD' CHECK (status IN ('HELD', 'EXPIRED', 'CONVERTED')),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_booking_holds_account FOREIGN KEY (account_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT fk_booking_holds_doctor FOREIGN KEY (doctor_id) REFERENCES doctors (id) ON DELETE RESTRICT,
    CONSTRAINT fk_booking_holds_patient FOREIGN KEY (patient_profile_id) REFERENCES profiles (id) ON DELETE CASCADE
);

-- Mot khung gio chi co mot giu cho dang hieu luc; moi tai khoan chi giu mot cho tai mot thoi diem.
CREATE UNIQUE INDEX IF NOT EXISTS uq_booking_holds_slot_held ON booking_holds (doctor_id, start_at) WHERE status = 'HELD';
CREATE UNIQUE INDEX IF NOT EXISTS uq_booking_holds_account_held ON booking_holds (account_id) WHERE status = 'HELD';

-- Moi giu cho chi thanh toan mot lan (hold_id duy nhat).
CREATE TABLE IF NOT EXISTS booking_payments (
    payment_ref VARCHAR(64) PRIMARY KEY,
    hold_id UUID NOT NULL,
    payer_account_id UUID NOT NULL,
    amount_vnd INT NOT NULL CHECK (amount_vnd >= 0),
    gateway_ref VARCHAR(100),
    paid_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_booking_payments_hold FOREIGN KEY (hold_id) REFERENCES booking_holds (id) ON DELETE RESTRICT,
    CONSTRAINT fk_booking_payments_payer FOREIGN KEY (payer_account_id) REFERENCES users (id) ON DELETE RESTRICT,
    CONSTRAINT uq_booking_payments_hold UNIQUE (hold_id)
);

-- Da nhan tien chua co nghia la da co lich: PENDING cho den khi server tao xong (CONFIRMED) hoac nguoi dung yeu cau hoan (CANCELLED).
CREATE TABLE IF NOT EXISTS bookings (
    id VARCHAR(32) PRIMARY KEY,
    hold_id UUID NOT NULL,
    payment_ref VARCHAR(64) NOT NULL,
    doctor_id UUID NOT NULL,
    patient_profile_id UUID NOT NULL,
    booked_by_account_id UUID NOT NULL,
    patient_name VARCHAR(255) NOT NULL,
    payer_name VARCHAR(255) NOT NULL,
    start_at TIMESTAMPTZ NOT NULL,
    timezone VARCHAR(50) NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    reason TEXT NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CONFIRMED', 'CANCELLED')),
    version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
    fee_vnd INT NOT NULL CHECK (fee_vnd >= 0),
    confirmed_at TIMESTAMPTZ,
    cancelled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_bookings_hold FOREIGN KEY (hold_id) REFERENCES booking_holds (id) ON DELETE RESTRICT,
    CONSTRAINT fk_bookings_payment FOREIGN KEY (payment_ref) REFERENCES booking_payments (payment_ref) ON DELETE RESTRICT,
    CONSTRAINT fk_bookings_doctor FOREIGN KEY (doctor_id) REFERENCES doctors (id) ON DELETE RESTRICT,
    CONSTRAINT fk_bookings_patient FOREIGN KEY (patient_profile_id) REFERENCES profiles (id) ON DELETE RESTRICT,
    CONSTRAINT fk_bookings_booker FOREIGN KEY (booked_by_account_id) REFERENCES users (id) ON DELETE RESTRICT,
    CONSTRAINT uq_bookings_hold UNIQUE (hold_id),
    CONSTRAINT uq_bookings_payment UNIQUE (payment_ref),
    -- Lich da xac nhan roi bi huy van giu confirmed_at (CONFIRMED -> CANCELLED), nen confirmed_at khong the quyet dinh duy nhat trang thai.
    CONSTRAINT ck_bookings_state CHECK (
        (status <> 'CONFIRMED' OR confirmed_at IS NOT NULL)
        AND (status <> 'PENDING' OR (confirmed_at IS NULL AND cancelled_at IS NULL))
        AND ((status = 'CANCELLED') = (cancelled_at IS NOT NULL))
    )
);

-- Chong dat trung: mot khung gio cua bac si chi co mot lich dang PENDING hoac CONFIRMED.
CREATE UNIQUE INDEX IF NOT EXISTS uq_bookings_slot_open ON bookings (doctor_id, start_at) WHERE status IN ('PENDING', 'CONFIRMED');
CREATE INDEX IF NOT EXISTS idx_bookings_booker ON bookings (booked_by_account_id, start_at);
CREATE INDEX IF NOT EXISTS idx_bookings_patient ON bookings (patient_profile_id, start_at);

-- Yeu cau hoan tien: toi da mot cho moi lich. VERIFIED chi la "da xac minh hoan tien", ngan hang co the ghi co muon hon.
CREATE TABLE IF NOT EXISTS booking_refunds (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id VARCHAR(32) NOT NULL,
    reference VARCHAR(30) NOT NULL,
    amount_vnd INT NOT NULL CHECK (amount_vnd >= 0),
    status VARCHAR(20) NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED', 'PROCESSING', 'VERIFIED')),
    requested_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    verified_at TIMESTAMPTZ,
    CONSTRAINT fk_booking_refunds_booking FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE RESTRICT,
    CONSTRAINT uq_booking_refunds_booking UNIQUE (booking_id),
    CONSTRAINT uq_booking_refunds_reference UNIQUE (reference),
    CONSTRAINT ck_booking_refunds_verified CHECK ((status = 'VERIFIED') = (verified_at IS NOT NULL))
);

-- Lich su lich (tao, xac nhan, doi lich, huy, hoan tien). detail JSONB vi du: {"old_start_at": "...", "new_start_at": "...", "reason": "..."}.
CREATE TABLE IF NOT EXISTS booking_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id VARCHAR(32) NOT NULL,
    event_type VARCHAR(30) NOT NULL CHECK (event_type IN ('CREATED', 'CONFIRMED', 'RESCHEDULED', 'CANCELLED', 'REFUND_REQUESTED', 'REFUND_UPDATED')),
    actor_account_id UUID,
    detail JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_booking_events_booking FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE CASCADE,
    CONSTRAINT fk_booking_events_actor FOREIGN KEY (actor_account_id) REFERENCES users (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_booking_events_booking ON booking_events (booking_id, created_at);

-- ===== 000017_create_consult_tables.up.sql =====
-- Flow 16: packet chia se, phien tu van, tai lieu sau tu van. Tat ca gan voi MOT lich (booking).
-- Packet khong tao quyen dai han cho ho so. Chi bac si duoc phan cong cho lich moi xem duoc packet dang hieu luc.
-- report_ids: ma bao cao da luu (cau hoi mo: bao cao hien chi nam tren may nguoi dung, can tai noi dung len khi chia se).
CREATE TABLE IF NOT EXISTS consult_packets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id VARCHAR(32) NOT NULL,
    shared BOOLEAN NOT NULL DEFAULT FALSE,
    version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
    scope TEXT[] NOT NULL DEFAULT '{}' CHECK (scope <@ ARRAY['MEDICINE', 'HEALTH', 'REPORT']::text[]),
    report_ids TEXT[] NOT NULL DEFAULT '{}',
    shared_at TIMESTAMPTZ,
    shared_by_account_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_consult_packets_booking FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE CASCADE,
    CONSTRAINT fk_consult_packets_sharer FOREIGN KEY (shared_by_account_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT uq_consult_packets_booking UNIQUE (booking_id),
    CONSTRAINT ck_consult_packets_shared CHECK (
        (shared AND cardinality(scope) > 0 AND shared_at IS NOT NULL)
        OR (NOT shared AND cardinality(scope) = 0 AND cardinality(report_ids) = 0)
    ),
    CONSTRAINT ck_consult_packets_reports CHECK ((cardinality(report_ids) > 0) = ('REPORT' = ANY (scope)))
);

CREATE TABLE IF NOT EXISTS consult_packet_revisions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    packet_id UUID NOT NULL,
    version INT NOT NULL CHECK (version >= 1),
    shared BOOLEAN NOT NULL,
    scope TEXT[] NOT NULL DEFAULT '{}',
    report_ids TEXT[] NOT NULL DEFAULT '{}',
    actor_account_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_consult_packet_revisions_packet FOREIGN KEY (packet_id) REFERENCES consult_packets (id) ON DELETE CASCADE,
    CONSTRAINT fk_consult_packet_revisions_actor FOREIGN KEY (actor_account_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT uq_consult_packet_revisions_version UNIQUE (packet_id, version)
);

-- Ket noi, xac nhan dich vu va cong bo tai lieu la ba lop rieng: ket thuc cuoc goi chua tu xac nhan dich vu.
CREATE TABLE IF NOT EXISTS consult_sessions (
    booking_id VARCHAR(32) PRIMARY KEY,
    status VARCHAR(20) NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING', 'CONNECTED', 'INTERRUPTED', 'ENDED')),
    joined_at TIMESTAMPTZ,
    ended_at TIMESTAMPTZ,
    service_confirmed_at TIMESTAMPTZ,
    service_confirmed_by_doctor_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_consult_sessions_booking FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE CASCADE,
    CONSTRAINT fk_consult_sessions_doctor FOREIGN KEY (service_confirmed_by_doctor_id) REFERENCES doctors (id) ON DELETE SET NULL,
    CONSTRAINT ck_consult_sessions_joined CHECK ((status = 'WAITING') = (joined_at IS NULL)),
    CONSTRAINT ck_consult_sessions_ended CHECK ((status = 'ENDED') = (ended_at IS NOT NULL))
);

-- Tai lieu: nguoi dung chi thay ban DA CONG BO (consult_document_versions). Ban nhap nam o draft_*.
-- current_version = 0 khi chua cong bo; hieu chinh sau cong bo tao version moi va giu version cu.
CREATE TABLE IF NOT EXISTS consult_documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id VARCHAR(32) NOT NULL,
    author_doctor_id UUID NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED')),
    current_version INT NOT NULL DEFAULT 0 CHECK (current_version >= 0),
    draft_title VARCHAR(255),
    draft_body TEXT,
    published_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_consult_documents_booking FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE CASCADE,
    CONSTRAINT fk_consult_documents_author FOREIGN KEY (author_doctor_id) REFERENCES doctors (id) ON DELETE RESTRICT,
    CONSTRAINT uq_consult_documents_booking UNIQUE (booking_id),
    CONSTRAINT ck_consult_documents_published CHECK ((status = 'PUBLISHED') = (current_version >= 1 AND published_at IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS consult_document_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID NOT NULL,
    version INT NOT NULL CHECK (version >= 1),
    title VARCHAR(255) NOT NULL,
    body TEXT NOT NULL,
    reason TEXT,
    published_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_consult_document_versions_document FOREIGN KEY (document_id) REFERENCES consult_documents (id) ON DELETE CASCADE,
    CONSTRAINT uq_consult_document_versions_version UNIQUE (document_id, version),
    CONSTRAINT ck_consult_document_versions_reason CHECK (
        (version = 1 AND reason IS NULL) OR (version > 1 AND char_length(btrim(COALESCE(reason, ''))) > 0)
    )
);

-- ===== 000018_create_support_tables.up.sql =====
-- Flow 17: phan anh, ho tro va khang nghi. Tiep nhan chua la ket luan; bien phap (measure) chua chung minh hoan tien hay hieu chinh tai lieu da xong.
-- Ma ca cong khai dang CASE-0001 sinh tu sequence. version tang moi lan cong bo quyet dinh; khang nghi gan voi dung phien ban quyet dinh da doc.
CREATE SEQUENCE IF NOT EXISTS support_case_seq START WITH 1;

CREATE TABLE IF NOT EXISTS support_cases (
    id VARCHAR(20) PRIMARY KEY DEFAULT ('CASE-' || lpad(nextval('support_case_seq')::text, 4, '0')),
    account_id UUID NOT NULL,
    category VARCHAR(20) NOT NULL CHECK (category IN ('TECHNICAL', 'PAYMENT', 'CLINICAL', 'PRIVACY')),
    reference VARCHAR(64) NOT NULL DEFAULT '',
    description TEXT NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 2000),
    attachment_name VARCHAR(128),
    status VARCHAR(20) NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED', 'IN_REVIEW', 'DECIDED', 'APPEALED')),
    version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
    measure VARCHAR(20) NOT NULL DEFAULT 'NONE' CHECK (measure IN ('NONE', 'EXPLAIN', 'REFUND_REVIEW', 'AMEND_REVIEW', 'HOLD')),
    decision TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_support_cases_account FOREIGN KEY (account_id) REFERENCES users (id) ON DELETE RESTRICT,
    CONSTRAINT ck_support_cases_decision CHECK (
        (status <> 'DECIDED' OR decision IS NOT NULL) AND (measure = 'NONE' OR decision IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_support_cases_account ON support_cases (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_cases_reference ON support_cases (reference);

-- Dong thoi gian cua ca. actor NULL khi la he thong; nhan vien ho tro co the la tai khoan users hoac he thong khac (cau hoi mo).
CREATE TABLE IF NOT EXISTS support_case_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    case_id VARCHAR(20) NOT NULL,
    event_type VARCHAR(20) NOT NULL CHECK (event_type IN ('RECEIVED', 'SUPPLEMENT', 'ROUTED', 'DECIDED', 'APPEALED')),
    actor_account_id UUID,
    detail TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_support_case_events_case FOREIGN KEY (case_id) REFERENCES support_cases (id) ON DELETE CASCADE,
    CONSTRAINT fk_support_case_events_actor FOREIGN KEY (actor_account_id) REFERENCES users (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_support_case_events_case ON support_case_events (case_id, created_at);

-- Moi quyet dinh chi khang nghi mot lan (case_id + decision_version duy nhat).
CREATE TABLE IF NOT EXISTS support_case_appeals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    case_id VARCHAR(20) NOT NULL,
    decision_version INT NOT NULL CHECK (decision_version >= 1),
    reason TEXT NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 2000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_support_case_appeals_case FOREIGN KEY (case_id) REFERENCES support_cases (id) ON DELETE CASCADE,
    CONSTRAINT uq_support_case_appeals_decision UNIQUE (case_id, decision_version)
);

COMMIT;
