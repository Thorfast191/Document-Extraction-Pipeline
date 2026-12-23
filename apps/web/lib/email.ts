import nodemailer from "nodemailer";
import { logError } from "./log";

export interface Email {
  to: string;
  subject: string;
  text: string;
}

export function emailIsConfigured(): boolean {
  return Boolean(process.env.SMTP_URL && process.env.EMAIL_FROM);
}

/** Sends a plain-text email. Returns false, and never throws, when it could not be sent. */
export async function sendEmail(email: Email): Promise<boolean> {
  if (!emailIsConfigured()) {
    if (process.env.NODE_ENV === "development") {
      console.log(`[email not configured] To: ${email.to}\n${email.subject}\n${email.text}`);
    }
    return false;
  }
  try {
    const transport = nodemailer.createTransport(process.env.SMTP_URL);
    await transport.sendMail({ from: process.env.EMAIL_FROM, ...email });
    return true;
  } catch (err) {
    logError("email", err);
    return false;
  }
}
