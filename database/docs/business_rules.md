# Transaction contracts

Use bound parameters and one transaction per command. All times are instants. Function arithmetic uses UTC. One credit hour is 60 minutes.

## Accounts and catalog

register_user creates a USER, profile and zero wallet. A trusted issuer inserts only token digests and chooses a new session UUID for each login. rotate locks and replaces one live token. Commit a false replay result so family revocation persists. consume checks purpose, expiry, use and revocation and binds verification to the current email. It grants 120 minutes once to a verified regular account. A reset revokes sessions and other unused reset tokens. Unique indexes fold email case and normalize catalog whitespace and case. Catalog identities stay fixed. Listing categories can change through reclassify when no active bookings remain.

## Booking entry and lifecycle

book accepts consumer, service, provider, start, stable request UUID and optional wish. It locks participants in UUID order, checks a single covering availability slot, derives duration, snapshots current price and effective terms, checks conflicts on both sides of half-open intervals, then creates the hold and any wallet debit. Reuse the request UUID after a timeout and retrieve the existing result after a uniqueness conflict.

act takes actor, booking, command, optional explanation and optional provider award. Only the provider accepts or rejects before expiry. A worker calls tick with a null actor. Rejection and expiration restore the source. Cancellation before start applies the original version. The highest satisfied hour threshold wins. At 48, 24, 12, 7 and 0 hours the penalties are 10, 25, 50, 75 and 100 percent. Floor the provider share and return the remainder. Provider cancellation or cancellation within the first ten minutes with at least 24 hours left costs nothing.

After the end, confirm records one response per party. Both confirmations start a ten-minute reporting window. Two no_report responses release early. One confirmation releases after 24 hours from the end. Zero confirmations freezes the hold for review. report freezes the hold and starts a dispute. resolve requires an active administrator and balanced allocation. A resolved booking uses COMPLETED for terminal processing and retains the resolution to distinguish it from ordinary completion. The history trigger records every status change and uses null for system transitions.

## Restricted contributions

wish opens a 30-day campaign. donate uses its request UUID as the contribution ID. A conditional debit and locked target check reject unaffordable or excess gifts. At 50 percent or above, an incomplete campaign receives one 30-day extension. sweep handles expiry and closure. Funding grants seven days to book within category. Multiple reservations consume capacity. Each unsettled hold counts in full and each settled hold counts only its provider share. Provider cancellation renews seven days. No wish refund enters the owner wallet.

Closure waits for all holds. For each donor multiply original total by total spending using exact numeric arithmetic. Divide by total funding with div and assign remaining minutes in descending remainder order, breaking ties by donor UUID. Repeat within each donor by contribution UUID. Refund each unused remainder exactly once. Successful closure has a 30-day cooldown. Expiry and voluntary cancellation have seven days.

## Database and service split

The database enforces local values, references, uniqueness, interval exclusion, snapshots and append-only history. Transaction functions enforce the cross-row rules above. Workers must invoke tick and sweep. Notification creation, media inspection and deletion, authenticated context, credential issuance and conversation UI delivery require trusted services. No external side effects occur in migrations.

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

## Updated entry points

- book(consumer, service, provider, start, request_id, wish_id) derives acceptance_deadline. Omit wish_id for personal funding.
- act(actor, booking, command, detail, award, occurred, reason_code) accepts named optional parameters. For report, specify reason_code or use OTHER. For resolve, both award and occurred are mandatory. A false finding blocks review even after full payment.
- sweep(wish_id) handles automatic closure. Only the owner may supply cancel_actor for voluntary cancellation. No cooldown override remains.
- disable_user(admin, account) revokes sessions and account tokens. reclassify(owner, service, category) audits changes. category_activity(admin, since_at) returns the investigation trail.
