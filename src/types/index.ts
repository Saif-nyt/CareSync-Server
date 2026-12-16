/**
 * Shared application-level types.
 */

/** Environments the API is expected to run in. */
export type NodeEnvironment = 'development' | 'test' | 'production';

/** Extra machine-readable details attached to an error response. */
export type ApiErrorDetails = Record<string, unknown> | unknown[];

/** Body of a successful API response. */
export interface ApiSuccessBody<TData> {
  success: true;
  message: string;
  data: TData;
}

/** Body of a failed API response. */
export interface ApiErrorBody {
  success: false;
  message: string;
  errors?: ApiErrorDetails;
}
