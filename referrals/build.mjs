// referrals.hsfinest.com now only forwards to FirstKnock, where referral links live (My Pipeline → Referrals).
// Links customers already shared (referrals.hsfinest.com/r/?c=CODE) keep working: they land on the same page in FirstKnock.
import { mkdirSync, writeFileSync } from "node:fs";

const FK = (process.env.NEXT_PUBLIC_FIRSTKNOCK_URL ?? "https://firstknock.hsfinest.com").replace(/\/$/, "");
const pages = { "": "/referrals/", "r/": "/r/", "profile/": "/referrals/", "plan/": "/referrals/", "welcome/": "/referrals/" };

const html = (to) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Referrals · FirstKnock</title><meta name="robots" content="noindex">
<script>location.replace(${JSON.stringify(FK + to)} + location.search);</script>
<noscript><meta http-equiv="refresh" content="0; url=${FK}${to}"></noscript>
<style>body{font-family:system-ui,sans-serif;text-align:center;padding:48px 16px;color:#1b2420;background:#f5f6f4}a{color:#d4572a}</style>
</head><body><p>Referrals are part of FirstKnock now. <a href="${FK}${to}">Continue</a></p></body></html>
`;

for (const [dir, to] of Object.entries(pages)) {
  mkdirSync(`out/${dir}`, { recursive: true });
  writeFileSync(`out/${dir}index.html`, html(to));
}
writeFileSync("out/404.html", html("/referrals/"));
console.log(`referrals: ${Object.keys(pages).length} redirect pages to ${FK}`);
