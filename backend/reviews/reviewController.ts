import type { Request, Response } from 'express';
import type { ReviewService } from './reviewService.ts';
import {
  bookingParamsSchema,
  reviewPaginationSchema,
  reviewSchema,
  userIdSchema,
  userParamsSchema,
} from './reviewValidation.ts';

const submission = reviewSchema.strict();
const pagination = reviewPaginationSchema.strict();

type ReviewServiceMethods = Pick<ReviewService,
  'submitReview' | 'getReceivedReviews' | 'getSubmittedReviews' | 'getReviewSummary'
>;

type ActorId = string | null;
type AuthenticatedHandler = (
  req: Request,
  res: Response,
  actorId: string,
) => Promise<Response>;

// Return only the verified session's UUID, or null when unauthenticated.
export type ResolveActorId = (req: Request) => ActorId | Promise<ActorId>;

function handleReviewError(res: Response, error: unknown) {
  const failure = { error: 'Review request failed' };
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return res.status(500).json(failure);
  }

  if (
    error.code === '23505' &&
    'constraint' in error &&
    error.constraint === 'reviews_booking_id_reviewer_id_key'
  ) {
    return res.status(409).json({ error: 'Review already submitted' });
  }

  if (error.code === 'P0001' && 'message' in error) {
    if (error.message === 'invalid cursor') {
      return res.status(400).json({ error: 'Invalid review cursor' });
    }
    if (error.message === 'ineligible') {
      return res.status(409).json({ error: 'Booking is not eligible for review' });
    }
    if (error.message === 'disabled' || error.message === 'unauthorized') {
      return res.status(403).json({ error: 'Access denied' });
    }
  }
  return res.status(500).json(failure);
}

export function createReviewController(service: ReviewServiceMethods, resolveActorId: ResolveActorId) {
  function authenticated(handler: AuthenticatedHandler) {
    return async (req: Request, res: Response) => {
      let identity;
      try {
        const actorId = await resolveActorId(req);
        identity = userIdSchema.safeParse(actorId);
      } catch {
        return res.status(500).json({ error: 'Unable to verify identity' });
      }
      if (!identity.success) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      try {
        return await handler(req, res, identity.data);
      } catch (error) {
        return handleReviewError(res, error);
      }
    };
  }

  return {
    submitReview: authenticated(async (req, res, actorId) => {
      const params = bookingParamsSchema.safeParse(req.params);
      const body = submission.safeParse(req.body);
      if (!params.success || !body.success) {
        return res.status(400).json({ error: 'Invalid booking ID or review data' });
      }
      const review = await service.submitReview(actorId, params.data.bookingId, body.data);
      return res.status(201).json(review);
    }),

    getReceivedReviews: authenticated(async (req, res, actorId) => {
      const params = userParamsSchema.safeParse(req.params);
      const page = pagination.safeParse(req.query);
      if (!params.success || !page.success) {
        return res.status(400).json({ error: 'Invalid user ID or pagination' });
      }
      const reviews = await service.getReceivedReviews(actorId, params.data.userId, page.data);
      return res.status(200).json(reviews);
    }),

    getSubmittedReviews: authenticated(async (req, res, actorId) => {
      const page = pagination.safeParse(req.query);
      if (!page.success) {
        return res.status(400).json({ error: 'Invalid pagination' });
      }
      const reviews = await service.getSubmittedReviews(actorId, page.data);
      return res.status(200).json(reviews);
    }),

    getReviewSummary: authenticated(async (req, res, actorId) => {
      const params = userParamsSchema.safeParse(req.params);
      if (!params.success) {
        return res.status(400).json({ error: 'Invalid user ID' });
      }
      const summary = await service.getReviewSummary(actorId, params.data.userId);
      return res.status(200).json(summary);
    }),
  };
}
