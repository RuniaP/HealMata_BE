-- HealMata: HOAN TAC de xuat mo rong (migration 000018 ve 000009), chay theo thu tu nguoc.
-- CHI DUNG TREN DATABASE LOCAL de thu lai. Lenh nay XOA CAC BANG MOI va du lieu trong do.
-- Khong dong den 8 migration goc (users, profiles, medication_schedules, dose_occurrences, operations...), tru cot users.email_verified_at.
-- KHONG chay tren database production.

BEGIN;
SET search_path TO public;

-- ===== 000018 =====
DROP TABLE IF EXISTS support_case_appeals;
DROP TABLE IF EXISTS support_case_events;
DROP TABLE IF EXISTS support_cases;
DROP SEQUENCE IF EXISTS support_case_seq;

-- ===== 000017 =====
DROP TABLE IF EXISTS consult_document_versions;
DROP TABLE IF EXISTS consult_documents;
DROP TABLE IF EXISTS consult_sessions;
DROP TABLE IF EXISTS consult_packet_revisions;
DROP TABLE IF EXISTS consult_packets;

-- ===== 000016 =====
DROP TABLE IF EXISTS booking_events;
DROP TABLE IF EXISTS booking_refunds;
DROP TABLE IF EXISTS bookings;
DROP TABLE IF EXISTS booking_payments;
DROP TABLE IF EXISTS booking_holds;
DROP TABLE IF EXISTS doctor_slot_templates;
DROP TABLE IF EXISTS doctors;

-- ===== 000015 =====
DROP TABLE IF EXISTS account_deletion_requests;

-- ===== 000014 =====
DROP TABLE IF EXISTS plus_entitlements;
DROP TABLE IF EXISTS plus_transactions;

-- ===== 000013 =====
DROP TABLE IF EXISTS care_task_events;
DROP TABLE IF EXISTS care_task_handoffs;
DROP TABLE IF EXISTS care_tasks;

-- ===== 000012 =====
DROP TABLE IF EXISTS access_grant_revisions;
DROP TABLE IF EXISTS access_grants;
DROP TABLE IF EXISTS invitations;

-- ===== 000011 =====
DROP TABLE IF EXISTS health_checkin_answers;
DROP TABLE IF EXISTS health_record_revisions;
DROP TABLE IF EXISTS health_records;

-- ===== 000010 =====
DROP VIEW IF EXISTS v_dose_latest_event;
DROP TABLE IF EXISTS dose_events;

-- ===== 000009 =====
DROP TABLE IF EXISTS notification_devices;
DROP TABLE IF EXISTS audit_events;
ALTER TABLE users DROP COLUMN IF EXISTS email_verified_at;

COMMIT;
