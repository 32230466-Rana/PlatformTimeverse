# TimeVerse — Senior Database Architecture & Implementation

Act as a Senior Database Architect, PostgreSQL Engineer, Backend Architect, and Security Engineer.

## 1. Project Overview

TimeVerse is a time-based service exchange platform where users exchange skills and services using time credits instead of real money.

Each regular user can act as both a service provider and a consumer using the same account.

The platform includes authentication, user profiles, skills, services, availability, bookings, cancellation policies, digital wallets, escrow, disputes, reviews, notifications, booking-based messaging, and a donation system called Wish Tree.

We have already completed a detailed database design review and approved a baseline of 26 tables across seven modules.

Your task is to implement, validate, and document this architecture professionally.

Do not silently remove features, merge unrelated responsibilities, introduce new tables, or change approved business rules. If you discover a critical architectural issue, explain it and propose a solution.

## 2. Technical Standards

- Database: PostgreSQL.
- Naming convention: snake_case.
- Entity primary keys: UUID, except shared primary keys and junction tables.
- Foreign keys: UUID.
- Timestamps: TIMESTAMPTZ.
- Time credits: BIGINT, represented as integer minutes.
- One hour equals 60 minutes.
- Do not use FLOAT for financial operations.
- Passwords must be securely hashed using Argon2id by the backend.
- Store authentication token hashes, never raw tokens.
- Use appropriate ENUM types and CHECK constraints.
- Use database transactions for sensitive operations.
- Prevent double spending, double booking, and duplicate financial settlements.
- Use deterministic locking order to reduce deadlocks.
- Use parameterized queries in the backend.
- Financial transactions, booking history, and audit logs must be append-only.
- Add meaningful indexes, not unnecessary indexes on every column.
- Explicitly define ON DELETE and ON UPDATE behavior for every foreign key.
- Preserve financial and historical data.
- Automatically maintain updated_at where applicable.

## 3. Approved Database Schema

### Module 01 — Account & Security

#### Table 01: users

Attributes:

- id UUID PRIMARY KEY
- email VARCHAR(255) NOT NULL
- password_hash TEXT NOT NULL
- role ENUM: ADMIN, USER — DEFAULT USER
- is_active BOOLEAN DEFAULT TRUE
- email_verified_at TIMESTAMPTZ NULL
- created_at TIMESTAMPTZ
- updated_at TIMESTAMPTZ

Requirements:

- Case-insensitive email uniqueness.
- Public registration must never allow ADMIN privileges.
- Disabled accounts cannot access protected operations.
- Account creation, profile creation, and wallet creation must be atomic.
- Do not introduce a separate roles table.

#### Table 02: user_profiles

Attributes:

- user_id UUID PRIMARY KEY REFERENCES users(id)
- first_name VARCHAR(50)
- last_name VARCHAR(50)
- bio TEXT NULL
- profile_image TEXT NULL
- location VARCHAR(100) NULL
- timezone VARCHAR(100)
- updated_at TIMESTAMPTZ

Relationship: users 1:1 user_profiles.

Do not duplicate skills, ratings, authentication data, or wallet balances in this table.

#### Table 03: refresh_tokens

Attributes:

- id UUID PRIMARY KEY
- user_id UUID REFERENCES users(id)
- session_id UUID NOT NULL
- token_hash TEXT UNIQUE NOT NULL
- expires_at TIMESTAMPTZ
- revoked_at TIMESTAMPTZ NULL
- created_at TIMESTAMPTZ

Requirements:

- Support multiple devices and independent sessions.
- Support refresh token rotation.
- Detect revoked or reused tokens.
- Prevent multiple active refresh tokens within the same session when rotation requires replacement.
- Allow revocation of a single session or all user sessions.

#### Table 04: account_tokens

Attributes:

- id UUID PRIMARY KEY
- user_id UUID REFERENCES users(id)
- token_hash TEXT UNIQUE NOT NULL
- purpose ENUM: VERIFY_EMAIL, RESET_PASSWORD
- target_email VARCHAR(255) NULL
- expires_at TIMESTAMPTZ
- used_at TIMESTAMPTZ NULL
- revoked_at TIMESTAMPTZ NULL
- created_at TIMESTAMPTZ

Requirements:

- Tokens are single-use.
- Token consumption must be atomic.
- Validate token purpose and expiration.
- Validate target_email for email verification.
- Revoke affected sessions after password reset.

### Module 02 — Skills & Marketplace

#### Table 05: skills

Attributes:

- id UUID PRIMARY KEY
- name VARCHAR(100)
- created_at TIMESTAMPTZ

Enforce normalized, case-insensitive uniqueness.

#### Table 06: user_skills

Attributes:

- user_id UUID REFERENCES users(id)
- skill_id UUID REFERENCES skills(id)
- created_at TIMESTAMPTZ

Composite primary key: (user_id, skill_id).

Resolve the many-to-many relationship between users and skills.

#### Table 07: categories

Attributes:

- id UUID PRIMARY KEY
- name VARCHAR(100)
- created_at TIMESTAMPTZ

Requirements:

- Categories are dynamic, not ENUM values.
- Users can select or create categories.
- Prevent normalized duplicate names.
- No dedicated admin category management module in the current scope.
- Category identity must remain reliable for Wish Tree spending restrictions.

#### Table 08: services

Attributes:

- id UUID PRIMARY KEY
- provider_id UUID REFERENCES users(id)
- category_id UUID REFERENCES categories(id)
- title VARCHAR(150)
- description TEXT
- duration_minutes INTEGER
- cost_minutes BIGINT
- is_active BOOLEAN DEFAULT TRUE
- created_at TIMESTAMPTZ
- updated_at TIMESTAMPTZ

Constraints:

- duration_minutes > 0.
- Duration must be a multiple of 30 minutes.
- cost_minutes > 0.
- UNIQUE(id, provider_id) to support a composite booking foreign key.
- Service ownership cannot change after creation.
- Preserve services referenced by historical bookings.
- Prevent category changes from bypassing Wish Tree restrictions.

### Module 03 — Booking & Scheduling

#### Table 09: availability_slots

Attributes:

- id UUID PRIMARY KEY
- provider_id UUID REFERENCES users(id)
- start_at TIMESTAMPTZ
- end_at TIMESTAMPTZ
- created_at TIMESTAMPTZ
- updated_at TIMESTAMPTZ

Requirements:

- end_at must be greater than start_at.
- Availability belongs to a provider, not an individual service.
- Prevent overlapping availability slots for the same provider.
- Use PostgreSQL range types and exclusion constraints where appropriate.

#### Table 10: bookings

Attributes:

- id UUID PRIMARY KEY
- service_id UUID
- provider_id UUID REFERENCES users(id)
- consumer_id UUID REFERENCES users(id)
- wish_id UUID NULL REFERENCES wish_requests(id)
- cancellation_policy_version_id UUID REFERENCES cancellation_policy_versions(id)
- start_at TIMESTAMPTZ
- end_at TIMESTAMPTZ
- cost_minutes BIGINT
- status BOOKING_STATUS
- acceptance_deadline TIMESTAMPTZ
- provider_completed_at TIMESTAMPTZ NULL
- consumer_completed_at TIMESTAMPTZ NULL
- provider_no_report_at TIMESTAMPTZ NULL
- consumer_no_report_at TIMESTAMPTZ NULL
- report_deadline TIMESTAMPTZ NULL
- cancelled_by UUID NULL REFERENCES users(id)
- cancelled_at TIMESTAMPTZ NULL
- completed_at TIMESTAMPTZ NULL
- created_at TIMESTAMPTZ
- updated_at TIMESTAMPTZ

Booking statuses:

- REQUESTED
- CONFIRMED
- REJECTED
- EXPIRED
- CANCELLED
- AWAITING_COMPLETION
- UNDER_REVIEW
- DISPUTED
- COMPLETED

Do not use PENDING.

Requirements:

- provider_id must differ from consumer_id.
- Composite foreign key (service_id, provider_id) references services(id, provider_id).
- end_at > start_at.
- Snapshot the booking cost and cancellation policy.
- Validate booking duration and availability at creation.
- Prevent overlapping bookings across both provider and consumer roles.
- Serialize concurrent booking requests using deterministic participant locking.
- Prevent changes to financial snapshots after reservation.
- Validate all booking status transitions.
- Automatically expire unanswered booking requests.
- Store every status transition in booking_status_history.
- Wish-funded bookings must not debit the owner's personal wallet.

#### Table 11: cancellation_policy_versions

Attributes:

- id UUID PRIMARY KEY
- version INTEGER UNIQUE
- grace_period_minutes INTEGER DEFAULT 10
- grace_min_hours_before INTEGER DEFAULT 24
- effective_from TIMESTAMPTZ UNIQUE
- created_by UUID NULL REFERENCES users(id)
- created_at TIMESTAMPTZ

Published policy versions must be immutable.

#### Table 12: cancellation_policies

Attributes:

- id UUID PRIMARY KEY
- version_id UUID REFERENCES cancellation_policy_versions(id)
- min_hours_before INTEGER
- penalty_percentage INTEGER

Constraints:

- UNIQUE(version_id, min_hours_before).
- min_hours_before >= 0.
- penalty_percentage between 0 and 100.

Seed the initial policy with:

| Minimum hours before session | Penalty percentage |
|---|---:|
| 48 | 10 |
| 24 | 25 |
| 12 | 50 |
| 7 | 75 |
| 0 | 100 |

Grace period:

- Cancellation within 10 minutes of booking creation receives a full refund if at least 24 hours remain before the session.
- Provider cancellation results in a full refund.
- Use the highest applicable minimum-hours threshold.
- Round the provider's penalty compensation down to integer minutes.
- Refund the remainder to the funding source.
- Preserve the policy version assigned to the original booking.

#### Table 24: booking_status_history

Attributes:

- id UUID PRIMARY KEY
- booking_id UUID REFERENCES bookings(id)
- old_status BOOKING_STATUS NULL
- new_status BOOKING_STATUS
- changed_by UUID NULL REFERENCES users(id)
- reason TEXT NULL
- created_at TIMESTAMPTZ

Requirements:

- Append-only history.
- NULL actor represents an automated system operation.
- Initial booking creation may have NULL old_status.
- Every booking status change must create a history entry within the same transaction.
- Support chronological booking timelines.

### Module 04 — Wallet & Escrow

#### Table 13: wallets

Attributes:

- id UUID PRIMARY KEY
- user_id UUID UNIQUE REFERENCES users(id)
- balance_minutes BIGINT DEFAULT 0
- created_at TIMESTAMPTZ
- updated_at TIMESTAMPTZ

Requirements:

- One wallet per user.
- Available balance must never become negative.
- Reserved credits are not included in available balance.
- Do not store a separate reserved_balance field.

Welcome credits:

- Every newly registered and verified regular user receives 2 time credits, equivalent to 120 minutes.
- Grant the welcome credits only once per wallet.
- Record the grant as INITIAL_CREDIT.
- Email verification, wallet credit, and ledger entry must be atomic.
- Use a partial unique index to prevent repeated welcome credit grants.

#### Table 14: credit_reservations

Attributes:

- id UUID PRIMARY KEY
- booking_id UUID UNIQUE REFERENCES bookings(id)
- amount_minutes BIGINT
- status ENUM: RESERVED, FROZEN, RELEASED, REFUNDED, SPLIT
- provider_credit_minutes BIGINT DEFAULT 0
- refunded_minutes BIGINT DEFAULT 0
- created_at TIMESTAMPTZ
- settled_at TIMESTAMPTZ NULL

Requirements:

- Exactly one reservation for every successfully created booking.
- amount_minutes must match the booking cost at creation.
- All financial amounts must be nonnegative, and the original reservation must be positive.
- When finally settled:

amount_minutes = provider_credit_minutes + refunded_minutes

- Prevent duplicate settlement.
- Freeze disputed reservations.
- Refund credits to their original funding source.
- A Wish Tree refund must never enter the wish owner's personal wallet.

#### Table 15: wallet_transactions

Attributes:

- id UUID PRIMARY KEY
- wallet_id UUID REFERENCES wallets(id)
- booking_id UUID NULL REFERENCES bookings(id)
- contribution_id UUID NULL REFERENCES wish_contributions(id)
- operation_id UUID NOT NULL
- idempotency_key UUID UNIQUE
- type TRANSACTION_TYPE
- amount_minutes BIGINT
- balance_after BIGINT
- created_at TIMESTAMPTZ

Transaction types must cover:

- INITIAL_CREDIT
- RESERVATION
- RELEASE
- REFUND
- CANCELLATION_COMPENSATION
- DONATION_SENT
- DONATION_REFUND

Requirements:

- Signed transaction amounts.
- amount_minutes cannot equal zero.
- balance_after cannot be negative.
- Ledger entries are immutable.
- Use operation_id to associate related financial movements.
- Prevent duplicate operations through idempotency and transactional state validation.
- Do not record fake wallet movements for internal Wish Tree reservations.
- Support financial reconciliation.

### Module 05 — Trust & Administration

#### Table 16: reports

Attributes:

- id UUID PRIMARY KEY
- booking_id UUID REFERENCES bookings(id)
- reporter_id UUID REFERENCES users(id)
- reason ENUM (NO_SHOW, SERVICE_NOT_COMPLETED, INAPPROPRIATE_BEHAVIOR, SERVICE_NOT_AS_DESCRIBED, OTHER)
- description TEXT
- status ENUM: OPEN, UNDER_REVIEW, RESOLVED, REJECTED
- created_at TIMESTAMPTZ
- updated_at TIMESTAMPTZ
- resolved_at TIMESTAMPTZ NULL

Constraints:

- UNIQUE(booking_id, reporter_id).
- Only booking participants can submit reports.
- Maximum one report per participant per booking.
- Validate reporting deadlines.
- Freeze the associated reservation atomically when a valid report is submitted.

#### Table 17: report_attachments

Attributes:

- id UUID PRIMARY KEY
- report_id UUID REFERENCES reports(id)
- storage_key TEXT UNIQUE
- file_name VARCHAR(255)
- mime_type VARCHAR(100)
- file_size BIGINT
- created_at TIMESTAMPTZ
- delete_after TIMESTAMPTZ NULL
- deleted_at TIMESTAMPTZ NULL

Requirements:

- Support optional image and video evidence.
- Store metadata, not large binary files.
- Use private external storage.
- Validate file type, size, and access permissions.
- Support evidence retention and scheduled deletion.
- Audit sensitive evidence access.

#### Table 18: dispute_resolutions

Attributes:

- id UUID PRIMARY KEY
- booking_id UUID UNIQUE REFERENCES bookings(id)
- resolved_by UUID REFERENCES users(id)
- provider_credit_minutes BIGINT
- consumer_refund_minutes BIGINT
- resolution_notes TEXT
- service_occurred BOOLEAN NOT NULL
- created_at TIMESTAMPTZ

Requirements:

- Only authorized admins can resolve disputes.
- One final resolution per booking.
- Allocations must equal the reserved amount.
- All amounts must be nonnegative.
- Resolve the booking, reports, reservation, wallets, and transaction records atomically.
- Support administrative resolution when neither participant confirms completion.

#### Table 19: audit_logs

Attributes:

- id UUID PRIMARY KEY
- actor_user_id UUID NULL REFERENCES users(id)
- action VARCHAR(100)
- entity_type VARCHAR(100)
- entity_id UUID NULL
- old_values JSONB NULL
- new_values JSONB NULL
- request_id UUID NULL
- outcome ENUM: SUCCESS, FAILURE
- created_at TIMESTAMPTZ

Requirements:

- Append-only.
- Record sensitive security, administrative, and financial events.
- Support automated system actors.
- Never store raw passwords, tokens, or unnecessary sensitive information.
- entity_id is a polymorphic reference, not a conventional foreign key.

#### Table 20: reviews

Attributes:

- id UUID PRIMARY KEY
- booking_id UUID REFERENCES bookings(id)
- reviewer_id UUID REFERENCES users(id)
- reviewee_id UUID REFERENCES users(id)
- rating SMALLINT
- comment TEXT NULL
- created_at TIMESTAMPTZ

Constraints:

- Rating between 1 and 5.
- UNIQUE(booking_id, reviewer_id).
- reviewer_id must differ from reviewee_id.
- Only booking participants may review one another.
- Allow reviews only for eligible completed services.
- Do not calculate eligibility from financial settlement alone.

#### Table 21: notifications

Attributes:

- id UUID PRIMARY KEY
- user_id UUID REFERENCES users(id)
- booking_id UUID NULL REFERENCES bookings(id)
- wish_id UUID NULL REFERENCES wish_requests(id)
- type ENUM
- title VARCHAR(150)
- message TEXT
- deduplication_key TEXT UNIQUE
- read_at TIMESTAMPTZ NULL
- created_at TIMESTAMPTZ

Requirements:

- In-app notifications.
- Prevent duplicate notifications.
- Support booking reminders, cancellations, completion, disputes, and Wish Tree events.
- Derive unread status from read_at.
- Users may access only their own notifications.

### Module 06 — Wish Tree

#### Table 22: wish_requests

Attributes:

- id UUID PRIMARY KEY
- user_id UUID REFERENCES users(id)
- category_id UUID REFERENCES categories(id)
- title VARCHAR(150)
- description TEXT
- target_minutes BIGINT
- status WISH_STATUS
- fundraising_deadline TIMESTAMPTZ
- extension_count SMALLINT DEFAULT 0
- funded_at TIMESTAMPTZ NULL
- booking_deadline TIMESTAMPTZ NULL
- completed_at TIMESTAMPTZ NULL
- closed_at TIMESTAMPTZ NULL
- created_at TIMESTAMPTZ
- updated_at TIMESTAMPTZ

Wish statuses:

- FUNDRAISING
- FUNDED
- IN_USE
- COMPLETED
- CANCELLED
- EXPIRED

Requirements:

- Only one active wish per user.
- Use a partial unique index.
- target_minutes must be positive.
- extension_count must be either 0 or 1.
- Prevent self-donation.
- Prevent overfunding.
- Prevent spending before reaching the full target.
- Freeze the wish category once funding begins.
- Restrict all wish-funded bookings to the approved category.

Fundraising rules:

- Initial fundraising period: 30 days.
- If funding reaches at least 50% but remains incomplete, extend once for another 30 days.
- If funding is below 50% after the first period, expire and refund.
- If the wish remains incomplete after the second period, expire and refund.
- Once fully funded, allow seven days to book eligible services.
- Permit multiple bookings from the same funded wish.
- If a provider cancels, renew the booking opportunity for seven days.

Cooldown rules:

- Fully or partially fulfilled wish: 30 days.
- Voluntarily cancelled wish: 7 days.
- Expired wish: 7 days.
- Enforce cooldown and active-wish checks transactionally.

#### Table 23: wish_contributions

Attributes:

- id UUID PRIMARY KEY
- wish_id UUID REFERENCES wish_requests(id)
- donor_id UUID REFERENCES users(id)
- amount_minutes BIGINT
- consumed_minutes BIGINT DEFAULT 0
- refunded_minutes BIGINT DEFAULT 0
- created_at TIMESTAMPTZ
- refunded_at TIMESTAMPTZ NULL

Constraints:

- amount_minutes > 0.
- consumed_minutes >= 0.
- refunded_minutes >= 0.
- consumed_minutes + refunded_minutes <= amount_minutes.

Financial rules:

- Deduct donations from the donor's available wallet atomically.
- Donations cannot exceed the donor's available balance.
- Donations cannot exceed the remaining fundraising target.
- Never credit donations to the wish owner's personal wallet.
- A donor cannot voluntarily withdraw a submitted contribution.
- Refund unused contributions when a wish closes.
- Prevent double spending across multiple wish-funded bookings.

Proportional Allocation:

Calculate each donor's final consumption and refund proportionally to their original contribution.

Perform final proportional allocation only after the wish closes and all associated reservations have been settled.

Use exact integer arithmetic and a deterministic largest-remainder allocation method to handle rounding.

Ensure:

- Total donor refunds equal total unused credits.
- Total donor consumption equals total credits spent.
- No credits are lost or created through rounding.
- No donor receives more than their original contribution.
- A provider cancellation returns credits to the restricted wish balance.
- Consumer cancellation compensation follows the approved cancellation policy.
- Prevent counting settled or reserved credits twice.

Do not introduce an additional allocation table unless you identify and explain a requirement that cannot be satisfied by the approved pooled-funding model.

### Module 07 — Communication

#### Table 25: conversations

Attributes:

- id UUID PRIMARY KEY
- booking_id UUID UNIQUE REFERENCES bookings(id)
- created_at TIMESTAMPTZ
- closed_at TIMESTAMPTZ NULL

Requirements:

- Conversations are associated with bookings.
- Maximum one conversation per booking.
- Participants are derived from the booking.
- Do not introduce a separate conversation_participants table.

#### Table 26: messages

Attributes:

- id UUID PRIMARY KEY
- conversation_id UUID REFERENCES conversations(id)
- sender_id UUID REFERENCES users(id)
- content TEXT
- read_at TIMESTAMPTZ NULL
- created_at TIMESTAMPTZ

Requirements:

- Only booking participants can send messages.
- Only authorized participants can access the conversation.
- Prevent empty messages.
- Support chronological message retrieval and pagination.
- Restrict administrative access to legitimate dispute investigation.
- Audit sensitive administrative access.

## 4. Booking Completion Workflow

1. Consumer requests a booking.
2. Credits are immediately reserved from the correct funding source.
3. Provider accepts or rejects the request.
4. Rejected or expired requests receive a full refund.
5. Confirmed booking proceeds to the scheduled session.
6. After the session ends, both participants must respond to the completion prompt.
7. When both confirm completion, start a ten-minute reporting window.
8. If both explicitly select No Report, settlement may occur early.
9. If neither submits a report before the reporting deadline, release the reserved credits.
10. If only one participant confirms and there is no report, automatically release credits after 24 hours from the session end.
11. If neither confirms within 24 hours, refer the booking to administrative review.
12. Any valid report freezes the reservation.
13. An authorized admin resolves disputed credits.
14. Every financial operation must be atomic and idempotent.

Prevent race conditions between report submission, completion confirmation, cancellation, and automated settlement.

Persist deadlines so scheduled operations can recover after a server restart.


## 5. Critical Architecture Review

Before generating the final implementation, examine all 26 tables for:

- Normalization and justified denormalization.
- Primary and foreign key correctness.
- Mandatory and optional relationships.
- One-to-one, one-to-many, and many-to-many cardinalities.
- Missing NOT NULL constraints.
- Invalid cross-table assumptions.
- Circular migration dependencies.
- Double booking across participant roles.
- Double spending from personal and wish balances.
- Financial reconciliation.
- Duplicate escrow settlements.
- Invalid booking state transitions.
- Token rotation race conditions.
- Unauthorized data access.
- Indexing and query performance.
- Deadlock prevention.
- Historical data preservation.
- Wish Tree proportional refund accuracy.

Do not use ordinary CHECK constraints for rules that require reading other tables.

Clearly identify which rules are enforced by PostgreSQL constraints, triggers, transactional database functions, backend services, or background workers.

Do not claim a backend-only rule is enforced by the database.

## Final approved decisions

1. **Acceptance.** Persist the earlier of creation plus 12 hours and session start. At equality acceptance is invalid. The expiry worker restores the full reservation to the personal wallet or restricted wish pool. The client cannot set a deadline.
2. **Welcome.** Atomically grant 120 minutes once per verified USER wallet. All available credits can fund services and donations. Limit registration, prevent repeated verification grants and screen automated signups. No credit provenance table.
3. **Evidence.** At final dispute closure schedule all evidence for deletion 30 days later. Block late uploads and access from the cutoff. Delete private objects and retain audited deletion metadata.
4. **Reports.** Accept NO_SHOW, SERVICE_NOT_COMPLETED, INAPPROPRIATE_BEHAVIOR, SERVICE_NOT_AS_DESCRIBED and OTHER.
5. **Cooldown.** Fully and partially spent wishes close as COMPLETED with 30 days of cooldown. Zero-spend cancellation or expiry requires seven days. Count from closure.
6. **Wish expiry.** Reject new bookings from the booking deadline. Wait for all outstanding holds, then refund unspent minutes by donor using exact largest remainders. Provider cancellation renews the seven-day opportunity under the existing rule.
7. **Conversations.** Confirmation creates the unique booking thread. Final closure sets closed_at. Authorized participants retain read access. Disputes remain open until resolution.
8. **Reviews.** Store the administrator’s explicit service_occurred finding in the immutable resolution. Only a positive finding enables post-dispute reviews regardless of award. Ordinary completion continues to require participant confirmation.
9. **Categories.** No service reclassification while any booking is nonterminal. Freeze wish category from fundraising creation. Restrict listing changes to the owner and retain old and new category IDs for administrative investigation.
10. **Deactivation.** Block initiation and revoke credentials. Preserve balances, holds, refunds, payouts and administrative resolution. Deactivation does not cancel obligations or move funds.

## 7. Required Deliverables

Create the following project structure:

database/
    erd/
        01_drawdb_schema.sql
        02_relationships.md
        03_conceptual_erd.md
        04_module_diagrams.md
    migrations/
        001_extensions_and_types.sql
        002_accounts.sql
        003_marketplace.sql
        004_booking_and_wishes.sql
        005_wallet_and_escrow.sql
        006_trust_and_administration.sql
        007_communication.sql
        008_constraints_and_indexes.sql
        009_functions_and_triggers.sql
        010_seed_data.sql
    tests/
        integrity_tests.sql
        financial_tests.sql
        booking_tests.sql
        wish_tree_tests.sql
        concurrency_test_plan.md
    docs/
        data_dictionary.md
        business_rules.md
        security_architecture.md
        senior_review.md
        implementation_assumptions.md
    README.md

Migration filenames and ordering may be adjusted if needed to correctly resolve dependencies.

### DrawDB Schema

Generate a separate simplified PostgreSQL-compatible SQL file for importing into DrawDB.

It must contain:

- All 26 approved tables.
- All approved attributes.
- Primary keys.
- Foreign keys.
- Unique constraints.
- Data types.
- Relationships.
- Composite keys where supported.

Keep advanced PostgreSQL features such as exclusion constraints, trigger functions, and partial indexes in the production migrations if the diagram importer cannot process them.

Do not remove their documentation or production implementation.

Document any differences between the DrawDB representation and production schema.

Do not claim successful DrawDB import unless actually verified.

### Conceptual ERD

Create a readable entity-level diagram using Mermaid ER syntax.

Show entities and cardinalities without unnecessary technical attributes.

### Physical ERD

Produce the full technical schema and recommend a clean Crow's Foot layout grouped into seven modules:

1. Account & Security
2. Skills & Marketplace
3. Booking & Scheduling
4. Wallet & Escrow
5. Trust & Administration
6. Wish Tree
7. Communication

Avoid unnecessary crossing lines and provide separate module diagrams.

### Data Dictionary

For every table and every attribute, document:

- Purpose.
- Data type.
- Nullability.
- Default value.
- Constraints.
- Relationships.
- Security considerations.
- Reason for including the attribute.

## 8. Testing Requirements

Create tests covering at least:

1. Duplicate email registration.
2. Case-insensitive email duplication.
3. Unauthorized role assignment.
4. Reused authentication tokens.
5. Expired tokens.
6. Duplicate welcome credits.
7. Negative wallet balances.
8. Concurrent double spending.
9. Concurrent double booking.
10. Overlapping bookings across provider and consumer roles.
11. Booking against an incorrect service provider.
12. Booking outside availability.
13. Duplicate escrow release.
14. Duplicate refunds.
15. Invalid cancellation percentages.
16. Historical cancellation policy preservation.
17. Unauthorized report submission.
18. Report and automatic settlement race conditions.
19. Duplicate dispute resolutions.
20. Unauthorized message access.
21. Invalid review participants.
22. Duplicate active wishes.
23. Self-donation.
24. Wish overfunding.
25. Donations exceeding wallet balance.
26. Booking outside the approved wish category.
27. Wish balance overspending.
28. Incorrect proportional allocation.
29. Duplicate donation refunds.
30. Wish cooldown bypass.
31. Transaction rollback after an intermediate failure.
32. Financial reconciliation.
33. Recovery after interrupted scheduled operations.

Use a disposable test database.

Do not modify or delete an existing production database.

Use multiple database connections for concurrency tests. Sequential SQL statements alone are insufficient to prove concurrency safety.

If PostgreSQL or a required environment is unavailable, generate the tests and report that they have not been executed.

## 9. Execution Instructions

First inspect the existing project structure and database-related files.

Do not overwrite existing work without identifying conflicts.

Then:

1. Perform the senior architecture review.
2. Identify critical issues and unresolved assumptions.
3. Generate the DrawDB schema.
4. Generate the production PostgreSQL migrations.
5. Generate ERD documentation.
6. Generate database tests.
7. Execute tests if a safe environment is available.
8. Fix verified implementation errors.
9. Produce a final validation report.

Do not stop after providing an explanation. Create the actual files in the project workspace.

## 10. Final Report

Report:

- Total tables generated.
- Total foreign key constraints.
- Total unique constraints.
- Total indexes.
- Implemented database functions and triggers.
- Any changes to the approved design.
- Test results: passed, failed, and not executed.
- Remaining business decisions.
- Known limitations.
- DrawDB import instructions.
- PostgreSQL setup instructions.

The baseline contains exactly 26 tables. Do not fabricate validation results or describe untested functionality as production-ready.

The objective is a reliable, secure, maintainable, and professionally designed database, not merely an impressive-looking ERD.
