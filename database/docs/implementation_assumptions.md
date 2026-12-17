# Approved baseline · implementation changes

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

## Engineering choices

This release replaces the clean-install scripts. It does not migrate an existing deployment. The only additional column is dispute_resolutions.service_occurred, required without a default. A legacy upgrade must obtain historical determinations from investigators before enforcing NOT NULL. Never infer them from money. Reconcile existing deadlines, missing conversations, evidence schedules and partial wish closures separately. No old data was changed.

The report_reason domain now has five labels. The acceptance check is exact. The history trigger owns conversation lifecycle. Category updates use a conditional trigger and audit trail. Evidence inserts lock their report. The resolution transaction sets the retention deadline in UTC. The active-account check applies to initiators. Internal settlement credits can reach disabled beneficiaries. Tables and references remain unchanged.

Registration uses a configurable cluster application threshold of 120 successful account rows per rolling minute by default, including imported accounts. Set tv.registration_limit for the trusted backend session. This is an operational starting value, unrelated to credit amounts. Add gateway throttling by source and device, abuse monitoring and verification challenges. Failed attempts and distributed identities cannot be screened by this database counter alone.

Active means REQUESTED, CONFIRMED, AWAITING_COMPLETION, UNDER_REVIEW or DISPUTED. Review administrators should investigate suspicious category changes against historical wishes and report records. Classification changes do not establish fraud. Existing assumptions include one covering availability slot, half-open scheduling intervals, UTC arithmetic and pre-start cancellation. A second confirmation before the 24-hour cutoff starts the full ten-minute window.
