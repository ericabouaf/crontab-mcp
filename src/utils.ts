/**
 * Shared utility functions for crontab operations
 */

import crontab from 'crontab';
import { CronJob, JobListResponse, ResponseFormat } from './types.js';
import { CHARACTER_LIMIT, SPECIAL_SCHEDULES } from './constants.js';

/**
 * Load crontab for a specific user or current user
 */
export async function loadCrontab(user?: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const callback = (err: Error | null, tab: any) => {
      if (err) {
        reject(err);
      } else {
        resolve(tab);
      }
    };

    if (user) {
      crontab.load(user, callback);
    } else {
      crontab.load(callback);
    }
  });
}

/**
 * Save crontab changes
 */
export async function saveCrontab(tab: any): Promise<void> {
  return new Promise((resolve, reject) => {
    tab.save((err: Error | null) => {
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    });
  });
}

/**
 * Convert node-crontab job to our CronJob interface
 */
export function convertJob(job: any): CronJob {
  return {
    command: job.command() || '',
    schedule: job.toString().split(' ').slice(0, 5).join(' ') || null,
    comment: job.comment() || null,
    enabled: !job.isValid || job.isValid()
  };
}

/**
 * Validate cron schedule syntax
 */
export function isValidSchedule(schedule: string | null): boolean {
  if (!schedule) {
    return true; // null schedule is valid (can be set later)
  }

  // Check if it's a special schedule
  if (SPECIAL_SCHEDULES.includes(schedule as any)) {
    return true;
  }

  // Basic cron syntax validation (5 fields: minute hour day month weekday)
  const parts = schedule.trim().split(/\s+/);
  if (parts.length !== 5) {
    return false;
  }

  // Validate each field
  const ranges = [
    { min: 0, max: 59 },  // minute
    { min: 0, max: 23 },  // hour
    { min: 1, max: 31 },  // day of month
    { min: 1, max: 12 },  // month
    { min: 0, max: 7 }    // day of week (0-7, where both 0 and 7 are Sunday)
  ];

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const range = ranges[i];

    // Allow wildcards
    if (part === '*') continue;

    // Allow ranges (e.g., 1-5)
    if (part.includes('-')) {
      const [start, end] = part.split('-').map(Number);
      if (isNaN(start) || isNaN(end) || start < range.min || end > range.max) {
        return false;
      }
      continue;
    }

    // Allow step values (e.g., */5)
    if (part.includes('/')) {
      const [base, step] = part.split('/');
      if (base !== '*' && (isNaN(Number(base)) || Number(base) < range.min || Number(base) > range.max)) {
        return false;
      }
      if (isNaN(Number(step))) {
        return false;
      }
      continue;
    }

    // Allow comma-separated values (e.g., 1,2,3)
    if (part.includes(',')) {
      const values = part.split(',').map(Number);
      if (values.some(v => isNaN(v) || v < range.min || v > range.max)) {
        return false;
      }
      continue;
    }

    // Single numeric value
    const value = Number(part);
    if (isNaN(value) || value < range.min || value > range.max) {
      return false;
    }
  }

  return true;
}

/**
 * Explain a cron schedule in human-readable format
 */
export function explainSchedule(schedule: string | null): string {
  if (!schedule) {
    return 'No schedule set';
  }

  // Special schedules
  const specialExplanations: Record<string, string> = {
    '@reboot': 'At system reboot',
    '@hourly': 'Every hour',
    '@daily': 'Daily at midnight',
    '@weekly': 'Weekly at midnight Sunday',
    '@monthly': 'Monthly on the 1st at midnight',
    '@yearly': 'Yearly on January 1st at midnight',
    '@annually': 'Yearly on January 1st at midnight',
    '@midnight': 'Daily at midnight'
  };

  if (schedule in specialExplanations) {
    return specialExplanations[schedule];
  }

  // For complex schedules, just return the raw cron expression
  return `Cron schedule: ${schedule}`;
}

/**
 * Format jobs as Markdown
 */
export function formatJobsAsMarkdown(jobs: CronJob[], total: number): string {
  const lines: string[] = ['# Cron Jobs', ''];

  if (jobs.length === 0) {
    lines.push('No cron jobs found.');
    return lines.join('\n');
  }

  lines.push(`Found ${total} job${total !== 1 ? 's' : ''} (showing ${jobs.length})`);
  lines.push('');

  jobs.forEach((job, index) => {
    const jobTitle = job.comment || `Job ${index + 1}`;
    lines.push(`## ${jobTitle}`);
    lines.push(`- **Schedule**: \`${job.schedule || 'Not set'}\` ${job.schedule ? `(${explainSchedule(job.schedule)})` : ''}`);
    lines.push(`- **Command**: ${job.command}`);
    if (job.comment) {
      lines.push(`- **Comment**: ${job.comment}`);
    }
    lines.push(`- **Enabled**: ${job.enabled ? 'Yes' : 'No'}`);
    lines.push('');
  });

  return lines.join('\n');
}

/**
 * Format job list response based on format preference
 */
export function formatJobListResponse(
  response: JobListResponse,
  format: ResponseFormat
): string {
  if (format === ResponseFormat.JSON) {
    return JSON.stringify(response, null, 2);
  } else {
    let result = formatJobsAsMarkdown(response.jobs, response.total);

    if (response.has_more) {
      result += `\n\n*More results available. Use offset=${response.next_offset} to see the next page.*`;
    }

    if (response.truncated && response.truncation_message) {
      result += `\n\n**Note**: ${response.truncation_message}`;
    }

    return result;
  }
}

/**
 * Format single job response
 */
export function formatJobResponse(job: CronJob, format: ResponseFormat): string {
  if (format === ResponseFormat.JSON) {
    return JSON.stringify({ job }, null, 2);
  } else {
    return formatJobsAsMarkdown([job], 1);
  }
}

/**
 * Check character limit and truncate if necessary
 */
export function checkAndTruncate(
  response: JobListResponse,
  formatted: string
): { result: string; wasTruncated: boolean } {
  if (formatted.length <= CHARACTER_LIMIT) {
    return { result: formatted, wasTruncated: false };
  }

  // Truncate the job list
  const halfLength = Math.max(1, Math.floor(response.jobs.length / 2));
  response.jobs = response.jobs.slice(0, halfLength);
  response.count = response.jobs.length;
  response.truncated = true;
  response.truncation_message =
    `Response truncated to fit character limit. Showing ${halfLength} of ${response.total} jobs. ` +
    `Use filter_command or filter_comment parameters to narrow results.`;

  return { result: '', wasTruncated: true };
}

/**
 * Handle errors with user-friendly messages
 */
export function handleError(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message.toLowerCase();

    if (message.includes('permission') || message.includes('eacces')) {
      return 'Error: Permission denied accessing crontab. Ensure the server has proper permissions or specify user parameter if using sudo.';
    }

    if (message.includes('no crontab')) {
      return 'Error: No crontab exists for this user. Create your first job to initialize the crontab.';
    }

    if (message.includes('command not found') || message.includes('enoent')) {
      return 'Error: crontab command not found. Ensure cron is installed on your system.';
    }

    return `Error: ${error.message}`;
  }

  return `Error: An unexpected error occurred: ${String(error)}`;
}
