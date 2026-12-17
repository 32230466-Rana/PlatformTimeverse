# TimeVerse · 26 entities

Read from left parent to right child. Labels distinguish participant roles. Dashed semantics are omitted. The audit target is polymorphic.

```mermaid
erDiagram
    users
    user_profiles
    refresh_tokens
    account_tokens
    skills
    user_skills
    categories
    services
    availability_slots
    bookings
    cancellation_policy_versions
    cancellation_policies
    booking_status_history
    wallets
    credit_reservations
    wallet_transactions
    reports
    report_attachments
    dispute_resolutions
    audit_logs
    reviews
    notifications
    wish_requests
    wish_contributions
    conversations
    messages
    users ||--o| user_profiles : "user_id"
    users ||--o{ refresh_tokens : "user_id"
    users ||--o{ account_tokens : "user_id"
    users ||--o{ user_skills : "user_id"
    skills ||--o{ user_skills : "skill_id"
    users ||--o{ services : "provider_id"
    categories ||--o{ services : "category_id"
    users |o--o{ cancellation_policy_versions : "created_by"
    cancellation_policy_versions ||--o{ cancellation_policies : "version_id"
    users ||--o{ wish_requests : "user_id"
    categories ||--o{ wish_requests : "category_id"
    wish_requests ||--o{ wish_contributions : "wish_id"
    users ||--o{ wish_contributions : "donor_id"
    users ||--o{ availability_slots : "provider_id"
    users ||--o{ bookings : "provider_id"
    users ||--o{ bookings : "consumer_id"
    wish_requests |o--o{ bookings : "wish_id"
    cancellation_policy_versions ||--o{ bookings : "cancellation_policy_version_id"
    users |o--o{ bookings : "cancelled_by"
    services ||--o{ bookings : "service_id + provider_id"
    bookings ||--o{ booking_status_history : "booking_id"
    users |o--o{ booking_status_history : "changed_by"
    users ||--o| wallets : "user_id"
    bookings ||--o| credit_reservations : "booking_id"
    wallets ||--o{ wallet_transactions : "wallet_id"
    bookings |o--o{ wallet_transactions : "booking_id"
    wish_contributions |o--o{ wallet_transactions : "contribution_id"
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
    bookings ||--o| conversations : "booking_id"
    conversations ||--o{ messages : "conversation_id"
    users ||--o{ messages : "sender_id"
```


## Lifecycle details

Confirmation creates the optional thread. Closure preserves it read-only. A resolution stores service_occurred independently of its monetary split. Neither change adds a foreign key. See the [approved specification](../docs/master_specification.md).
