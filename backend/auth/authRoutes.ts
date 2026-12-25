
import { Router } from 'express';

import {
    register, login, refresh,
    logout,
    verifyEmail,
    resendVerification,
    forgotPassword,
    resetPassword,
    changePassword,
    me,
    enrollTwoFactor,
confirmTwoFactor,
verifyTwoFactor,
verifyTwoFactorRecovery,
} from './authController.ts';

import {
    authenticateToken,
    authorizeRoles,
} from '../middleware/authMiddleware.ts';

const router = Router();

// Public authentication routes
router.post('/register', register);
router.post('/login', login);
// Two-factor authentication
router.post('/2fa/enroll', enrollTwoFactor);
router.post('/2fa/confirm', confirmTwoFactor);
router.post('/2fa/verify', verifyTwoFactor);
router.post('/2fa/recovery', verifyTwoFactorRecovery);
router.post('/refresh', refresh);
router.post('/logout', logout);

// Email verification
router.post('/verify-email', verifyEmail);
router.post('/resend-verification', resendVerification);

// Password recovery
router.post('/forgot-password', forgotPassword);
router.post('/reset-password', resetPassword);

// Authenticated routes
router.get('/me', authenticateToken, me);
router.post('/change-password', authenticateToken, changePassword);

// Example: Admin-only route
router.get(
    '/admin',
    authenticateToken,
    authorizeRoles('ADMIN'),
    (req, res) => {
        return res.status(200).json({
            message: 'Admin access granted',
        });
    }
);

export default router;
