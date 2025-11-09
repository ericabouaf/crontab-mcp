/**
 * TypeScript type definitions for crontab MCP server
 */

export enum ResponseFormat {
  MARKDOWN = "markdown",
  JSON = "json"
}

export interface CronJob {
  command: string;
  schedule: string | null;
  comment: string | null;
  enabled: boolean;
}

export interface JobListResponse {
  total: number;
  count: number;
  offset: number;
  jobs: CronJob[];
  has_more: boolean;
  next_offset?: number;
  truncated?: boolean;
  truncation_message?: string;
}

export interface JobResponse {
  job: CronJob;
}

export interface OperationResult {
  success: boolean;
  message: string;
  job?: CronJob;
}
