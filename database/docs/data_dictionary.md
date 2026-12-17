# Physical data dictionary

All references restrict both deletion and updates. PK implies mandatory. Table rules apply alongside the attribute flags. Amounts are integer minutes.

## users

Authenticate accounts and separate staff privileges.

Checks applied to the row

- `btrim(email) <> ''`
- `password_hash LIKE '$argon2id$%'`

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Account owner and authentication service only|
|email|varchar(255)|no|—|—|Identify the login and verification destination|Account owner and authentication service only|
|password_hash|text|no|—|—|Verify credentials without retaining passwords|Account owner and authentication service only|
|role|user_role|no|'USER'|—|Separate staff authorization from booking roles|Account owner and authentication service only|
|is_active|boolean|no|true|—|Gate new activity without deleting history|Account owner and authentication service only|
|email_verified_at|timestamptz|yes|—|—|Distinguish verified ownership and trigger the welcome grant|Account owner and authentication service only|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Account owner and authentication service only|
|updated_at|timestamptz|no|clock_timestamp()|—|Detect the latest edit via the touch trigger|Account owner and authentication service only|

## user_profiles

Maintain personal details separately from credentials.

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|user_id|uuid|no|—|PK → users.id|Bind the user role to users|Account owner and authentication service only|
|first_name|varchar(50)|no|—|—|Display given name|Account owner and authentication service only|
|last_name|varchar(50)|no|—|—|Display family name|Account owner and authentication service only|
|bio|text|yes|—|—|Show self-description|Account owner and authentication service only|
|profile_image|text|yes|—|—|Locate optional avatar|Account owner and authentication service only|
|location|varchar(100)|yes|—|—|Enable optional geographic matching|Account owner and authentication service only|
|timezone|varchar(100)|no|—|—|Render UTC instants in local time|Account owner and authentication service only|
|updated_at|timestamptz|no|clock_timestamp()|—|Detect the latest edit via the touch trigger|Account owner and authentication service only|

## refresh_tokens

Rotate device sessions and detect replay.

Checks applied to the row

- `expires_at > created_at`
- `token_hash <> ''`

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Account owner and authentication service only|
|user_id|uuid|no|—|→ users.id|Bind the user role to users|Account owner and authentication service only|
|session_id|uuid|no|—|—|Group rotated tokens on one device|Account owner and authentication service only|
|token_hash|text|no|—|UQ |Match a submitted secret without retaining its plaintext|Account owner and authentication service only|
|expires_at|timestamptz|no|—|—|Reject stale credentials|Account owner and authentication service only|
|revoked_at|timestamptz|yes|—|—|Invalidate credentials before expiry|Account owner and authentication service only|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Account owner and authentication service only|

## account_tokens

Verify mailbox ownership or authorize password replacement.

Checks applied to the row

- `expires_at > created_at`
- `(purpose <> 'VERIFY_EMAIL' OR target_email IS NOT NULL)`
- `token_hash <> ''`

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Account owner and authentication service only|
|user_id|uuid|no|—|→ users.id|Bind the user role to users|Account owner and authentication service only|
|token_hash|text|no|—|UQ |Match a submitted secret without retaining its plaintext|Account owner and authentication service only|
|purpose|token_purpose|no|—|—|Prevent cross-use of verification and reset links|Account owner and authentication service only|
|target_email|varchar(255)|yes|—|—|Bind verification to the intended address|Account owner and authentication service only|
|expires_at|timestamptz|no|—|—|Reject stale credentials|Account owner and authentication service only|
|used_at|timestamptz|yes|—|—|Prevent repeated consumption|Account owner and authentication service only|
|revoked_at|timestamptz|yes|—|—|Invalidate credentials before expiry|Account owner and authentication service only|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Account owner and authentication service only|

## skills

Canonical skill catalog for matching.

Checks applied to the row

- `btrim(name) <> ''`

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Public listing reads, validated writes|
|name|varchar(100)|no|—|—|Provide a reusable catalog label|Public listing reads, validated writes|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Public listing reads, validated writes|

## user_skills

Prevent duplicate user and skill pairs.

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|user_id|uuid|no|—|PK → users.id|Bind the user role to users|Public listing reads, validated writes|
|skill_id|uuid|no|—|PK → skills.id|Bind the skill role to skills|Public listing reads, validated writes|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Public listing reads, validated writes|

## categories

Identify marketplace and restricted spending categories.

Checks applied to the row

- `btrim(name) <> ''`

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Public listing reads, validated writes|
|name|varchar(100)|no|—|—|Provide a reusable catalog label|Public listing reads, validated writes|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Public listing reads, validated writes|

## services

Publish provider offers with independent prices and durations.

Checks applied to the row

- `duration_minutes > 0 AND duration_minutes % 30 = 0`
- `cost_minutes > 0`

Unique pair `id, provider_id`.

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Public listing reads, validated writes|
|provider_id|uuid|no|—|→ users.id|Bind the provider role to users|Public listing reads, validated writes|
|category_id|uuid|no|—|→ categories.id|Bind the category role to categories|Public listing reads, validated writes|
|title|varchar(150)|no|—|—|Provide a concise readable headline|Public listing reads, validated writes|
|description|text|no|—|—|Record details for informed decisions|Public listing reads, validated writes|
|duration_minutes|integer|no|—|—|Derive the end of the booked interval|Public listing reads, validated writes|
|cost_minutes|bigint|no|—|—|Price in minutes independent of elapsed time|Public listing reads, validated writes|
|is_active|boolean|no|true|—|Gate new activity without deleting history|Public listing reads, validated writes|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Public listing reads, validated writes|
|updated_at|timestamptz|no|clock_timestamp()|—|Detect the latest edit via the touch trigger|Public listing reads, validated writes|

## cancellation_policy_versions

Record provider windows shared by every offer.

Checks applied to the row

- `grace_period_minutes >= 0 AND grace_min_hours_before >= 0`

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Participants and scheduler, policy publication by owner|
|version|integer|no|—|UQ |Select a revision without mutating prior terms|Participants and scheduler, policy publication by owner|
|grace_period_minutes|integer|no|10|—|Bound free cancellation after creation|Participants and scheduler, policy publication by owner|
|grace_min_hours_before|integer|no|24|—|Require sufficient advance notice|Participants and scheduler, policy publication by owner|
|effective_from|timestamptz|no|—|UQ |Choose policy at request time|Participants and scheduler, policy publication by owner|
|created_by|uuid|yes|—|→ users.id|Bind the created by role to users|Participants and scheduler, policy publication by owner|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Participants and scheduler, policy publication by owner|

## cancellation_policies

Preserve participant, price and policy snapshots through settlement.

Checks applied to the row

- `min_hours_before >= 0`
- `penalty_percentage BETWEEN 0 AND 100`

Unique pair `version_id, min_hours_before`.

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Participants and scheduler, policy publication by owner|
|version_id|uuid|no|—|→ cancellation_policy_versions.id|Bind the version role to cancellation_policy_versions|Participants and scheduler, policy publication by owner|
|min_hours_before|integer|no|—|—|Select highest applicable tier|Participants and scheduler, policy publication by owner|
|penalty_percentage|integer|no|—|—|Compute provider compensation before rounding|Participants and scheduler, policy publication by owner|

## wish_requests

Publish immutable cancellation terms.

Checks applied to the row

- `target_minutes > 0`
- `extension_count IN (0,1)`
- `(status IN ('COMPLETED','CANCELLED','EXPIRED'))=(closed_at IS NOT NULL)`
- `(funded_at IS NULL)=(booking_deadline IS NULL)`

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Protect donor identity and restrict spending|
|user_id|uuid|no|—|→ users.id|Bind the user role to users|Protect donor identity and restrict spending|
|category_id|uuid|no|—|→ categories.id|Bind the category role to categories|Protect donor identity and restrict spending|
|title|varchar(150)|no|—|—|Provide a concise readable headline|Protect donor identity and restrict spending|
|description|text|no|—|—|Record details for informed decisions|Protect donor identity and restrict spending|
|target_minutes|bigint|no|—|—|Cap fundraising and spending|Protect donor identity and restrict spending|
|status|wish_status|no|'FUNDRAISING'|—|Control permitted lifecycle actions|Protect donor identity and restrict spending|
|fundraising_deadline|timestamptz|no|—|—|Recover extension or expiry|Protect donor identity and restrict spending|
|extension_count|smallint|no|0|—|Limit fundraising extensions to one|Protect donor identity and restrict spending|
|funded_at|timestamptz|yes|—|—|Record funded at for workflow recovery|Protect donor identity and restrict spending|
|booking_deadline|timestamptz|yes|—|—|Bound use of fully funded support|Protect donor identity and restrict spending|
|completed_at|timestamptz|yes|—|—|Record completed at for workflow recovery|Protect donor identity and restrict spending|
|closed_at|timestamptz|yes|—|—|Record closed at for workflow recovery|Protect donor identity and restrict spending|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Protect donor identity and restrict spending|
|updated_at|timestamptz|no|clock_timestamp()|—|Detect the latest edit via the touch trigger|Protect donor identity and restrict spending|

## wish_contributions

Select the applicable compensation percentage.

Checks applied to the row

- `amount_minutes > 0 AND consumed_minutes >= 0 AND refunded_minutes >= 0 AND consumed_minutes + refunded_minutes <= amount_minutes`

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Protect donor identity and restrict spending|
|wish_id|uuid|no|—|→ wish_requests.id|Bind the wish role to wish_requests|Protect donor identity and restrict spending|
|donor_id|uuid|no|—|→ users.id|Bind the donor role to users|Protect donor identity and restrict spending|
|amount_minutes|bigint|no|—|—|Measure original contribution or hold, or signed wallet movement|Protect donor identity and restrict spending|
|consumed_minutes|bigint|no|0|—|Record final proportional donor cost|Protect donor identity and restrict spending|
|refunded_minutes|bigint|no|0|—|Reconcile unused minutes with original amount|Protect donor identity and restrict spending|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Protect donor identity and restrict spending|
|refunded_at|timestamptz|yes|—|—|Record refunded at for workflow recovery|Protect donor identity and restrict spending|

## availability_slots

Keep a chronological transition trail.

Checks applied to the row

- `end_at > start_at`

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Participants and scheduler, policy publication by owner|
|provider_id|uuid|no|—|→ users.id|Bind the provider role to users|Participants and scheduler, policy publication by owner|
|start_at|timestamptz|no|—|—|Set inclusive scheduling boundary|Participants and scheduler, policy publication by owner|
|end_at|timestamptz|no|—|—|Set exclusive scheduling boundary|Participants and scheduler, policy publication by owner|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Participants and scheduler, policy publication by owner|
|updated_at|timestamptz|no|clock_timestamp()|—|Detect the latest edit via the touch trigger|Participants and scheduler, policy publication by owner|

## bookings

Represent immediately spendable minutes.

Checks applied to the row

- `provider_id <> consumer_id`
- `end_at > start_at`
- `cost_minutes > 0`
- `acceptance_deadline = least(start_at,created_at+make_interval(hours=>12)) AND acceptance_deadline > created_at`
- `(status='CANCELLED') = (cancelled_at IS NOT NULL)`
- `(cancelled_by IS NULL) = (cancelled_at IS NULL)`
- `cancelled_by IN (provider_id,consumer_id)`
- `(status='COMPLETED') = (completed_at IS NOT NULL)`

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Participants and scheduler, policy publication by owner|
|service_id|uuid|no|—|→ services.id composite → services(id,provider_id)|Bind the service role to services|Participants and scheduler, policy publication by owner|
|provider_id|uuid|no|—|→ users.id composite → services(id,provider_id)|Bind the provider role to users|Participants and scheduler, policy publication by owner|
|consumer_id|uuid|no|—|→ users.id|Bind the consumer role to users|Participants and scheduler, policy publication by owner|
|wish_id|uuid|yes|—|→ wish_requests.id|Bind the wish role to wish_requests|Participants and scheduler, policy publication by owner|
|cancellation_policy_version_id|uuid|no|—|→ cancellation_policy_versions.id|Bind the cancellation policy version role to cancellation_policy_versions|Participants and scheduler, policy publication by owner|
|start_at|timestamptz|no|—|—|Set inclusive scheduling boundary|Participants and scheduler, policy publication by owner|
|end_at|timestamptz|no|—|—|Set exclusive scheduling boundary|Participants and scheduler, policy publication by owner|
|cost_minutes|bigint|no|—|—|Price in minutes independent of elapsed time|Participants and scheduler, policy publication by owner|
|status|booking_status|no|'REQUESTED'|—|Control permitted lifecycle actions|Participants and scheduler, policy publication by owner|
|acceptance_deadline|timestamptz|no|—|—|Recover unanswered requests after outages|Participants and scheduler, policy publication by owner|
|provider_completed_at|timestamptz|yes|—|—|Record provider completed at for workflow recovery|Participants and scheduler, policy publication by owner|
|consumer_completed_at|timestamptz|yes|—|—|Record consumer completed at for workflow recovery|Participants and scheduler, policy publication by owner|
|provider_no_report_at|timestamptz|yes|—|—|Record provider no report at for workflow recovery|Participants and scheduler, policy publication by owner|
|consumer_no_report_at|timestamptz|yes|—|—|Record consumer no report at for workflow recovery|Participants and scheduler, policy publication by owner|
|report_deadline|timestamptz|yes|—|—|Serialize reporting against release|Participants and scheduler, policy publication by owner|
|cancelled_by|uuid|yes|—|→ users.id|Bind the cancelled by role to users|Participants and scheduler, policy publication by owner|
|cancelled_at|timestamptz|yes|—|—|Record cancelled at for workflow recovery|Participants and scheduler, policy publication by owner|
|completed_at|timestamptz|yes|—|—|Record completed at for workflow recovery|Participants and scheduler, policy publication by owner|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Participants and scheduler, policy publication by owner|
|updated_at|timestamptz|no|clock_timestamp()|—|Detect the latest edit via the touch trigger|Participants and scheduler, policy publication by owner|

## booking_status_history

Isolate each booking hold and final allocation.

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Participants and scheduler, policy publication by owner|
|booking_id|uuid|no|—|→ bookings.id|Bind the booking role to bookings|Participants and scheduler, policy publication by owner|
|old_status|booking_status|yes|—|—|Show preceding state or initial creation|Participants and scheduler, policy publication by owner|
|new_status|booking_status|no|—|—|Reconstruct state transitions|Participants and scheduler, policy publication by owner|
|changed_by|uuid|yes|—|→ users.id|Bind the changed by role to users|Participants and scheduler, policy publication by owner|
|reason|text|yes|—|—|Explain a transition or complaint|Participants and scheduler, policy publication by owner|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Participants and scheduler, policy publication by owner|

## wallets

Reconcile signed movements with available balances.

Checks applied to the row

- `balance_minutes >= 0`

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Finance routines only|
|user_id|uuid|no|—|UQ → users.id|Bind the user role to users|Finance routines only|
|balance_minutes|bigint|no|0|—|Prevent spending held funds|Finance routines only|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Finance routines only|
|updated_at|timestamptz|no|clock_timestamp()|—|Detect the latest edit via the touch trigger|Finance routines only|

## credit_reservations

Collect participant complaints and initiate freezing.

Checks applied to the row

- `amount_minutes > 0 AND refunded_minutes >= 0 AND provider_credit_minutes >= 0`
- `CASE WHEN status IN ('RESERVED','FROZEN') THEN settled_at IS NULL AND provider_credit_minutes=0 AND refunded_minutes=0
 ELSE settled_at IS NOT NULL AND amount_minutes=provider_credit_minutes+refunded_minutes AND
 ((status='RELEASED' AND refunded_minutes=0) OR (status='REFUNDED' AND provider_credit_minutes=0) OR (status='SPLIT' AND provider_credit_minutes>0 AND refunded_minutes>0)) END`

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Finance routines only|
|booking_id|uuid|no|—|UQ → bookings.id|Bind the booking role to bookings|Finance routines only|
|amount_minutes|bigint|no|—|—|Measure original contribution or hold, or signed wallet movement|Finance routines only|
|status|reservation_status|no|'RESERVED'|—|Control permitted lifecycle actions|Finance routines only|
|provider_credit_minutes|bigint|no|0|—|Record provider share for reconciliation|Finance routines only|
|refunded_minutes|bigint|no|0|—|Reconcile unused minutes with original amount|Finance routines only|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Finance routines only|
|settled_at|timestamptz|yes|—|—|Mark finality and block replay|Finance routines only|

## wallet_transactions

Locate private evidence and apply retention.

Checks applied to the row

- `balance_after >= 0 AND amount_minutes <> 0`
- `(amount_minutes < 0) = (type IN ('RESERVATION','DONATION_SENT'))`
- `(type IN ('DONATION_SENT','DONATION_REFUND')) = (contribution_id IS NOT NULL)`
- `(type IN ('RESERVATION','RELEASE','REFUND','CANCELLATION_COMPENSATION')) = (booking_id IS NOT NULL)`
- `type <> 'INITIAL_CREDIT' OR amount_minutes=120`

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Finance routines only|
|wallet_id|uuid|no|—|→ wallets.id|Bind the wallet role to wallets|Finance routines only|
|booking_id|uuid|yes|—|→ bookings.id|Bind the booking role to bookings|Finance routines only|
|contribution_id|uuid|yes|—|→ wish_contributions.id|Bind the contribution role to wish_contributions|Finance routines only|
|operation_id|uuid|no|—|—|Correlate legs of a movement|Finance routines only|
|idempotency_key|uuid|no|—|UQ |Reject a repeated ledger leg|Finance routines only|
|type|transaction_type|no|—|—|Classify delivery or financial operation|Finance routines only|
|amount_minutes|bigint|no|—|—|Measure original contribution or hold, or signed wallet movement|Finance routines only|
|balance_after|bigint|no|—|—|Verify the post-entry balance|Finance routines only|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Finance routines only|

## reports

Record one accountable final decision.

Unique pair `booking_id, reporter_id`.

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Restrict to subject or authorized investigator|
|booking_id|uuid|no|—|→ bookings.id|Bind the booking role to bookings|Restrict to subject or authorized investigator|
|reporter_id|uuid|no|—|→ users.id|Bind the reporter role to users|Restrict to subject or authorized investigator|
|reason|report_reason|no|—|—|Explain a transition or complaint|Restrict to subject or authorized investigator|
|description|text|no|—|—|Record details for informed decisions|Restrict to subject or authorized investigator|
|status|report_status|no|'OPEN'|—|Control permitted lifecycle actions|Restrict to subject or authorized investigator|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Restrict to subject or authorized investigator|
|updated_at|timestamptz|no|clock_timestamp()|—|Detect the latest edit via the touch trigger|Restrict to subject or authorized investigator|
|resolved_at|timestamptz|yes|—|—|Record resolved at for workflow recovery|Restrict to subject or authorized investigator|

## report_attachments

Trace sensitive operations without embedding secrets.

Checks applied to the row

- `file_size > 0 AND mime_type ~ '^(image|video)/'`

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Restrict to subject or authorized investigator|
|report_id|uuid|no|—|→ reports.id|Bind the report role to reports|Restrict to subject or authorized investigator|
|storage_key|text|no|—|UQ |Locate evidence in private storage|Restrict to subject or authorized investigator|
|file_name|varchar(255)|no|—|—|Display original label without using it as a path|Restrict to subject or authorized investigator|
|mime_type|varchar(100)|no|—|—|Screen evidence media types|Restrict to subject or authorized investigator|
|file_size|bigint|no|—|—|Apply upload limits in bytes|Restrict to subject or authorized investigator|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Restrict to subject or authorized investigator|
|delete_after|timestamptz|yes|—|—|Schedule retention processing|Restrict to subject or authorized investigator|
|deleted_at|timestamptz|yes|—|—|Record confirmed object removal|Restrict to subject or authorized investigator|

## dispute_resolutions

Capture participant feedback after eligible service.

Checks applied to the row

- `provider_credit_minutes >= 0 AND consumer_refund_minutes >= 0`

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Restrict to subject or authorized investigator|
|booking_id|uuid|no|—|UQ → bookings.id|Bind the booking role to bookings|Restrict to subject or authorized investigator|
|resolved_by|uuid|no|—|→ users.id|Bind the resolved by role to users|Restrict to subject or authorized investigator|
|provider_credit_minutes|bigint|no|—|—|Record provider share for reconciliation|Restrict to subject or authorized investigator|
|consumer_refund_minutes|bigint|no|—|—|Record remainder due to original source|Restrict to subject or authorized investigator|
|resolution_notes|text|no|—|—|Explain the final allocation|Restrict to subject or authorized investigator|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Restrict to subject or authorized investigator|
|service_occurred|boolean|no|—|—|Immutable administrative finding for review eligibility independent of payouts|Restrict to subject or authorized investigator|

## audit_logs

Deliver deduplicated in-app updates.

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Restrict to subject or authorized investigator|
|actor_user_id|uuid|yes|—|→ users.id|Bind the actor user role to users|Restrict to subject or authorized investigator|
|action|varchar(100)|no|—|—|Identify audited operation|Restrict to subject or authorized investigator|
|entity_type|varchar(100)|no|—|—|Disambiguate polymorphic targets|Restrict to subject or authorized investigator|
|entity_id|uuid|yes|—|—|Identify affected resource without a fixed FK|Restrict to subject or authorized investigator|
|old_values|jsonb|yes|—|—|Record old values for workflow recovery|Restrict to subject or authorized investigator|
|new_values|jsonb|yes|—|—|Record new values for workflow recovery|Restrict to subject or authorized investigator|
|request_id|uuid|yes|—|—|Correlate request traces|Restrict to subject or authorized investigator|
|outcome|audit_outcome|no|—|—|Distinguish success from failure|Restrict to subject or authorized investigator|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Restrict to subject or authorized investigator|

## reviews

Restrict pooled support to the approved purpose.

Checks applied to the row

- `rating BETWEEN 1 AND 5`
- `reviewer_id <> reviewee_id`

Unique pair `booking_id, reviewer_id`.

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Restrict to subject or authorized investigator|
|booking_id|uuid|no|—|→ bookings.id|Bind the booking role to bookings|Restrict to subject or authorized investigator|
|reviewer_id|uuid|no|—|→ users.id|Bind the reviewer role to users|Restrict to subject or authorized investigator|
|reviewee_id|uuid|no|—|→ users.id|Bind the reviewee role to users|Restrict to subject or authorized investigator|
|rating|smallint|no|—|—|Quantify feedback on a five-point scale|Restrict to subject or authorized investigator|
|comment|text|yes|—|—|Capture optional qualitative feedback|Restrict to subject or authorized investigator|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Restrict to subject or authorized investigator|

## notifications

Account for donor commitments and final refunds.

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Restrict to subject or authorized investigator|
|user_id|uuid|no|—|→ users.id|Bind the user role to users|Restrict to subject or authorized investigator|
|booking_id|uuid|yes|—|→ bookings.id|Bind the booking role to bookings|Restrict to subject or authorized investigator|
|wish_id|uuid|yes|—|→ wish_requests.id|Bind the wish role to wish_requests|Restrict to subject or authorized investigator|
|type|notification_type|no|—|—|Classify delivery or financial operation|Restrict to subject or authorized investigator|
|title|varchar(150)|no|—|—|Provide a concise readable headline|Restrict to subject or authorized investigator|
|message|text|no|—|—|Explain event to recipient|Restrict to subject or authorized investigator|
|deduplication_key|text|no|—|UQ |Prevent duplicate delivery|Restrict to subject or authorized investigator|
|read_at|timestamptz|yes|—|—|Derive unread state from absence|Restrict to subject or authorized investigator|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Restrict to subject or authorized investigator|

## conversations

Associate a private thread with one booking.

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Booking participants or audited investigation|
|booking_id|uuid|no|—|UQ → bookings.id|Bind the booking role to bookings|Booking participants or audited investigation|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Booking participants or audited investigation|
|closed_at|timestamptz|yes|—|—|Record closed at for workflow recovery|Booking participants or audited investigation|

## messages

Provide ordered participant communication.

Checks applied to the row

- `content ~ '[^[:space:]]'`

|Column|Type|Nullable|Default|Key or reference|Purpose and rationale|Access|
|---|---|---|---|---|---|---|
|id|uuid|no|gen_random_uuid()|PK |Stable identity for references and retries|Booking participants or audited investigation|
|conversation_id|uuid|no|—|→ conversations.id|Bind the conversation role to conversations|Booking participants or audited investigation|
|sender_id|uuid|no|—|→ users.id|Bind the sender role to users|Booking participants or audited investigation|
|content|text|no|—|—|Persist nonempty participant text|Booking participants or audited investigation|
|read_at|timestamptz|yes|—|—|Derive unread state from absence|Booking participants or audited investigation|
|created_at|timestamptz|no|clock_timestamp()|—|Record insertion time for ordering and recovery|Booking participants or audited investigation|

## Enum domains

- user_role — ADMIN USER
- token_purpose — VERIFY_EMAIL RESET_PASSWORD
- booking_status — REQUESTED CONFIRMED REJECTED EXPIRED CANCELLED AWAITING_COMPLETION UNDER_REVIEW DISPUTED COMPLETED
- reservation_status — RESERVED FROZEN RELEASED REFUNDED SPLIT
- transaction_type — INITIAL_CREDIT RESERVATION RELEASE REFUND CANCELLATION_COMPENSATION DONATION_SENT DONATION_REFUND
- report_reason — NO_SHOW SERVICE_NOT_COMPLETED INAPPROPRIATE_BEHAVIOR SERVICE_NOT_AS_DESCRIBED OTHER
- report_status — OPEN UNDER_REVIEW RESOLVED REJECTED
- audit_outcome — SUCCESS FAILURE
- notification_type — REMINDER CANCELLATION COMPLETION DISPUTE WISH BOOKING
- wish_status — FUNDRAISING FUNDED IN_USE COMPLETED CANCELLED EXPIRED

Normalized unique indexes cover email, skill and category names. See migration 008 for conditional uniqueness, calendar exclusion and query indexes.
