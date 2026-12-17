# Module views

Place bookings in the center, accounts above, marketplace left, escrow right and wishes beneath escrow. Put trust below bookings and communication at lower left. Route user references on outer lanes. Each view includes incoming dependencies of the module’s tables.

## 01 — Account & Security

```mermaid
erDiagram
    users
    user_profiles
    refresh_tokens
    account_tokens
    users ||--o| user_profiles : "user_id"
    users ||--o{ refresh_tokens : "user_id"
    users ||--o{ account_tokens : "user_id"
```

## 02 — Skills & Marketplace

```mermaid
erDiagram
    skills
    user_skills
    categories
    services
    users ||--o{ user_skills : "user_id"
    skills ||--o{ user_skills : "skill_id"
    users ||--o{ services : "provider_id"
    categories ||--o{ services : "category_id"
```

## 03 — Booking & Scheduling

```mermaid
erDiagram
    availability_slots
    bookings
    cancellation_policy_versions
    cancellation_policies
    booking_status_history
    users |o--o{ cancellation_policy_versions : "created_by"
    cancellation_policy_versions ||--o{ cancellation_policies : "version_id"
    users ||--o{ availability_slots : "provider_id"
    users ||--o{ bookings : "provider_id"
    users ||--o{ bookings : "consumer_id"
    wish_requests |o--o{ bookings : "wish_id"
    cancellation_policy_versions ||--o{ bookings : "cancellation_policy_version_id"
    users |o--o{ bookings : "cancelled_by"
    services ||--o{ bookings : "service_id + provider_id"
    bookings ||--o{ booking_status_history : "booking_id"
    users |o--o{ booking_status_history : "changed_by"
```

## 04 — Wallet & Escrow

```mermaid
erDiagram
    wallets
    credit_reservations
    wallet_transactions
    users ||--o| wallets : "user_id"
    bookings ||--o| credit_reservations : "booking_id"
    wallets ||--o{ wallet_transactions : "wallet_id"
    bookings |o--o{ wallet_transactions : "booking_id"
    wish_contributions |o--o{ wallet_transactions : "contribution_id"
```

## 05 — Trust & Administration

```mermaid
erDiagram
    reports
    report_attachments
    dispute_resolutions
    audit_logs
    reviews
    notifications
    bookings ||--o{ reports : "booking_id"
    users ||--o{ reports : "reporter_id"
    reports ||--o{ report_attachments : "report_id"
    bookings ||--o| dispute_resolutions : "booking_id"
    users ||--o{ dispute_resolutions : "resolved_by"
    users |o--o{ audit_logs : "actor_user_id"
    bookings ||--o{ reviews : "booking_id"
    users ||--o{ reviews : "reviewer_id"
    users ||--o{ reviews : "reviewee_id"
    users ||--o{ notifications : "user_id"
    bookings |o--o{ notifications : "booking_id"
    wish_requests |o--o{ notifications : "wish_id"
```

## 06 — Wish Tree

```mermaid
erDiagram
    wish_requests
    wish_contributions
    users ||--o{ wish_requests : "user_id"
    categories ||--o{ wish_requests : "category_id"
    wish_requests ||--o{ wish_contributions : "wish_id"
    users ||--o{ wish_contributions : "donor_id"
```

## 07 — Communication

```mermaid
erDiagram
    conversations
    messages
    bookings ||--o| conversations : "booking_id"
    conversations ||--o{ messages : "conversation_id"
    users ||--o{ messages : "sender_id"
```


## Lifecycle details

Confirmation creates the optional thread. Closure preserves it read-only. A resolution stores service_occurred independently of its monetary split. Neither change adds a foreign key. See the [approved specification](../docs/master_specification.md).
