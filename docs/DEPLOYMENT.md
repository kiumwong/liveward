# Founder deployment (Cloudflare)
Prerequisites: free Cloudflare account, Node 20+ and Git, access to this repository. No paid OpenAI API is required. Do not paste tokens in chat or commit them.
1. Clone repository, check out the approved branch, run npm install and npm test.
2. Run npx wrangler login and authorize in your browser.
3. Run npx wrangler d1 create liveward. Replace the all-zero database_id in wrangler.jsonc with the actual database UUID (not a secret).
4. Run npx wrangler d1 migrations apply liveward --remote. Review the target account before confirming.
5. Run npm run deploy. This creates a Worker with static assets and Workers AI binding. Confirm you are on the free plan; don't activate a paid plan.
6. Run npx wrangler secret put PILOT_TOKEN. Enter a strong random secret of at least 32 characters from a password manager. Keep it private.
7. Open the workers.dev URL from Wrangler. Check /api/health configured=true. In the studio enter the token, generate or import a website, preview, publish, open the returned /s/ URL in a private browser window, then test unpublish. No live URL has been verified yet.
8. Optional after verification: connect the repo in Workers Builds, choose main as production branch, use root directory / and deploy command npx wrangler deploy. Ensure the real D1 UUID is committed and the Worker name matches. Avoid automatic deployments until review is complete.
References: https://developers.cloudflare.com/workers/static-assets/ ; https://developers.cloudflare.com/d1/get-started/ ; https://developers.cloudflare.com/workers-ai/models/qwen2.5-coder-32b-instruct/ ; https://developers.cloudflare.com/workers/ci-cd/builds/
## Local development
Set up D1 UUID, run npx wrangler d1 migrations apply liveward --local, create a local .dev.vars file with PILOT_TOKEN (never commit it), then npm run dev. Workers AI may require remote binding configuration; sample/import/preview/publish can be tested without AI. Test real model integration only after configuring Cloudflare. This pilot does not run scripts in generated websites.
