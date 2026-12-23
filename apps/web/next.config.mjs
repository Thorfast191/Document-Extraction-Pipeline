const production = process.env.NODE_ENV === "production";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  // Tells other sites nothing. "no-referrer" would also hide the origin from our own forms, and
  // the cross-site check in lib/http.ts would then refuse them.
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
  ...(production ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }] : []),
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  // The workspace packages have no build step: they point directly at .ts source.
  transpilePackages: ["@dep/db", "@dep/export", "@dep/review", "@dep/storage", "@dep/validate"],
  serverExternalPackages: ["@prisma/client", "nodemailer"],
  headers: async () => [{ source: "/:path*", headers: securityHeaders }],
  // Their imports end in ".js" but the files are ".ts", which only webpack can map (see the build script).
  webpack: (config) => {
    config.resolve.extensionAlias = { ...config.resolve.extensionAlias, ".js": [".ts", ".tsx", ".js"] };
    return config;
  },
};

export default nextConfig;
