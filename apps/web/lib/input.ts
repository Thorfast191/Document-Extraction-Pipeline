import { z } from "zod";

/** Checks for text that several routes accept. */

export const CompanyName = z
  .string()
  .transform((name) => name.replace(/\p{C}/gu, "").trim())
  .pipe(z.string().min(1, "Enter a company name.").max(100, "Use at most 100 characters."));

export const EmailAddress = z.email("Enter a valid email address.").max(254);
