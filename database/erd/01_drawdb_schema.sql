CREATE TABLE users (
    id uuid PRIMARY KEY,
    email varchar(255) NOT NULL,
    password_hash text NOT NULL,
    role varchar(40) NOT NULL DEFAULT 'USER',
    is_active boolean NOT NULL DEFAULT true,
    email_verified_at timestamptz,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL
);



CREATE TABLE user_profiles (
    user_id uuid PRIMARY KEY,
    first_name varchar(50) NOT NULL,
    last_name varchar(50) NOT NULL,
    bio text,
    profile_image text,
    location varchar(100),
    timezone varchar(100) NOT NULL,
    updated_at timestamptz NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE refresh_tokens (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL,
    session_id uuid NOT NULL,
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    created_at timestamptz NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE account_tokens (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL,
    token_hash text NOT NULL UNIQUE,
    purpose varchar(40) NOT NULL,
    target_email varchar(255),
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    revoked_at timestamptz,
    created_at timestamptz NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE skills (
    id uuid PRIMARY KEY,
    name varchar(100) NOT NULL,
    created_at timestamptz NOT NULL
);

CREATE TABLE user_skills (
    user_id uuid NOT NULL,
    skill_id uuid NOT NULL,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (user_id, skill_id),
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (skill_id) REFERENCES skills (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE categories (
    id uuid PRIMARY KEY,
    name varchar(100) NOT NULL,
    created_at timestamptz NOT NULL
);

CREATE TABLE services (
    id uuid PRIMARY KEY,
    provider_id uuid NOT NULL,
    category_id uuid NOT NULL,
    title varchar(150) NOT NULL,
    description text NOT NULL,
    duration_minutes integer NOT NULL,
    cost_minutes bigint NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    UNIQUE (id, provider_id),
    FOREIGN KEY (provider_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE cancellation_policy_versions (
    id uuid PRIMARY KEY,
    version integer NOT NULL UNIQUE,
    grace_period_minutes integer NOT NULL DEFAULT 10,
    grace_min_hours_before integer NOT NULL DEFAULT 24,
    effective_from timestamptz NOT NULL UNIQUE,
    created_by uuid,
    created_at timestamptz NOT NULL,
    FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE cancellation_policies (
    id uuid PRIMARY KEY,
    version_id uuid NOT NULL,
    min_hours_before integer NOT NULL,
    penalty_percentage integer NOT NULL,
    UNIQUE (version_id, min_hours_before),
    FOREIGN KEY (version_id) REFERENCES cancellation_policy_versions (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE wish_requests (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL,
    category_id uuid NOT NULL,
    title varchar(150) NOT NULL,
    description text NOT NULL,
    target_minutes bigint NOT NULL,
    status varchar(40) NOT NULL DEFAULT 'FUNDRAISING',
    fundraising_deadline timestamptz NOT NULL,
    extension_count smallint NOT NULL DEFAULT 0,
    funded_at timestamptz,
    booking_deadline timestamptz,
    completed_at timestamptz,
    closed_at timestamptz,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE wish_contributions (
    id uuid PRIMARY KEY,
    wish_id uuid NOT NULL,
    donor_id uuid NOT NULL,
    amount_minutes bigint NOT NULL,
    consumed_minutes bigint NOT NULL DEFAULT 0,
    refunded_minutes bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL,
    refunded_at timestamptz,
    FOREIGN KEY (wish_id) REFERENCES wish_requests (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (donor_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE availability_slots (
    id uuid PRIMARY KEY,
    provider_id uuid NOT NULL,
    start_at timestamptz NOT NULL,
    end_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    FOREIGN KEY (provider_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE bookings (
    id uuid PRIMARY KEY,
    service_id uuid NOT NULL,
    provider_id uuid NOT NULL,
    consumer_id uuid NOT NULL,
    wish_id uuid,
    cancellation_policy_version_id uuid NOT NULL,
    start_at timestamptz NOT NULL,
    end_at timestamptz NOT NULL,
    cost_minutes bigint NOT NULL,
    status varchar(40) NOT NULL DEFAULT 'REQUESTED',
    acceptance_deadline timestamptz NOT NULL,
    provider_completed_at timestamptz,
    consumer_completed_at timestamptz,
    provider_no_report_at timestamptz,
    consumer_no_report_at timestamptz,
    report_deadline timestamptz,
    cancelled_by uuid,
    cancelled_at timestamptz,
    completed_at timestamptz,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    FOREIGN KEY (provider_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (consumer_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (wish_id) REFERENCES wish_requests (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (cancellation_policy_version_id) REFERENCES cancellation_policy_versions (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (cancelled_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_service_owner FOREIGN KEY (service_id, provider_id) REFERENCES services (id, provider_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE booking_status_history (
    id uuid PRIMARY KEY,
    booking_id uuid NOT NULL,
    old_status varchar(40),
    new_status varchar(40) NOT NULL,
    changed_by uuid,
    reason text,
    created_at timestamptz NOT NULL,
    FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (changed_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE wallets (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL UNIQUE,
    balance_minutes bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE credit_reservations (
    id uuid PRIMARY KEY,
    booking_id uuid NOT NULL UNIQUE,
    amount_minutes bigint NOT NULL,
    status varchar(40) NOT NULL DEFAULT 'RESERVED',
    provider_credit_minutes bigint NOT NULL DEFAULT 0,
    refunded_minutes bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL,
    settled_at timestamptz,
    FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE wallet_transactions (
    id uuid PRIMARY KEY,
    wallet_id uuid NOT NULL,
    booking_id uuid,
    contribution_id uuid,
    operation_id uuid NOT NULL,
    idempotency_key uuid NOT NULL UNIQUE,
    type varchar(40) NOT NULL,
    amount_minutes bigint NOT NULL,
    balance_after bigint NOT NULL,
    created_at timestamptz NOT NULL,
    FOREIGN KEY (wallet_id) REFERENCES wallets (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (contribution_id) REFERENCES wish_contributions (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE reports (
    id uuid PRIMARY KEY,
    booking_id uuid NOT NULL,
    reporter_id uuid NOT NULL,
    reason varchar(40) NOT NULL,
    description text NOT NULL,
    status varchar(40) NOT NULL DEFAULT 'OPEN',
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    resolved_at timestamptz,
    UNIQUE (booking_id, reporter_id),
    FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (reporter_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE report_attachments (
    id uuid PRIMARY KEY,
    report_id uuid NOT NULL,
    storage_key text NOT NULL UNIQUE,
    file_name varchar(255) NOT NULL,
    mime_type varchar(100) NOT NULL,
    file_size bigint NOT NULL,
    created_at timestamptz NOT NULL,
    delete_after timestamptz,
    deleted_at timestamptz,
    FOREIGN KEY (report_id) REFERENCES reports (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE dispute_resolutions (
    id uuid PRIMARY KEY,
    booking_id uuid NOT NULL UNIQUE,
    resolved_by uuid NOT NULL,
    provider_credit_minutes bigint NOT NULL,
    consumer_refund_minutes bigint NOT NULL,
    resolution_notes text NOT NULL,
    created_at timestamptz NOT NULL,
    service_occurred boolean NOT NULL,
    FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (resolved_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE audit_logs (
    id uuid PRIMARY KEY,
    actor_user_id uuid,
    action varchar(100) NOT NULL,
    entity_type varchar(100) NOT NULL,
    entity_id uuid,
    old_values jsonb,
    new_values jsonb,
    request_id uuid,
    outcome varchar(40) NOT NULL,
    created_at timestamptz NOT NULL,
    FOREIGN KEY (actor_user_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE reviews (
    id uuid PRIMARY KEY,
    booking_id uuid NOT NULL,
    reviewer_id uuid NOT NULL,
    reviewee_id uuid NOT NULL,
    rating smallint NOT NULL,
    comment text,
    created_at timestamptz NOT NULL,
    UNIQUE (booking_id, reviewer_id),
    FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (reviewer_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (reviewee_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE notifications (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL,
    booking_id uuid,
    wish_id uuid,
    type varchar(40) NOT NULL,
    title varchar(150) NOT NULL,
    message text NOT NULL,
    deduplication_key text NOT NULL UNIQUE,
    read_at timestamptz,
    created_at timestamptz NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (wish_id) REFERENCES wish_requests (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE conversations (
    id uuid PRIMARY KEY,
    booking_id uuid NOT NULL UNIQUE,
    created_at timestamptz NOT NULL,
    closed_at timestamptz,
    FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE messages (
    id uuid PRIMARY KEY,
    conversation_id uuid NOT NULL,
    sender_id uuid NOT NULL,
    content text NOT NULL,
    read_at timestamptz,
    created_at timestamptz NOT NULL,
    FOREIGN KEY (conversation_id) REFERENCES conversations (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (sender_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
