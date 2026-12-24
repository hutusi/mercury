import { expect, test } from "@playwright/test";

test("pages and API responses carry the security headers", async ({ request }) => {
  // A static page, an API error, and the bare root the proxy redirects.
  for (const path of ["/zh", "/api/v1/me", "/"]) {
    const headers = (await request.get(path, { maxRedirects: 0 })).headers();
    expect(headers["content-security-policy"], path).toContain("frame-ancestors 'none'");
    expect(headers["x-content-type-options"], path).toBe("nosniff");
    expect(headers["referrer-policy"], path).toBe("strict-origin-when-cross-origin");
    expect(headers["permissions-policy"], path).toContain("microphone=(self)");
  }
});

test("the permissions policy still lets speaking practice use the microphone", async ({ page }) => {
  await page.goto("/zh");
  const allowed = await page.evaluate(() => {
    const { featurePolicy } = document as unknown as {
      featurePolicy: { allowsFeature(name: string): boolean };
    };
    return {
      microphone: featurePolicy.allowsFeature("microphone"),
      camera: featurePolicy.allowsFeature("camera"),
    };
  });
  expect(allowed).toEqual({ microphone: true, camera: false });
});
