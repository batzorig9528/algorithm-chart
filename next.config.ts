import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Dev setup of the project owner (also used by the agent dashboard preview): keep.
  // Lets the dev server be opened as http://127.0.0.1:<port> (default is localhost only).
  allowedDevOrigins: ["127.0.0.1"],
  // The Python judge loads these by path at runtime (lib/judge-python.ts) in a
  // child process, so the file tracer cannot see them.
  outputFileTracingIncludes: {
    "/api/problems/\\[id\\]/submit": [
      "./lib/judge-python-sandbox.cjs",
      "./public/pygame/light/vendor/skulpt.min.js",
      "./public/pygame/light/vendor/skulpt-stdlib.js",
    ],
  },
};

export default nextConfig;
