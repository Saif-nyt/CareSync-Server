/**
 * Minimal, dependency-free logger.
 *
 * Kept intentionally small: it centralizes log formatting so the transport can
 * be swapped (e.g. for a JSON logger or a hosted log service) without touching
 * call sites.
 */

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_COLORS: Record<LogLevel, string> = {
  debug: '\u001b[90m', // grey
  info: '\u001b[36m', // cyan
  warn: '\u001b[33m', // yellow
  error: '\u001b[31m', // red
};

const RESET = '\u001b[0m';

function write(level: LogLevel, message: string, meta: unknown[]): void {
  const timestamp = new Date().toISOString();
  const label = level.toUpperCase().padEnd(5);
  const prefix = `${LEVEL_COLORS[level]}${label}${RESET} ${timestamp} — ${message}`;

  const sink = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;

  if (meta.length > 0) {
    sink(prefix, ...meta);
    return;
  }

  sink(prefix);
}

export const logger = {
  debug: (message: string, ...meta: unknown[]): void => write('debug', message, meta),
  info: (message: string, ...meta: unknown[]): void => write('info', message, meta),
  warn: (message: string, ...meta: unknown[]): void => write('warn', message, meta),
  error: (message: string, ...meta: unknown[]): void => write('error', message, meta),
};
