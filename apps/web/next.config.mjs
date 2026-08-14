/** @type {import('next').NextConfig} */
const nextConfig = {
  // The workspace packages (@dep/*) have no build step — "types"/"default"
  // in their package.json point directly at raw .ts source, and their
  // imports use NodeNext-style ".js" specifiers that resolve to ".ts"
  // files under tsc/vitest but not under webpack by default.
  transpilePackages: ["@dep/db", "@dep/parse", "@dep/extract", "@dep/review", "@dep/schema", "@dep/validate"],
  webpack: (config) => {
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias ?? {}),
      ".js": [".ts", ".tsx", ".js"],
    };
    return config;
  },
};

export default nextConfig;
