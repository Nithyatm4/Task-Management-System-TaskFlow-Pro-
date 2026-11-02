'use strict';

/** Request schemas for the auth module. */

const { z } = require('zod');
const { emailSchema, passwordSchema } = require('../../validators/common');

const registerBody = z.object({
  name: z
    .string({ required_error: 'Name is required' })
    .trim()
    .min(2, 'Name must be at least 2 characters')
    .max(100),
  email: emailSchema,
  password: passwordSchema,
  // `role` is deliberately NOT accepted here. Self-service registration always
  // produces a viewer; privileged accounts are created by an administrator.
});

const loginBody = z.object({
  email: emailSchema,
  password: z.string({ required_error: 'Password is required' }).min(1, 'Password is required'),
});

const changePasswordBody = z
  .object({
    currentPassword: z.string({ required_error: 'Current password is required' }).min(1),
    newPassword: passwordSchema,
    confirmPassword: z.string().optional(),
  })
  .refine((value) => value.confirmPassword === undefined || value.confirmPassword === value.newPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  })
  .refine((value) => value.currentPassword !== value.newPassword, {
    message: 'The new password must differ from the current password',
    path: ['newPassword'],
  });

const updateProfileBody = z
  .object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100).optional(),
    phone: z.string().trim().max(30, 'Phone must be at most 30 characters').nullable().optional(),
    avatar: z.string().trim().max(255, 'Avatar must be at most 255 characters').nullable().optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one profile field',
  });

const forgotPasswordBody = z.object({
  email: emailSchema,
});

const resetPasswordBody = z
  .object({
    token: z
      .string({ required_error: 'Reset token is required' })
      .trim()
      .min(32, 'Reset token is invalid')
      .max(256, 'Reset token is invalid'),
    password: passwordSchema,
    confirmPassword: z.string().optional(),
  })
  .refine((value) => value.confirmPassword === undefined || value.confirmPassword === value.password, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

const sessionIdParam = z.object({
  id: z.coerce.number().int('Must be a whole number').positive('A positive session id is required'),
});

module.exports = {
  registerBody,
  loginBody,
  changePasswordBody,
  updateProfileBody,
  forgotPasswordBody,
  resetPasswordBody,
  sessionIdParam,
  email: emailSchema,
  password: passwordSchema,
};
