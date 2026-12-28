/** Response shapes exactly as the backend returns them. Minute amounts are decimal strings (bigint). */

export type Role = 'USER' | 'ADMIN';

export interface SessionUser { id: string; role: Role }

export interface AuthProfile {
  id: string; email: string; role: Role; is_active: boolean; email_verified_at: string | null; created_at: string;
  first_name: string | null; last_name: string | null; bio: string | null; profile_image: string | null;
  location: string | null; timezone: string | null;
}

export interface Profile {
  user_id: string; first_name: string | null; last_name: string | null; bio: string | null;
  profile_image: string | null; location: string | null; timezone: string | null; updated_at: string;
}

export interface Category { id: string; name: string; created_at: string; total_count?: string }
export interface Skill { id: string; name: string; created_at: string; total_count?: string }

export interface ServiceSummary {
  id: string; provider_id: string; category_id: string; category_name: string; title: string; description: string;
  duration_minutes: number; cost_minutes: string; created_at: string; total_count?: string;
}
export interface ServiceDetail extends ServiceSummary {
  updated_at: string; provider_first_name: string | null; provider_last_name: string | null; provider_bio: string | null;
  provider_image: string | null; provider_location: string | null; provider_timezone: string | null;
}
export interface OwnedService {
  id: string; provider_id: string; category_id: string; title: string; description: string;
  duration_minutes: number; cost_minutes: string; is_active: boolean; created_at?: string; updated_at?: string;
}
export interface PagedByPage<T> { data: T[]; pagination: { page: number; limit: number; total: number; totalPages: number } }
export interface PagedByOffset { limit: number; offset: number; hasMore: boolean }

export type BookingStatus = 'REQUESTED' | 'CONFIRMED' | 'REJECTED' | 'EXPIRED' | 'CANCELLED' | 'AWAITING_COMPLETION' | 'UNDER_REVIEW' | 'DISPUTED' | 'COMPLETED';
export type EscrowStatus = 'RESERVED' | 'FROZEN' | 'RELEASED' | 'REFUNDED' | 'SPLIT';
export type BookingRole = 'consumer' | 'provider';

export interface Booking {
  id: string; serviceId: string; providerId: string; consumerId: string; wishId: string | null;
  startAt: string; endAt: string; costMinutes: string; status: BookingStatus; acceptanceDeadline: string;
  createdAt: string; cancelledBy: string | null; cancelledAt: string | null; completedAt: string | null; yourRole: BookingRole;
}
export interface Cancellation {
  final: boolean; costMinutes: string; penaltyPercentage: number; penaltyMinutes: string; refundMinutes: string;
  refundTo: 'WALLET' | 'WISH' | null; rule: string; hoursLeft: number; calculatedAt: string; note?: string;
}
export interface HistoryEntry { from: BookingStatus | null; to: BookingStatus; by: string; reason: string | null; at: string }
export interface Completion {
  status: BookingStatus; endAt: string; reportDeadline: string | null; windowOpen: boolean;
  providerConfirmedAt: string | null; consumerConfirmedAt: string | null; providerNoReportAt: string | null;
  consumerNoReportAt: string | null; completedAt: string | null; yourRole: BookingRole;
}
export interface Escrow {
  amountMinutes: string; status: EscrowStatus; providerCreditMinutes: string; refundedMinutes: string;
  fundedBy: string | null; createdAt: string; settledAt: string | null;
}
export interface ReservedCredits { openHolds: number; reservedMinutes: string }

export type LedgerType = 'INITIAL_CREDIT' | 'RESERVATION' | 'RELEASE' | 'REFUND' | 'CANCELLATION_COMPENSATION' | 'DONATION_SENT' | 'DONATION_REFUND';
export interface WalletTransaction {
  id: string; type: LedgerType; amountMinutes: string; balanceAfterMinutes: string; createdAt: string;
  bookingId: string | null; contributionId: string | null;
}

export type WishStatus = 'FUNDRAISING' | 'FUNDED' | 'IN_USE' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED';
export interface Wish {
  id: string; categoryId: string; title: string; description: string; targetMinutes: string; status: WishStatus;
  contributedMinutes: string; remainingMinutes: string; contributorCount: number; fundraisingDeadline: string;
  extensionCount: number; fundedAt: string | null; bookingDeadline: string | null; completedAt: string | null;
  closedAt: string | null; createdAt: string; yours: boolean; spentMinutes?: string; consumedMinutes?: string; refundedMinutes?: string;
}
export interface Contribution {
  id: string; wishId: string; wishTitle: string; wishStatus: WishStatus; amountMinutes: string; consumedMinutes: string;
  refundedMinutes: string; stillInWishMinutes: string; createdAt: string; refundedAt: string | null;
}

export interface Review { id: string; reviewerId: string; revieweeId: string; rating: number; comment: string | null; createdAt: string }
export interface ReviewSummary { averageRating: number | null; reviewCount: number }

export interface Conversation { id: string; bookingId: string; createdAt: string; closedAt: string | null; unreadCount: number }
export interface Message { id: string; conversationId: string; senderId: string; content: string; createdAt: string; readAt: string | null }

export type NotificationType = 'REMINDER' | 'CANCELLATION' | 'COMPLETION' | 'DISPUTE' | 'WISH' | 'BOOKING';
export interface Notification {
  id: string; type: NotificationType; title: string; message: string; bookingId: string | null; wishId: string | null;
  readAt: string | null; createdAt: string;
}

export type ReportReason = 'NO_SHOW' | 'SERVICE_NOT_COMPLETED' | 'INAPPROPRIATE_BEHAVIOR' | 'SERVICE_NOT_AS_DESCRIBED' | 'OTHER';
export type ReportStatus = 'OPEN' | 'UNDER_REVIEW' | 'RESOLVED' | 'REJECTED';
export interface Report {
  id: string; bookingId: string; reporterId: string; reason: ReportReason; description: string; status: ReportStatus;
  createdAt: string; updatedAt: string; resolvedAt: string | null;
}
export interface DisputeEntry { bookingId: string; status: 'DISPUTED' | 'UNDER_REVIEW'; createdAt: string; costMinutes: string }
export interface DisputeDetails extends DisputeEntry { providerId: string; consumerId: string; reports: Report[] }
export interface Resolution {
  id: string; bookingId: string; providerCreditMinutes: string; consumerRefundMinutes: string; serviceOccurred: boolean;
  createdAt: string; resolvedBy?: string; resolutionNotes?: string;
}
export interface AuditLog {
  id: string; actorUserId: string | null; action: string; entityType: string; entityId: string | null; requestId: string | null;
  outcome: 'SUCCESS' | 'FAILURE'; createdAt: string; oldValues?: unknown; newValues?: unknown;
}
export interface Cursored<K extends string, T> { nextCursor: string | null }
export type CursorPage<K extends string, T> = { [key in K]: T[] } & { nextCursor: string | null };

export interface AvailabilitySlot { id: string; providerId: string; startAt: string; endAt: string; createdAt: string }
