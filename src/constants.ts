/**
 * Constants for the crontab MCP server
 */

// Maximum character limit for responses to prevent overwhelming context
export const CHARACTER_LIMIT = 25000;

// Default pagination limit for job listings
export const DEFAULT_LIMIT = 50;

// Maximum pagination limit
export const MAX_LIMIT = 100;

// Special cron schedules supported by crontab
export const SPECIAL_SCHEDULES = [
  '@reboot',
  '@hourly',
  '@daily',
  '@weekly',
  '@monthly',
  '@yearly',
  '@annually',
  '@midnight'
] as const;
