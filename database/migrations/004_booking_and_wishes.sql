SET search_path=tv,pg_catalog,public;

CREATE TABLE cancellation_policy_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    version integer NOT NULL UNIQUE,
    grace_period_minutes integer NOT NULL DEFAULT 10,
    grace_min_hours_before integer NOT NULL DEFAULT 24,
    effective_from timestamptz NOT NULL UNIQUE,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (grace_period_minutes >= 0 AND grace_min_hours_before >= 0),
    FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE cancellation_policies (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    version_id uuid NOT NULL,
    min_hours_before integer NOT NULL,
    penalty_percentage integer NOT NULL,
    UNIQUE (version_id, min_hours_before),
    CHECK (min_hours_before >= 0),
    CHECK (penalty_percentage BETWEEN 0 AND 100),
    FOREIGN KEY (version_id) REFERENCES cancellation_policy_versions (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE wish_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    category_id uuid NOT NULL,
    title varchar(150) NOT NULL,
    description text NOT NULL,
    target_minutes bigint NOT NULL,
    status wish_status NOT NULL DEFAULT 'FUNDRAISING',
    fundraising_deadline timestamptz NOT NULL,
    extension_count smallint NOT NULL DEFAULT 0,
    funded_at timestamptz,
    booking_deadline timestamptz,
    completed_at timestamptz,
    closed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (target_minutes > 0),
    CHECK (extension_count IN (0,1)),
    CHECK ((status IN ('COMPLETED','CANCELLED','EXPIRED'))=(closed_at IS NOT NULL)),
    CHECK ((funded_at IS NULL)=(booking_deadline IS NULL)),
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE wish_contributions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    wish_id uuid NOT NULL,
    donor_id uuid NOT NULL,
    amount_minutes bigint NOT NULL,
    consumed_minutes bigint NOT NULL DEFAULT 0,
    refunded_minutes bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    refunded_at timestamptz,
    CHECK (amount_minutes > 0 AND consumed_minutes >= 0 AND refunded_minutes >= 0 AND consumed_minutes + refunded_minutes <= amount_minutes),
    FOREIGN KEY (wish_id) REFERENCES wish_requests (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (donor_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE availability_slots (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_id uuid NOT NULL,
    start_at timestamptz NOT NULL,
    end_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (end_at > start_at),
    FOREIGN KEY (provider_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE bookings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    service_id uuid NOT NULL,
    provider_id uuid NOT NULL,
    consumer_id uuid NOT NULL,
    wish_id uuid,
    cancellation_policy_version_id uuid NOT NULL,
    start_at timestamptz NOT NULL,
    end_at timestamptz NOT NULL,
    cost_minutes bigint NOT NULL,
    status booking_status NOT NULL DEFAULT 'REQUESTED',
    acceptance_deadline timestamptz NOT NULL,
    provider_completed_at timestamptz,
    consumer_completed_at timestamptz,
    provider_no_report_at timestamptz,
    consumer_no_report_at timestamptz,
    report_deadline timestamptz,
    cancelled_by uuid,
    cancelled_at timestamptz,
    completed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (provider_id <> consumer_id),
    CHECK (end_at > start_at),
    CHECK (cost_minutes > 0),
    CHECK (acceptance_deadline = least(start_at,created_at+make_interval(hours=>12)) AND acceptance_deadline > created_at),
    CHECK ((status='CANCELLED') = (cancelled_at IS NOT NULL)),
    CHECK ((cancelled_by IS NULL) = (cancelled_at IS NULL)),
    CHECK (cancelled_by IN (provider_id,consumer_id)),
    CHECK ((status='COMPLETED') = (completed_at IS NOT NULL)),
    FOREIGN KEY (provider_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (consumer_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (wish_id) REFERENCES wish_requests (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (cancellation_policy_version_id) REFERENCES cancellation_policy_versions (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (cancelled_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_service_owner FOREIGN KEY (service_id, provider_id) REFERENCES services (id, provider_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE booking_status_history (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id uuid NOT NULL,
    old_status booking_status,
    new_status booking_status NOT NULL,
    changed_by uuid,
    reason text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (changed_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
