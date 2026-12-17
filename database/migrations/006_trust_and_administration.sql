SET search_path=tv,pg_catalog,public;

CREATE TABLE reports (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id uuid NOT NULL,
    reporter_id uuid NOT NULL,
    reason report_reason NOT NULL,
    description text NOT NULL,
    status report_status NOT NULL DEFAULT 'OPEN',
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    resolved_at timestamptz,
    UNIQUE (booking_id, reporter_id),
    FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (reporter_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE report_attachments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id uuid NOT NULL,
    storage_key text NOT NULL UNIQUE,
    file_name varchar(255) NOT NULL,
    mime_type varchar(100) NOT NULL,
    file_size bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    delete_after timestamptz,
    deleted_at timestamptz,
    CHECK (file_size > 0 AND mime_type ~ '^(image|video)/'),
    FOREIGN KEY (report_id) REFERENCES reports (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE dispute_resolutions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id uuid NOT NULL UNIQUE,
    resolved_by uuid NOT NULL,
    provider_credit_minutes bigint NOT NULL,
    consumer_refund_minutes bigint NOT NULL,
    resolution_notes text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    service_occurred boolean NOT NULL,
    CHECK (provider_credit_minutes >= 0 AND consumer_refund_minutes >= 0),
    FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (resolved_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE audit_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_user_id uuid,
    action varchar(100) NOT NULL,
    entity_type varchar(100) NOT NULL,
    entity_id uuid,
    old_values jsonb,
    new_values jsonb,
    request_id uuid,
    outcome audit_outcome NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (actor_user_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE reviews (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id uuid NOT NULL,
    reviewer_id uuid NOT NULL,
    reviewee_id uuid NOT NULL,
    rating smallint NOT NULL,
    comment text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (booking_id, reviewer_id),
    CHECK (rating BETWEEN 1 AND 5),
    CHECK (reviewer_id <> reviewee_id),
    FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (reviewer_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (reviewee_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE notifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    booking_id uuid,
    wish_id uuid,
    type notification_type NOT NULL,
    title varchar(150) NOT NULL,
    message text NOT NULL,
    deduplication_key text NOT NULL UNIQUE,
    read_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (wish_id) REFERENCES wish_requests (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
