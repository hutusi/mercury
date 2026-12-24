import type { NextConfig } from "next";

/**
 * Sent with every response; HSTS comes from Vercel. The CSP is only the part
 * that needs no nonces: a script policy would, and nonces would turn the
 * static landing page dynamic.
 */
const securityHeaders = [
  // Nothing embeds Mercury, so no other site may frame it (clickjacking).
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Reset and verification links carry tokens in their URLs.
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Speaking practice needs the microphone.
  { key: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=(self)" },
];

const nextConfig: NextConfig = {
  // `next dev` appends a managed block to AGENTS.md when it detects a coding
  // agent. AGENTS.md here is hand-curated project guidance; keep it that way.
  agentRules: false,
  headers: async () => [{ source: "/:path*", headers: securityHeaders }],
};

export default nextConfig;
