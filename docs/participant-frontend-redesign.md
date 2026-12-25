# ABC participant frontend redesign

## Current source inspection

- This branch is based on `build/queue-quote-treasury-foundation` and currently contains the backend foundation only.
- There is no frontend framework, application entry point, stylesheet, frontend build script, or sign-in page on this branch.
- The existing participant-only HTML preview is on `demo/read-only-dashboard` at `demo/index.html`. It is static illustrative content and must not be presented as live.
- The backend exposes authenticated `GET /api/participant/status` only. It returns the signed-in participant's queue status, position, wait estimates, an optional active quote's estimated return in USDG atomic units, and an opportunity-available boolean.
- The API does not provide signup, sign-in, queue-enrollment, quote-acceptance, wallet-linking, or transaction execution endpoints.
- USDG decimals are not yet verified/configured; the frontend must not convert atomic amounts into a human-readable USDG value until that is established.

## Design direction

Build a polished, mobile-first ABC participant experience with a restrained dark financial-product aesthetic, clear typography, generous spacing, strong information hierarchy, subtle motion, and responsive charts/route illustrations only where they explain the participant journey. ABC is the primary brand.

Use genuine, approved PonsFamily and Robinhood Chain brand assets where appropriate. Do not redraw or alter official marks, imply endorsement, or fabricate logos. The Robinhood Chain identity is contextual network information, not a co-brand claim. Do not create a video or heavy animation that harms mobile performance.

## Participant-visible information

Show only:
1. The participant's own queue status and position.
2. Estimated waiting period / remaining time, with clear estimate language.
3. Estimated profit in USDG and percentage only after the amount's decimals and display conversion are verified.
4. Whether a profitable opportunity is currently available.
5. A confirmed offer's amount, expected return, and expiry only when supplied by a valid backend offer.

Never show treasury reserves, creator-fee receipts, internal profitability formulas, wallet caps, provider internals, endpoints, database structure, security controls, or other participants' information.

## Required states

- Signed out: sign-in experience; do not imply authentication is wired until Supabase Auth is actually integrated and configured.
- Authenticated but profile not provisioned: neutral account setup/support state; do not expose internal provisioning details.
- Not queued: explain that the participant has not joined a queue; do not add a queue action until a backend endpoint exists.
- Queued / waiting / analysis: display only authenticated participant-scoped API data, with estimates labelled as estimates.
- Quoted: show an offer only when the backend marks it available; show expiry and require a fresh server-side validation before any future acceptance action.
- Unavailable / loading / API error: clear, non-alarming states with retry; never substitute demo figures for live data.

## Integration and safety boundaries

- The browser must never submit trader IDs, wallet IDs, treasury values, quote economics, market evidence, or profitability inputs.
- Participant identity must come from a verified Supabase Auth session and be mapped server-side.
- Do not invent market prices, liquidity, trading volume, or live charts. Any illustrative graphic must be explicitly labelled illustrative.
- Do not add signing, broadcasting, transfers, payouts, buybacks, or live trading.
- No production database/config changes, merge to `main`, or deployment as part of this frontend preparation.

## Implementation sequence

1. Establish the frontend framework and static application shell on this branch, without changing backend behavior.
2. Build responsive participant dashboard states using the existing participant API contract, keeping unavailable fields visibly unavailable.
3. Add Supabase sign-in only after selecting and configuring the supported client integration; do not invent signup or participant provisioning behavior.
4. Add component/accessibility and responsive checks, then run the repository's existing checks and frontend build.
5. Review the branch diff and CI separately. The current backend CI run was previously observed failing at the PostgreSQL schema/concurrency step; frontend work must not be represented as fixing that failure.
