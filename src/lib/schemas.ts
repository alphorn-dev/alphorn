import { z } from "zod";

// Shared limits for user-named resources (webhooks, channels), checked in the server actions.
export const resourceNameSchema = z
  .string()
  .trim()
  .min(1, "Name is required")
  .max(100, "Name must be 100 characters or fewer");

// Server action arguments are attacker-controlled regardless of their TypeScript type: an id
// that is an object or undefined becomes a Prisma filter. Parse every id argument with this.
export const idSchema = z.string().min(1).max(128);

export const descriptionSchema = z
  .string()
  .max(500, "Description must be 500 characters or fewer")
  .optional();
