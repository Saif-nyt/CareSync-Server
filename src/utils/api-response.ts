/**
 * Helpers that enforce a single, predictable response envelope:
 *   success -> { success: true,  message, data }
 *   failure -> { success: false, message, errors? }
 */

import type { Response } from 'express';

import type { ApiErrorBody, ApiErrorDetails, ApiSuccessBody } from '../types/index.js';

interface SuccessOptions<TData> {
  statusCode?: number;
  message: string;
  data: TData;
}

export function sendSuccess<TData>(res: Response, options: SuccessOptions<TData>): Response {
  const body: ApiSuccessBody<TData> = {
    success: true,
    message: options.message,
    data: options.data,
  };

  return res.status(options.statusCode ?? 200).json(body);
}

export function sendError(
  res: Response,
  statusCode: number,
  message: string,
  errors?: ApiErrorDetails,
): Response {
  const body: ApiErrorBody = { success: false, message };

  if (errors !== undefined) {
    body.errors = errors;
  }

  return res.status(statusCode).json(body);
}
