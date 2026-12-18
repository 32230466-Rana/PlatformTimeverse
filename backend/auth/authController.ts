import type { Request, Response } from 'express';
import argon2 from 'argon2';
import { pool } from '../db.ts';
import { registerSchema } from './authValidation.ts';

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