'use strict';

/** HTTP layer for the auth module. No SQL, no business rules. */

const asyncHandler = require('../../utils/asyncHandler');
const { send, created } = require('../../utils/respond');
const service = require('./auth.service');

const register = asyncHandler(async (req, res) => {
  const result = await service.register(req.body, req);

  return created(req, res, {
    data: result,
    // Legacy shape expected by frontend/pages/register.html
    legacy: { message: 'Registered successfully', token: result.token, user: result.user },
  });
});

const login = asyncHandler(async (req, res) => {
  const result = await service.login(req.body, req);

  return send(req, res, {
    data: result,
    // Legacy shape expected by frontend/index.html
    legacy: { message: 'Login successful', token: result.token, user: result.user },
  });
});

const profile = asyncHandler(async (req, res) => {
  const user = await service.getProfile(req.user.id);

  return send(req, res, {
    data: user,
    // Legacy shape: a bare user object.
    legacy: user,
  });
});

const updateProfile = asyncHandler(async (req, res) => {
  const user = await service.updateProfile(req.user.id, req.body, req);

  return send(req, res, {
    data: user,
    legacy: { message: 'Profile updated successfully', user },
  });
});

const changePassword = asyncHandler(async (req, res) => {
  const result = await service.changePassword(req.user.id, req.body, {
    currentJti: req.tokenClaims?.jti ?? null,
    req,
  });

  return send(req, res, {
    data: result,
    legacy: { message: 'Password changed successfully' },
  });
});

const forgotPassword = asyncHandler(async (req, res) => {
  const result = await service.forgotPassword(req.body.email, req);

  return send(req, res, {
    data: result,
    legacy: { message: result.message },
  });
});

const resetPassword = asyncHandler(async (req, res) => {
  const result = await service.resetPassword(req.body);

  return send(req, res, {
    data: result,
    legacy: { message: 'Password reset successfully. You can now sign in.' },
  });
});

const listSessions = asyncHandler(async (req, res) => {
  const sessions = await service.listSessions(req.user.id, req.tokenClaims?.jti ?? null);

  return send(req, res, {
    data: sessions,
    legacy: sessions,
  });
});

const revokeSession = asyncHandler(async (req, res) => {
  const result = await service.revokeSession(
    req.user.id,
    req.params.id,
    req.tokenClaims?.jti ?? null,
    req
  );

  return send(req, res, {
    data: result,
    legacy: { message: 'Session revoked' },
  });
});

const logout = asyncHandler(async (req, res) => {
  const result = await service.logout(req.user.id, req.tokenClaims?.jti, req);

  return send(req, res, {
    data: result,
    legacy: { message: 'Logged out successfully' },
  });
});

const logoutAll = asyncHandler(async (req, res) => {
  const result = await service.logoutAll(req.user.id, req);

  return send(req, res, {
    data: result,
    legacy: { message: 'All sessions logged out' },
  });
});

module.exports = {
  register,
  login,
  profile,
  updateProfile,
  changePassword,
  forgotPassword,
  resetPassword,
  listSessions,
  revokeSession,
  logout,
  logoutAll,
};
