/** Server settings, read when first used so that `next build` needs no secrets. */

export function appUrl(): URL {
  const value = process.env.APP_URL ?? (process.env.NODE_ENV === "production" ? undefined : "http://localhost:3000");
  if (!value || !URL.canParse(value)) throw new Error("APP_URL is not set to a valid URL.");
  const url = new URL(value);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !local) throw new Error("APP_URL must start with https://.");
  return url;
}

export function authSecret(): string {
  const value = process.env.AUTH_SECRET;
  if (!value || value.length < 32) throw new Error("AUTH_SECRET is not set, or is shorter than 32 characters.");
  return value;
}
