import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { pool } from '../db.ts';

export interface AuthRequest extends Request {
  user?: {
    id: string;
    role: string;
  };
}

export async function authenticateToken(
  req: AuthRequest,
  res: Response,
  next: NextFunction
) {
  const authHeader = req.headers.authorization;

  const token = authHeader?.startsWith('Bearer ')
    ? authHeader.slice(7)
    : null;

  if (!token) {
    return res.status(401).json({
      error: 'Access token required',
    });
  }

  const secret = process.env.ACCESS_TOKEN_SECRET;

  if (!secret) {
    return res.status(500).json({
      error: 'Authentication configuration error',
    });
  }

  try {
    const decoded = jwt.verify(token, secret, {
      algorithms: ['HS256'],
    });

    if (
      typeof decoded === 'string' ||
      !decoded.sub ||
      typeof decoded.role !== 'string'
    ) {
      return res.status(401).json({
        error: 'Invalid access token',
      });
    }

    const { rows } = await pool.query(
      'SELECT is_enabled FROM tv.get_two_factor_auth_data($1)',
      [decoded.sub]
    );

    if (!rows[0]?.is_enabled) {
      return res.status(403).json({
        error: 'Two-factor authentication is required',
      });
    }

    req.user = {
      id: decoded.sub,
      role: decoded.role,
    };

    return next();
  } catch (error: unknown) {
    console.error('Authentication error:', error);

    return res.status(401).json({
      error: 'Invalid or expired access token',
    });
  }
}

export function authorizeRoles(...allowedRoles: string[]) {
  return (
    req: AuthRequest,
    res: Response,
    next: NextFunction
  ) => {
    if (!req.user) {
      return res.status(401).json({
        error: 'Authentication required',
      });
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: 'You do not have permission to access this resource',
      });
    }

    return next();
  };
}