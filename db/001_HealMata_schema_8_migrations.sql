-- HealMata: cau truc PostgreSQL tong hop tu 8 migration do Backend Team ban giao.
-- Chi tao bang, khoa, rang buoc va index; KHONG CHUA du lieu nguoi dung.
-- Chay trong database RONG da tao truoc, vi du: healmata_local.
-- Su dung PostgreSQL 13+ (gen_random_uuid() san co).
-- KHONG chay tren database production neu chua duoc backend team cho phep.

BEGIN;
SET search_path TO public;

-- ===== 000001_create_users_table.up.sql =====
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    full_name VARCHAR(255),
    email VARCHAR(255),
    phone VARCHAR(20),
    password_hash VARCHAR(255),
    status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'deleted')),
    first_setup_completed BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_users_email UNIQUE (email),
    CONSTRAINT uq_users_phone UNIQUE (phone)
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);
CREATE INDEX IF NOT EXISTS idx_users_phone ON users (phone);

-- ===== 000002_create_social_accounts_table.up.sql =====
CREATE TABLE IF NOT EXISTS social_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    provider VARCHAR(50) NOT NULL,
    provider_user_id VARCHAR(255) NOT NULL,
    provider_email VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_social_accounts_user_id FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT uq_social_accounts_provider_user UNIQUE (provider, provider_user_id)
);

-- ===== 000003_create_refresh_tokens_table.up.sql =====
CREATE TABLE IF NOT EXISTS refresh_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    token_hash VARCHAR(255) NOT NULL,
    device_id VARCHAR(255),
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_refresh_tokens_user_id FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id ON refresh_tokens (user_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_token_hash ON refresh_tokens (token_hash);

-- ===== 000004_create_otp_requests_table.up.sql =====
CREATE TABLE IF NOT EXISTS otp_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    identifier VARCHAR(255) NOT NULL,
    otp_hash VARCHAR(255) NOT NULL,
    purpose VARCHAR(50) NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ NOT NULL,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_otp_requests_identifier ON otp_requests (identifier);

-- ===== 000005_create_user_sessions_table.up.sql =====
CREATE TABLE IF NOT EXISTS user_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    refresh_token_id UUID NOT NULL,
    device_id VARCHAR(255),
    platform VARCHAR(50),
    ip_address VARCHAR(45),
    user_agent TEXT,
    last_active_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_user_sessions_user_id FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT fk_user_sessions_refresh_token_id FOREIGN KEY (refresh_token_id) REFERENCES refresh_tokens (id) ON DELETE CASCADE
);

-- ===== 000006_create_profiles_table.up.sql =====
CREATE TABLE IF NOT EXISTS profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_account_id UUID NOT NULL,
    display_name VARCHAR(255) NOT NULL,
    timezone VARCHAR(50) NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_profiles_owner_account FOREIGN KEY (owner_account_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_profiles_owner_account_id ON profiles (owner_account_id);

-- ===== 000007_create_medication_schedules_table.up.sql =====
CREATE TABLE IF NOT EXISTS medication_schedules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    profile_id UUID NOT NULL,
    current_version INT NOT NULL DEFAULT 1,
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'STOPPED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_medication_schedules_profile FOREIGN KEY (profile_id) REFERENCES profiles (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_medication_schedules_profile_id ON medication_schedules (profile_id);

CREATE TABLE IF NOT EXISTS schedule_revisions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    schedule_id UUID NOT NULL,
    version INT NOT NULL,
    effective_at TIMESTAMPTZ NOT NULL,
    medication_name VARCHAR(255) NOT NULL,
    instructions TEXT,
    recurrence_type VARCHAR(20) NOT NULL CHECK (recurrence_type IN ('DAILY', 'WEEKDAYS', 'ONE_TIME')),
    recurrence_rule JSONB NOT NULL,
    timezone VARCHAR(50) NOT NULL,
    actor_account_id UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_schedule_revisions_schedule FOREIGN KEY (schedule_id) REFERENCES medication_schedules (id) ON DELETE CASCADE,
    CONSTRAINT fk_schedule_revisions_actor FOREIGN KEY (actor_account_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT uq_schedule_revisions_version UNIQUE (schedule_id, version)
);

CREATE INDEX IF NOT EXISTS idx_schedule_revisions_schedule_id ON schedule_revisions (schedule_id);

CREATE TABLE IF NOT EXISTS dose_occurrences (
    id VARCHAR(64) PRIMARY KEY,
    schedule_id UUID NOT NULL,
    schedule_version INT NOT NULL,
    profile_id UUID NOT NULL,
    scheduled_at TIMESTAMPTZ NOT NULL,
    timezone VARCHAR(50) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'TAKEN', 'SKIPPED')),
    version INT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_dose_occurrences_schedule FOREIGN KEY (schedule_id) REFERENCES medication_schedules (id) ON DELETE CASCADE,
    CONSTRAINT fk_dose_occurrences_profile FOREIGN KEY (profile_id) REFERENCES profiles (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_dose_occurrences_profile_time ON dose_occurrences (profile_id, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_dose_occurrences_schedule_id ON dose_occurrences (schedule_id);

-- ===== 000008_create_operations_table.up.sql =====
CREATE TABLE IF NOT EXISTS operations (
    id VARCHAR(64) NOT NULL,
    actor_account_id UUID NOT NULL,
    resource_scope VARCHAR(50) NOT NULL,
    command_type VARCHAR(50) NOT NULL,
    payload_hash VARCHAR(64) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'SUCCEEDED' CHECK (status IN ('PROCESSING', 'SUCCEEDED', 'REJECTED')),
    response_payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_operations_actor FOREIGN KEY (actor_account_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT pk_operations PRIMARY KEY (actor_account_id, id)
);

CREATE INDEX IF NOT EXISTS idx_operations_actor_id ON operations (actor_account_id, id);

COMMIT;
