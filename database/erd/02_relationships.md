# Physical references

Every FK uses RESTRICT for updates and deletes. The counts describe stored keys. Transactional creation supplies the required profile, wallet and escrow.

|Child|Columns|Parent|Parents per child|Children per parent|
|---|---|---|---|---|
|user_profiles|user_id|users (id)|1|0..1|
|refresh_tokens|user_id|users (id)|1|0..many|
|account_tokens|user_id|users (id)|1|0..many|
|user_skills|user_id|users (id)|1|0..many|
|user_skills|skill_id|skills (id)|1|0..many|
|services|provider_id|users (id)|1|0..many|
|services|category_id|categories (id)|1|0..many|
|cancellation_policy_versions|created_by|users (id)|0..1|0..many|
|cancellation_policies|version_id|cancellation_policy_versions (id)|1|0..many|
|wish_requests|user_id|users (id)|1|0..many|
|wish_requests|category_id|categories (id)|1|0..many|
|wish_contributions|wish_id|wish_requests (id)|1|0..many|
|wish_contributions|donor_id|users (id)|1|0..many|
|availability_slots|provider_id|users (id)|1|0..many|
|bookings|provider_id|users (id)|1|0..many|
|bookings|consumer_id|users (id)|1|0..many|
|bookings|wish_id|wish_requests (id)|0..1|0..many|
|bookings|cancellation_policy_version_id|cancellation_policy_versions (id)|1|0..many|
|bookings|cancelled_by|users (id)|0..1|0..many|
|bookings|service_id + provider_id|services (id, provider_id)|1|0..many|
|booking_status_history|booking_id|bookings (id)|1|0..many|
|booking_status_history|changed_by|users (id)|0..1|0..many|
|wallets|user_id|users (id)|1|0..1|
|credit_reservations|booking_id|bookings (id)|1|0..1|
|wallet_transactions|wallet_id|wallets (id)|1|0..many|
|wallet_transactions|booking_id|bookings (id)|0..1|0..many|
|wallet_transactions|contribution_id|wish_contributions (id)|0..1|0..many|
|reports|booking_id|bookings (id)|1|0..many|
|reports|reporter_id|users (id)|1|0..many|
|report_attachments|report_id|reports (id)|1|0..many|
|dispute_resolutions|booking_id|bookings (id)|1|0..1|
|dispute_resolutions|resolved_by|users (id)|1|0..many|
|audit_logs|actor_user_id|users (id)|0..1|0..many|
|reviews|booking_id|bookings (id)|1|0..many|
|reviews|reviewer_id|users (id)|1|0..many|
|reviews|reviewee_id|users (id)|1|0..many|
|notifications|user_id|users (id)|1|0..many|
|notifications|booking_id|bookings (id)|0..1|0..many|
|notifications|wish_id|wish_requests (id)|0..1|0..many|
|conversations|booking_id|bookings (id)|1|0..1|
|messages|conversation_id|conversations (id)|1|0..many|
|messages|sender_id|users (id)|1|0..many|


## Lifecycle details

Confirmation creates the optional thread. Closure preserves it read-only. A resolution stores service_occurred independently of its monetary split. Neither change adds a foreign key. See the [approved specification](../docs/master_specification.md).
