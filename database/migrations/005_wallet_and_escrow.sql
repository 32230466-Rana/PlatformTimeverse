SET search_path=tv,pg_catalog,public;

CREATE TABLE wallets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL UNIQUE,
    balance_minutes bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (balance_minutes >= 0),
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE credit_reservations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id uuid NOT NULL UNIQUE,
    amount_minutes bigint NOT NULL,
    status reservation_status NOT NULL DEFAULT 'RESERVED',
    provider_credit_minutes bigint NOT NULL DEFAULT 0,
    refunded_minutes bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    settled_at timestamptz,
    CHECK (amount_minutes > 0 AND refunded_minutes >= 0 AND provider_credit_minutes >= 0),
    CHECK (CASE WHEN status IN ('RESERVED','FROZEN') THEN settled_at IS NULL AND provider_credit_minutes=0 AND refunded_minutes=0
 ELSE settled_at IS NOT NULL AND amount_minutes=provider_credit_minutes+refunded_minutes AND
 ((status='RELEASED' AND refunded_minutes=0) OR (status='REFUNDED' AND provider_credit_minutes=0) OR (status='SPLIT' AND provider_credit_minutes>0 AND refunded_minutes>0)) END),
    FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE wallet_transactions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    wallet_id uuid NOT NULL,
    booking_id uuid,
    contribution_id uuid,
    operation_id uuid NOT NULL,
    idempotency_key uuid NOT NULL UNIQUE,
    type transaction_type NOT NULL,
    amount_minutes bigint NOT NULL,
    balance_after bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (balance_after >= 0 AND amount_minutes <> 0),
    CHECK ((amount_minutes < 0) = (type IN ('RESERVATION','DONATION_SENT'))),
    CHECK ((type IN ('DONATION_SENT','DONATION_REFUND')) = (contribution_id IS NOT NULL)),
    CHECK ((type IN ('RESERVATION','RELEASE','REFUND','CANCELLATION_COMPENSATION')) = (booking_id IS NOT NULL)),
    CHECK (type <> 'INITIAL_CREDIT' OR amount_minutes=120),
    FOREIGN KEY (wallet_id) REFERENCES wallets (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    FOREIGN KEY (contribution_id) REFERENCES wish_contributions (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
