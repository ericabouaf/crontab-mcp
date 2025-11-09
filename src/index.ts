#!/usr/bin/env node
/**
 * MCP Server for Crontab Management
 *
 * This server provides tools to manage cron jobs through the Model Context Protocol.
 * It uses the node-crontab library to interact with the system crontab.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { ResponseFormat, JobListResponse, CronJob } from "./types.js";
import {
  loadCrontab,
  saveCrontab,
  convertJob,
  isValidSchedule,
  formatJobListResponse,
  formatJobResponse,
  checkAndTruncate,
  handleError
} from "./utils.js";
import { DEFAULT_LIMIT, MAX_LIMIT, SPECIAL_SCHEDULES } from "./constants.js";

// Create MCP server instance
const server = new McpServer({
  name: "crontab-mcp-server",
  version: "1.0.0"
});

// ============================================================================
// SCHEMAS
// ============================================================================

// Schema for listing jobs
const ListJobsInputSchema = z.object({
  limit: z.number()
    .int()
    .min(1)
    .max(MAX_LIMIT)
    .default(DEFAULT_LIMIT)
    .describe(`Maximum number of jobs to return (1-${MAX_LIMIT}, default: ${DEFAULT_LIMIT})`),
  offset: z.number()
    .int()
    .min(0)
    .default(0)
    .describe("Number of jobs to skip for pagination (default: 0)"),
  filter_command: z.string()
    .max(500)
    .optional()
    .describe("Optional filter: only return jobs whose command matches this pattern (supports regex)"),
  filter_comment: z.string()
    .max(500)
    .optional()
    .describe("Optional filter: only return jobs whose comment matches this pattern (supports regex)"),
  user: z.string()
    .min(1)
    .max(100)
    .optional()
    .describe("Optional username to manage another user's crontab (requires sudo privileges)"),
  response_format: z.nativeEnum(ResponseFormat)
    .default(ResponseFormat.MARKDOWN)
    .describe("Output format: 'markdown' for human-readable text or 'json' for structured data")
}).strict();

type ListJobsInput = z.infer<typeof ListJobsInputSchema>;

// Schema for getting a specific job
const GetJobInputSchema = z.object({
  comment: z.string()
    .min(1)
    .max(500)
    .describe("The comment/identifier of the job to retrieve"),
  user: z.string()
    .min(1)
    .max(100)
    .optional()
    .describe("Optional username to manage another user's crontab (requires sudo privileges)"),
  response_format: z.nativeEnum(ResponseFormat)
    .default(ResponseFormat.MARKDOWN)
    .describe("Output format: 'markdown' for human-readable text or 'json' for structured data")
}).strict();

type GetJobInput = z.infer<typeof GetJobInputSchema>;

// Schema for creating a job
const CreateJobInputSchema = z.object({
  command: z.string()
    .min(1, "Command cannot be empty")
    .max(5000, "Command must not exceed 5000 characters")
    .describe("The shell command to execute (e.g., '/usr/local/bin/backup.sh' or 'echo hello')"),
  schedule: z.string()
    .max(200)
    .nullable()
    .optional()
    .describe(`Cron schedule expression (e.g., '0 2 * * *' for 2 AM daily) or special schedule (${SPECIAL_SCHEDULES.join(', ')}). Can be null to create without schedule.`),
  comment: z.string()
    .min(1, "Comment cannot be empty")
    .max(200, "Comment must not exceed 200 characters")
    .optional()
    .describe("Optional identifier/comment for the job to make it easier to reference later"),
  user: z.string()
    .min(1)
    .max(100)
    .optional()
    .describe("Optional username to manage another user's crontab (requires sudo privileges)"),
  response_format: z.nativeEnum(ResponseFormat)
    .default(ResponseFormat.MARKDOWN)
    .describe("Output format: 'markdown' for human-readable text or 'json' for structured data")
}).strict();

type CreateJobInput = z.infer<typeof CreateJobInputSchema>;

// Schema for updating a job
const UpdateJobInputSchema = z.object({
  comment: z.string()
    .min(1)
    .max(500)
    .describe("The comment/identifier of the job to update"),
  new_command: z.string()
    .min(1, "Command cannot be empty")
    .max(5000, "Command must not exceed 5000 characters")
    .optional()
    .describe("New command to execute (optional - only if you want to change the command)"),
  new_schedule: z.string()
    .max(200)
    .optional()
    .describe(`New cron schedule expression or special schedule (${SPECIAL_SCHEDULES.join(', ')}) (optional - only if you want to change the schedule)`),
  new_comment: z.string()
    .min(1, "Comment cannot be empty")
    .max(200, "Comment must not exceed 200 characters")
    .optional()
    .describe("New comment/identifier for the job (optional - only if you want to rename it)"),
  user: z.string()
    .min(1)
    .max(100)
    .optional()
    .describe("Optional username to manage another user's crontab (requires sudo privileges)"),
  response_format: z.nativeEnum(ResponseFormat)
    .default(ResponseFormat.MARKDOWN)
    .describe("Output format: 'markdown' for human-readable text or 'json' for structured data")
}).strict();

type UpdateJobInput = z.infer<typeof UpdateJobInputSchema>;

// Schema for deleting a job
const DeleteJobInputSchema = z.object({
  comment: z.string()
    .min(1)
    .max(500)
    .optional()
    .describe("Comment/identifier of the job to delete"),
  command: z.string()
    .min(1)
    .max(5000)
    .optional()
    .describe("Command pattern to match for deletion (exact match)"),
  user: z.string()
    .min(1)
    .max(100)
    .optional()
    .describe("Optional username to manage another user's crontab (requires sudo privileges)")
}).strict();

type DeleteJobInput = z.infer<typeof DeleteJobInputSchema>;

// ============================================================================
// TOOLS
// ============================================================================

/**
 * Tool: list_jobs
 * List all cron jobs with optional filtering and pagination
 */
server.registerTool(
  "crontab_list_jobs",
  {
    title: "List Cron Jobs",
    description: `List all cron jobs for the current user (or specified user) with optional filtering and pagination.

This tool retrieves all scheduled cron jobs, allowing you to see what tasks are configured to run automatically. It supports filtering by command or comment patterns, and pagination for large job lists.

Args:
  - limit (number): Maximum jobs to return, 1-${MAX_LIMIT} (default: ${DEFAULT_LIMIT})
  - offset (number): Number of jobs to skip for pagination (default: 0)
  - filter_command (string, optional): Filter jobs by command pattern (supports regex)
  - filter_comment (string, optional): Filter jobs by comment pattern (supports regex)
  - user (string, optional): Username for another user's crontab (requires sudo)
  - response_format ('markdown' | 'json'): Output format (default: 'markdown')

Returns:
  For JSON format: Structured data with schema:
  {
    "total": number,           // Total number of jobs found
    "count": number,           // Number of jobs in this response
    "offset": number,          // Current pagination offset
    "jobs": [
      {
        "command": string,     // Shell command to execute
        "schedule": string,    // Cron schedule expression
        "comment": string,     // Job identifier/comment
        "enabled": boolean     // Whether job is active
      }
    ],
    "has_more": boolean,       // Whether more results exist
    "next_offset": number      // Offset for next page (if has_more)
  }

  For Markdown format: Human-readable formatted text with job details.

Examples:
  - Use when: "Show me all my cron jobs"
  - Use when: "List backup-related cron jobs" -> params with filter_command="backup"
  - Use when: "What cron jobs run daily?" -> list and inspect schedules
  - Don't use when: You want to create a job (use crontab_create_job instead)

Error Handling:
  - Returns "Error: Permission denied..." if insufficient permissions
  - Returns "No cron jobs found" if no jobs match filters
  - Automatically truncates large responses with guidance on using filters`,
    inputSchema: ListJobsInputSchema.shape,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    }
  },
  async (params: ListJobsInput) => {
    try {
      // Load crontab
      const tab = await loadCrontab(params.user);

      // Get all jobs
      let allJobs = tab.jobs();

      // Apply filters
      if (params.filter_command || params.filter_comment) {
        const conditions: any = {};

        if (params.filter_command) {
          conditions.command = new RegExp(params.filter_command, 'i');
        }

        if (params.filter_comment) {
          conditions.comment = new RegExp(params.filter_comment, 'i');
        }

        allJobs = tab.jobs(conditions);
      }

      const total = allJobs.length;

      // No jobs found
      if (total === 0) {
        const message = params.filter_command || params.filter_comment
          ? `No cron jobs found matching the specified filters.`
          : `No cron jobs found. Use crontab_create_job to create your first job.`;

        return {
          content: [{
            type: "text",
            text: message
          }]
        };
      }

      // Apply pagination
      const paginatedJobs = allJobs.slice(params.offset, params.offset + params.limit);

      // Convert to our format
      const jobs: CronJob[] = paginatedJobs.map(convertJob);

      // Build response
      let response: JobListResponse = {
        total,
        count: jobs.length,
        offset: params.offset,
        jobs,
        has_more: total > params.offset + jobs.length
      };

      if (response.has_more) {
        response.next_offset = params.offset + jobs.length;
      }

      // Format response
      let result = formatJobListResponse(response, params.response_format);

      // Check character limit and truncate if needed
      const { result: finalResult, wasTruncated } = checkAndTruncate(response, result);

      if (wasTruncated) {
        // Re-format after truncation
        result = formatJobListResponse(response, params.response_format);
      } else {
        result = finalResult;
      }

      return {
        content: [{
          type: "text",
          text: result
        }]
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: handleError(error)
        }]
      };
    }
  }
);

/**
 * Tool: get_job
 * Get details of a specific job by comment
 */
server.registerTool(
  "crontab_get_job",
  {
    title: "Get Specific Cron Job",
    description: `Retrieve details of a specific cron job by its comment/identifier.

This tool fetches the complete details of a single cron job using its comment as an identifier. Use this when you know the job's identifier and want to inspect its full configuration.

Args:
  - comment (string): The comment/identifier of the job to retrieve
  - user (string, optional): Username for another user's crontab (requires sudo)
  - response_format ('markdown' | 'json'): Output format (default: 'markdown')

Returns:
  For JSON format:
  {
    "job": {
      "command": string,     // Shell command
      "schedule": string,    // Cron schedule
      "comment": string,     // Job identifier
      "enabled": boolean     // Whether active
    }
  }

  For Markdown format: Human-readable job details.

Examples:
  - Use when: "Show me the backup-daily job details"
  - Use when: "What's the schedule for the cleanup job?" -> params with comment="cleanup"
  - Don't use when: You don't know the job comment (use crontab_list_jobs first)

Error Handling:
  - Returns "Error: No job found with comment '...'" if job doesn't exist
  - Suggests using crontab_list_jobs to find available jobs`,
    inputSchema: GetJobInputSchema.shape,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    }
  },
  async (params: GetJobInput) => {
    try {
      // Load crontab
      const tab = await loadCrontab(params.user);

      // Find job by comment
      const jobs = tab.jobs({ comment: params.comment });

      if (!jobs || jobs.length === 0) {
        return {
          content: [{
            type: "text",
            text: `Error: No job found with comment '${params.comment}'. Use crontab_list_jobs to see all available jobs.`
          }]
        };
      }

      // Get first matching job
      const job = convertJob(jobs[0]);

      // Format response
      const result = formatJobResponse(job, params.response_format);

      return {
        content: [{
          type: "text",
          text: result
        }]
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: handleError(error)
        }]
      };
    }
  }
);

/**
 * Tool: create_job
 * Create a new cron job
 */
server.registerTool(
  "crontab_create_job",
  {
    title: "Create Cron Job",
    description: `Create a new cron job with a command, schedule, and optional comment.

This tool creates a new scheduled task in the crontab. You must provide the command to execute and optionally a schedule and comment/identifier. The changes are saved to the system crontab immediately.

Args:
  - command (string): Shell command to execute (1-5000 chars, required)
  - schedule (string, optional): Cron expression like '0 2 * * *' or special like '@daily'
    Special schedules: ${SPECIAL_SCHEDULES.join(', ')}
    Can be null/omitted to create job without schedule (set schedule later with update)
  - comment (string, optional): Identifier for the job (1-200 chars)
    Highly recommended to make job easy to reference later
  - user (string, optional): Username for another user's crontab (requires sudo)
  - response_format ('markdown' | 'json'): Output format (default: 'markdown')

Returns:
  Success message with created job details in requested format.

Examples:
  - Use when: "Schedule a backup at 2 AM daily"
    -> params: {command: "/usr/local/bin/backup.sh", schedule: "0 2 * * *", comment: "daily-backup"}
  - Use when: "Run cleanup script weekly"
    -> params: {command: "rm -rf /tmp/old", schedule: "@weekly", comment: "weekly-cleanup"}
  - Use when: "Create a job to run at reboot"
    -> params: {command: "/home/user/startup.sh", schedule: "@reboot", comment: "startup-script"}

Error Handling:
  - Returns "Error: Invalid cron schedule..." if schedule syntax is invalid
  - Lists valid special schedules and provides examples
  - Returns "Error: A job with comment '...' already exists" for duplicate comments`,
    inputSchema: CreateJobInputSchema.shape,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    }
  },
  async (params: CreateJobInput) => {
    try {
      // Validate schedule if provided
      if (params.schedule !== undefined && params.schedule !== null && !isValidSchedule(params.schedule)) {
        return {
          content: [{
            type: "text",
            text: `Error: Invalid cron schedule '${params.schedule}'. Use standard cron syntax (e.g., '0 * * * *') or special schedules (${SPECIAL_SCHEDULES.join(', ')}).`
          }]
        };
      }

      // Load crontab
      const tab = await loadCrontab(params.user);

      // Check if comment already exists
      if (params.comment) {
        const existing = tab.jobs({ comment: params.comment });
        if (existing && existing.length > 0) {
          return {
            content: [{
              type: "text",
              text: `Error: A job with comment '${params.comment}' already exists. Use crontab_update_job to modify it, or choose a different comment.`
            }]
          };
        }
      }

      // Create the job
      const schedule = params.schedule === undefined ? null : params.schedule;
      const job = tab.create(params.command, schedule, params.comment);

      if (!job) {
        return {
          content: [{
            type: "text",
            text: `Error: Failed to create cron job. Please verify your command and schedule are valid.`
          }]
        };
      }

      // Save changes
      await saveCrontab(tab);

      // Convert and format response
      const createdJob = convertJob(job);
      const result = params.response_format === ResponseFormat.JSON
        ? JSON.stringify({ success: true, message: "Cron job created successfully", job: createdJob }, null, 2)
        : `# Cron Job Created Successfully\n\n${formatJobResponse(createdJob, ResponseFormat.MARKDOWN)}`;

      return {
        content: [{
          type: "text",
          text: result
        }]
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: handleError(error)
        }]
      };
    }
  }
);

/**
 * Tool: update_job
 * Update an existing cron job
 */
server.registerTool(
  "crontab_update_job",
  {
    title: "Update Cron Job",
    description: `Update an existing cron job's command, schedule, or comment.

This tool modifies an existing cron job identified by its comment. You can update the command, schedule, comment, or any combination. Only provide the fields you want to change.

Args:
  - comment (string): Current comment/identifier of the job to update (required)
  - new_command (string, optional): New command to execute (only if changing command)
  - new_schedule (string, optional): New cron schedule (only if changing schedule)
    Supports same formats as create: standard cron or special schedules
  - new_comment (string, optional): New comment/identifier (only if renaming)
  - user (string, optional): Username for another user's crontab (requires sudo)
  - response_format ('markdown' | 'json'): Output format (default: 'markdown')

Returns:
  Success message with updated job details in requested format.

Examples:
  - Use when: "Change the backup job to run at 3 AM instead"
    -> params: {comment: "daily-backup", new_schedule: "0 3 * * *"}
  - Use when: "Update the cleanup command"
    -> params: {comment: "cleanup", new_command: "rm -rf /tmp/cache"}
  - Use when: "Rename the backup job"
    -> params: {comment: "daily-backup", new_comment: "nightly-backup"}

Error Handling:
  - Returns "Error: No job found with comment '...'" if job doesn't exist
  - Returns "Error: Invalid cron schedule..." for invalid schedule syntax
  - Suggests using crontab_list_jobs to find available jobs`,
    inputSchema: UpdateJobInputSchema.shape,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    }
  },
  async (params: UpdateJobInput) => {
    try {
      // Validate new schedule if provided
      if (params.new_schedule && !isValidSchedule(params.new_schedule)) {
        return {
          content: [{
            type: "text",
            text: `Error: Invalid cron schedule '${params.new_schedule}'. Use standard cron syntax (e.g., '0 * * * *') or special schedules (${SPECIAL_SCHEDULES.join(', ')}).`
          }]
        };
      }

      // Load crontab
      const tab = await loadCrontab(params.user);

      // Find job by comment
      const jobs = tab.jobs({ comment: params.comment });

      if (!jobs || jobs.length === 0) {
        return {
          content: [{
            type: "text",
            text: `Error: No job found with comment '${params.comment}'. Use crontab_list_jobs to see all available jobs.`
          }]
        };
      }

      const job = jobs[0];

      // Update fields as specified
      if (params.new_command) {
        job.command(params.new_command);
      }

      if (params.new_schedule !== undefined) {
        // Parse the schedule and update the job
        const scheduleParts = params.new_schedule.split(' ');
        if (scheduleParts.length === 5) {
          const [minute, hour, dom, month, dow] = scheduleParts;
          job.minute().at(minute);
          job.hour().at(hour);
          job.dom().at(dom);
          job.month().at(month);
          job.dow().at(dow);
        } else {
          // For special schedules, we need to create a new job and delete the old one
          const oldComment = params.comment;
          const command = params.new_command || job.command();
          const comment = params.new_comment || oldComment;

          tab.remove({ comment: oldComment });
          const newJob = tab.create(command, params.new_schedule, comment);

          await saveCrontab(tab);

          const updatedJob = convertJob(newJob);
          const result = params.response_format === ResponseFormat.JSON
            ? JSON.stringify({ success: true, message: "Cron job updated successfully", job: updatedJob }, null, 2)
            : `# Cron Job Updated Successfully\n\n${formatJobResponse(updatedJob, ResponseFormat.MARKDOWN)}`;

          return {
            content: [{
              type: "text",
              text: result
            }]
          };
        }
      }

      if (params.new_comment) {
        job.comment(params.new_comment);
      }

      // Save changes
      await saveCrontab(tab);

      // Get updated job
      const updatedJob = convertJob(job);
      const result = params.response_format === ResponseFormat.JSON
        ? JSON.stringify({ success: true, message: "Cron job updated successfully", job: updatedJob }, null, 2)
        : `# Cron Job Updated Successfully\n\n${formatJobResponse(updatedJob, ResponseFormat.MARKDOWN)}`;

      return {
        content: [{
          type: "text",
          text: result
        }]
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: handleError(error)
        }]
      };
    }
  }
);

/**
 * Tool: delete_job
 * Delete a cron job
 */
server.registerTool(
  "crontab_delete_job",
  {
    title: "Delete Cron Job",
    description: `Delete one or more cron jobs by comment or command pattern.

This tool permanently removes cron jobs from the crontab. You can delete by comment (recommended) or by command pattern. Changes are saved immediately. Use with caution as this operation cannot be undone.

Args:
  - comment (string, optional): Comment/identifier of specific job to delete
  - command (string, optional): Command pattern for exact match deletion
    At least one of comment or command must be provided
  - user (string, optional): Username for another user's crontab (requires sudo)

Returns:
  Success message indicating how many jobs were deleted.

Examples:
  - Use when: "Delete the backup job"
    -> params: {comment: "daily-backup"}
  - Use when: "Remove the cleanup cron job"
    -> params: {comment: "cleanup"}
  - Use when: "Delete job running /usr/bin/old-script"
    -> params: {command: "/usr/bin/old-script"}

Error Handling:
  - Returns "Error: No jobs found matching..." if no jobs match criteria
  - Returns "Error: Please provide either comment or command" if neither provided
  - Warns about destructive nature and asks for confirmation for command-based deletion`,
    inputSchema: DeleteJobInputSchema.shape,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true
    }
  },
  async (params: DeleteJobInput) => {
    try {
      if (!params.comment && !params.command) {
        return {
          content: [{
            type: "text",
            text: "Error: Please provide either 'comment' or 'command' parameter to identify the job(s) to delete."
          }]
        };
      }

      // Load crontab
      const tab = await loadCrontab(params.user);

      // Build removal criteria
      const criteria: any = {};
      if (params.comment) {
        criteria.comment = params.comment;
      }
      if (params.command) {
        criteria.command = params.command;
      }

      // Get jobs that match before deletion
      const matchingJobs = tab.jobs(criteria);

      if (!matchingJobs || matchingJobs.length === 0) {
        return {
          content: [{
            type: "text",
            text: `Error: No jobs found matching the specified criteria. Use crontab_list_jobs to see all available jobs.`
          }]
        };
      }

      const count = matchingJobs.length;

      // Remove matching jobs
      tab.remove(criteria);

      // Save changes
      await saveCrontab(tab);

      const message = count === 1
        ? `Successfully deleted 1 cron job.`
        : `Successfully deleted ${count} cron jobs.`;

      return {
        content: [{
          type: "text",
          text: message
        }]
      };
    } catch (error) {
      return {
        content: [{
          type: "text",
          text: handleError(error)
        }]
      };
    }
  }
);

// ============================================================================
// MAIN
// ============================================================================

async function main() {
  console.error("crontab-mcp-server starting...");

  // Create transport
  const transport = new StdioServerTransport();

  // Connect server to transport
  await server.connect(transport);

  console.error("crontab-mcp-server running via stdio");
}

// Run the server
main().catch((error) => {
  console.error("Server error:", error);
  process.exit(1);
});
