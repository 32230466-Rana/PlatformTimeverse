
import type { Request, Response } from 'express';
import argon2 from 'argon2';
import { pool } from '../db.ts';
import { registerSchema, loginSchema } from './authValidation.ts';
import {
  loginUser,
  refreshUser,
  logoutUser,
} from './authService.ts';

export async function register(req: Request, res: Response) {
  try {
    const result = registerSchema.safeParse(req.body);

    if (!result.success) {
      return res.status(400).json({
        error: 'Invalid registration data',
        details: result.error.issues,
      });
    }

    const { email, password, firstName, lastName, timezone } = result.data;

    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
    });

    const { rows } = await pool.query(
      'SELECT tv.register_user($1, $2, $3, $4, $5) AS id',
      [
        email.toLowerCase(),
        passwordHash,
        firstName,
        lastName,
        timezone,
      ]
    );

    return res.status(201).json({
      message: 'Account created successfully',
      userId: rows[0].id,
    });
  } catch (error: any) {
    if (error.code === '23505') {
      return res.status(409).json({
        error: 'An account with this email already exists',
      });
    }

    console.error('Registration error:', error.message);

    return res.status(500).json({
      error: 'Registration failed',
    });
  }
}

export async function login(req: Request, res: Response) {
  try {
    const result = loginSchema.safeParse(req.body);

    if (!result.success) {
      return res.status(400).json({
        error: 'Invalid login data',
      });
    }

    const { email, password } = result.data;

    const resultUser = await loginUser(email.toLowerCase(), password);

    if (!resultUser) {
      return res.status(401).json({
        error: 'Invalid email or password',
      });
    }

    res.cookie('refreshToken', resultUser.refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/auth',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    return res.status(200).json({
      message: 'Login successful',
      user: resultUser.user,
      accessToken: resultUser.accessToken,
    });
  } catch (error: any) {
    console.error('Login error:', error.message);

    return res.status(500).json({
      error: 'Login failed',
    });
  }
}
export async function refresh(req: Request, res: Response) {
  try {
    const refreshToken = req.cookies?.refreshToken;

    if (!refreshToken) {
      return res.status(401).json({
        error: 'Refresh token required',
      });
    }

    const result = await refreshUser(refreshToken);

    if (!result) {
      res.clearCookie('refreshToken', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/api/auth',
      });

      return res.status(401).json({
        error: 'Invalid or expired refresh token',
      });
    }

    res.cookie('refreshToken', result.refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/auth',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    return res.status(200).json({
      message: 'Token refreshed successfully',
      user: result.user,
      accessToken: result.accessToken,
    });
  } catch (error: any) {
    console.error('Refresh error:', error.message);

    return res.status(500).json({
      error: 'Token refresh failed',
    });
  }
}
export async function logout(req: Request, res: Response) {
  try {
    const refreshToken = req.cookies?.refreshToken;

    if (refreshToken) {
      await logoutUser(refreshToken);
    }

    res.clearCookie('refreshToken', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/auth',
    });

    return res.status(200).json({
      message: 'Logout successful',
    });
  } catch (error: any) {
    console.error('Logout error:', error.message);

    return res.status(500).json({
      error: 'Logout failed',
    });
  }
}