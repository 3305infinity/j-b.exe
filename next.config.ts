import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  // Disabled deliberately. Cache Components requires every dynamic read to
  // sit behind Suspense, which forces the opportunity detail route to stream a
  // 200 shell before notFound() can run — turning every expired listing into a
  // soft 404. For a job board, where listings disappear constantly, correct
  // 404s matter more than partial prerendering.
  // cacheComponents: true,
  // Requires cacheComponents, which is disabled above.
  // partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
