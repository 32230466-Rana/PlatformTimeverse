/** One function per backend route. Paths, methods, headers and bodies follow the backend's validation schemas. */
import { api } from './client';
import type {
  AuditLog, AuthProfile, Booking, BookingRole, BookingStatus, Cancellation, Category, Completion, Contribution, Conversation,
  CursorPage, DisputeDetails, DisputeEntry, Escrow, HistoryEntry, Message, Notification, NotificationType, OwnedService,
  PagedByOffset, PagedByPage, Profile, Report, ReportReason, ReportStatus, ReservedCredits, Resolution, Review, ReviewSummary,
  ServiceDetail, ServiceSummary, SessionUser, Skill, WalletTransaction, Wish, WishStatus, AvailabilitySlot,
} from './types';

export const uuid = () => crypto.randomUUID();
const idem = (key: string) => ({ headers: { 'Idempotency-Key': key } });

// ---------- auth ----------
export type LoginStage = '2fa-required' | '2fa-enrollment-required';
export interface LoginResponse { message: string; stage: LoginStage; challengeToken: string }
export interface SessionResponse { message: string; user: SessionUser; accessToken: string; recoveryCodes?: string[] }
export interface EnrollResponse { message: string; challengeToken: string; qrCode: string; secret: string }

export const auth = {
  register: (body: { email: string; password: string; firstName: string; lastName: string; timezone: string }) =>
    api.post<{ message: string; userId: string }>('/api/auth/register', body, { auth: false }),
  login: (email: string, password: string) => api.post<LoginResponse>('/api/auth/login', { email, password }, { auth: false }),
  enroll: (challengeToken: string) => api.post<EnrollResponse>('/api/auth/2fa/enroll', { challengeToken }, { auth: false }),
  confirm2fa: (challengeToken: string, code: string) => api.post<SessionResponse>('/api/auth/2fa/confirm', { challengeToken, code }, { auth: false }),
  verify2fa: (challengeToken: string, code: string) => api.post<SessionResponse>('/api/auth/2fa/verify', { challengeToken, code }, { auth: false }),
  recovery: (challengeToken: string, recoveryCode: string) => api.post<SessionResponse>('/api/auth/2fa/recovery', { challengeToken, recoveryCode }, { auth: false }),
  logout: () => api.post<{ message: string }>('/api/auth/logout', undefined, { auth: false }),
  verifyEmail: (token: string) => api.post<{ message: string }>('/api/auth/verify-email', { token }, { auth: false }),
  resendVerification: (email: string) => api.post<{ message: string }>('/api/auth/resend-verification', { email }, { auth: false }),
  forgotPassword: (email: string) => api.post<{ message: string }>('/api/auth/forgot-password', { email }, { auth: false }),
  resetPassword: (token: string, password: string) => api.post<{ message: string }>('/api/auth/reset-password', { token, password }, { auth: false }),
  changePassword: (currentPassword: string, newPassword: string) => api.post<{ message: string }>('/api/auth/change-password', { currentPassword, newPassword }),
  me: () => api.get<{ user: AuthProfile }>('/api/auth/me'),
};

// ---------- profile & skills ----------
export interface ProfilePatch { firstName?: string; lastName?: string; bio?: string | null; profileImage?: string | null; location?: string | null; timezone?: string }
export const profiles = {
  me: () => api.get<{ profile: Profile }>('/api/me/profile'),
  update: (patch: ProfilePatch) => api.patch<{ message: string; profile: Profile }>('/api/me/profile', patch),
  publicProfile: (userId: string) => api.get<{ profile: Profile }>(`/api/users/${userId}/profile`, undefined, { auth: false }),
};
export const skills = {
  list: (search?: string, page = 1, limit = 20) => api.get<PagedByPage<Skill>>('/api/skills', { search, page, limit }, { auth: false }),
  create: (name: string) => api.post<{ data: Skill }>('/api/skills', { name }),
  mine: () => api.get<{ data: Skill[] }>('/api/me/skills'),
  add: (skillId: string) => api.put<null>(`/api/me/skills/${skillId}`),
  remove: (skillId: string) => api.del<null>(`/api/me/skills/${skillId}`),
};

// ---------- catalogue ----------
export const categories = {
  list: (search?: string, page = 1, limit = 100) => api.get<PagedByPage<Category>>('/api/categories', { search, page, limit }, { auth: false }),
  /** Any signed-in member may add a category; the database folds duplicates (case and spacing) into the existing one. */
  create: (name: string) => api.post<{ data: Category }>('/api/categories', { name }),
};
export interface ServiceFilters { categoryId?: string; providerId?: string; search?: string; minCost?: number; maxCost?: number; page?: number; limit?: number }
export interface ServiceInput { categoryId: string; title: string; description: string; durationMinutes: number; costMinutes: number }
export const services = {
  list: (f: ServiceFilters = {}) => api.get<PagedByPage<ServiceSummary>>('/api/services', { ...f }, { auth: false }),
  get: (id: string) => api.get<{ data: ServiceDetail }>(`/api/services/${id}`, undefined, { auth: false }),
  create: (input: ServiceInput) => api.post<{ message: string; data: OwnedService }>('/api/services', input),
  update: (id: string, changes: Partial<ServiceInput>) => api.patch<{ message: string; data: OwnedService }>(`/api/services/${id}`, changes),
  setStatus: (id: string, isActive: boolean) => api.patch<{ message: string; data: OwnedService }>(`/api/services/${id}/status`, { isActive }),
};

// ---------- availability ----------
export const availability = {
  forProvider: (providerId: string) => api.get<{ slots: AvailabilitySlot[] }>(`/api/users/${providerId}/availability`, undefined, { auth: false }),
  mine: () => api.get<{ slots: AvailabilitySlot[] }>('/api/me/availability'),
  add: (startAt: string, endAt: string) => api.post<{ slot: AvailabilitySlot }>('/api/me/availability', { startAt, endAt }),
  remove: (id: string) => api.del<null>(`/api/me/availability/${id}`),
};

// ---------- wallet ----------
export const wallet = {
  balance: () => api.get<{ balanceMinutes: string }>('/api/wallet'),
  transactions: (limit = 20, offset = 0) => api.get<{ transactions: WalletTransaction[]; pagination: PagedByOffset }>('/api/wallet/transactions', { limit, offset }),
  reserved: () => api.get<{ reserved: ReservedCredits }>('/api/bookings/reserved-credits'),
};

// ---------- bookings ----------
export interface BookingListQuery { limit?: number; offset?: number; role?: BookingRole; status?: BookingStatus }
export const bookings = {
  create: (key: string, body: { serviceId: string; providerId: string; startAt: string; wishId?: string }) =>
    api.post<{ booking: Booking }>('/api/bookings', body, idem(key)),
  list: (q: BookingListQuery = {}) => api.get<{ bookings: Booking[]; pagination: PagedByOffset }>('/api/bookings', { ...q }),
  get: (id: string) => api.get<{ booking: Booking }>(`/api/bookings/${id}`),
  accept: (id: string) => api.post<{ booking: Booking }>(`/api/bookings/${id}/accept`),
  reject: (id: string) => api.post<{ booking: Booking }>(`/api/bookings/${id}/reject`),
  cancellationPreview: (id: string) => api.get<{ cancellation: Cancellation }>(`/api/bookings/${id}/cancellation`),
  cancel: (id: string, reason?: string) => api.post<{ booking: Booking; cancellation: Cancellation }>(`/api/bookings/${id}/cancel`, reason ? { reason } : {}),
  confirm: (id: string) => api.post<{ booking: Booking; completion: Completion }>(`/api/bookings/${id}/confirm`, {}),
  noReport: (id: string) => api.post<{ booking: Booking; completion: Completion }>(`/api/bookings/${id}/no-report`, {}),
  completion: (id: string) => api.get<{ completion: Completion }>(`/api/bookings/${id}/completion`),
  history: (id: string) => api.get<{ history: HistoryEntry[] }>(`/api/bookings/${id}/history`),
  escrow: (id: string) => api.get<{ escrow: Escrow }>(`/api/bookings/${id}/escrow`),
};

// ---------- wishes ----------
export interface WishListQuery { limit?: number; offset?: number; mine?: boolean; status?: WishStatus; categoryId?: string }
export const wishes = {
  list: (q: WishListQuery = {}) => api.get<{ wishes: Wish[]; pagination: PagedByOffset }>('/api/wishes', { ...q, mine: q.mine === undefined ? undefined : String(q.mine) }),
  get: (id: string) => api.get<{ wish: Wish }>(`/api/wishes/${id}`),
  create: (key: string, body: { categoryId: string; title: string; description: string; targetMinutes: string }) =>
    api.post<{ wish: Wish }>('/api/wishes', body, idem(key)),
  contribute: (key: string, id: string, amountMinutes: string) =>
    api.post<{ wish: Wish; contribution: Contribution }>(`/api/wishes/${id}/contributions`, { amountMinutes }, idem(key)),
  myContributions: (limit = 20, offset = 0) => api.get<{ contributions: Contribution[]; pagination: PagedByOffset }>('/api/wishes/my-contributions', { limit, offset }),
  myContributionsTo: (id: string, limit = 20, offset = 0) => api.get<{ contributions: Contribution[]; pagination: PagedByOffset }>(`/api/wishes/${id}/contributions`, { limit, offset }),
  cancel: (id: string) => api.post<{ wish: Wish }>(`/api/wishes/${id}/cancel`, {}),
};

// ---------- reviews ----------
export const reviews = {
  submit: (bookingId: string, rating: number, comment?: string) => api.post<Review>(`/api/bookings/${bookingId}/reviews`, comment ? { rating, comment } : { rating }),
  received: (userId: string, limit = 20, cursor?: string) => api.get<CursorPage<'reviews', Review>>(`/api/users/${userId}/reviews`, { limit, cursor }),
  summary: (userId: string) => api.get<ReviewSummary>(`/api/users/${userId}/reviews/summary`),
  mine: (limit = 20, cursor?: string) => api.get<CursorPage<'reviews', Review>>('/api/reviews/me', { limit, cursor }),
};

// ---------- chat ----------
export const chat = {
  conversations: (limit = 50, cursor?: string) => api.get<CursorPage<'conversations', Conversation>>('/api/conversations', { limit, cursor }),
  conversation: (id: string) => api.get<Conversation>(`/api/conversations/${id}`),
  forBooking: (bookingId: string) => api.get<Conversation>(`/api/bookings/${bookingId}/conversation`),
  messages: (id: string, limit = 50, cursor?: string) => api.get<CursorPage<'messages', Message>>(`/api/conversations/${id}/messages`, { limit, cursor }),
  send: (id: string, content: string) => api.post<Message>(`/api/conversations/${id}/messages`, { content }),
  markRead: (id: string, throughMessageId: string) => api.patch<{ conversationId: string; throughMessageId: string; updatedCount: number }>(`/api/conversations/${id}/read`, { throughMessageId }),
  disputeMessages: (bookingId: string, limit = 50, cursor?: string) =>
    api.get<CursorPage<'messages', Message> & { bookingId: string; conversationId: string }>(`/api/admin/disputes/${bookingId}/messages`, { limit, cursor }),
};

// ---------- notifications ----------
export const notifications = {
  list: (q: { limit?: number; cursor?: string; unreadOnly?: boolean; type?: NotificationType } = {}) =>
    api.get<CursorPage<'notifications', Notification>>('/api/notifications', { ...q, unreadOnly: q.unreadOnly === undefined ? undefined : String(q.unreadOnly) }),
  unreadCount: () => api.get<{ unreadCount: string }>('/api/notifications/unread-count'),
  markRead: (id: string) => api.patch<{ id: string; readAt: string }>(`/api/notifications/${id}/read`, {}),
  markAllRead: () => api.patch<{ updatedCount: string }>('/api/notifications/read-all', {}),
};

// ---------- reports, disputes, audit ----------
export const disputes = {
  report: (bookingId: string, reason: ReportReason, description: string) => api.post<Report>(`/api/bookings/${bookingId}/reports`, { reason, description }),
  myReports: (status?: ReportStatus, limit = 20, cursor?: string) => api.get<CursorPage<'reports', Report>>('/api/reports/me', { status, limit, cursor }),
  reportDetails: (reportId: string) => api.get<Report>(`/api/reports/${reportId}`),
  resolution: (bookingId: string) => api.get<Resolution>(`/api/bookings/${bookingId}/resolution`),
  queue: (status?: 'DISPUTED' | 'UNDER_REVIEW', limit = 20, cursor?: string) => api.get<CursorPage<'disputes', DisputeEntry>>('/api/admin/disputes', { status, limit, cursor }),
  details: (bookingId: string) => api.get<DisputeDetails>(`/api/admin/disputes/${bookingId}`),
  resolve: (bookingId: string, body: { providerCreditMinutes: string; serviceOccurred: boolean; resolutionNotes: string }) =>
    api.post<Resolution>(`/api/admin/disputes/${bookingId}/resolution`, body),
};
export interface AuditQuery { limit?: number; cursor?: string; actorUserId?: string; entityId?: string; requestId?: string; action?: string; entityType?: string; outcome?: 'SUCCESS' | 'FAILURE'; from?: string; to?: string; search?: string }
export const audit = {
  list: (q: AuditQuery = {}) => api.get<CursorPage<'auditLogs', AuditLog>>('/api/admin/audit-logs', { ...q }),
  details: (id: string) => api.get<AuditLog>(`/api/admin/audit-logs/${id}`),
};
