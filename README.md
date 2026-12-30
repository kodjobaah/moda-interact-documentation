# Moda Interact Documentation

Dedicated repository for Moda Interact documentation source, translations, localized screenshots, and the Playwright tooling used to capture documentation images.

## Ownership

This repository owns documentation artifacts only. It does not own implementation in `moda-interact`, `moda-interact-admin`, `moda-interact-background`, or other application repositories.

## Key design rules

- `manuals/screenshot-manifest.csv` is the canonical list of screenshots required by the manuals.
- `automation/config/capture-targets.ts` describes how each screenshot ID is reached and captured.
- Screenshot filenames remain `<screenshot-id>.<locale>.png` beside the LaTeX wrappers under `manuals/`.
- Browser capture is local/on-demand. The documentation agent should normally author and validate the Playwright tooling without running all remote captures.
- Authentication state and credentials are never committed.
- Screenshot automation is read-only: navigation and visual state changes are allowed; business/data mutations are not.

## Suggested local commands after the Playwright implementation exists

```text
npm run capture:plan
npm run auth:shopify
npm run auth:admin
npm run capture:merchant -- --locale=en --id=merchant-usage-overview
npm run capture:admin -- --locale=en --id=admin-tenant-directory
npm run capture:locale -- --locale=fr
npm run capture:all-locales   # explicit expensive operation only
```

## Git initialization

```bash
git init
git lfs install
git add .
git commit -m "Initialize Moda Interact documentation repository"
```

The agent must not commit or push unless explicitly authorised for that task.

## Administrator User Guide workflow

The administrator guide now has one English capture command and one language/format build command.

```bash
# 1. Capture the current English Admin UI. The default is headed so each page is visible.
npm run guide:admin:capture

# Re-capture existing images, or repair one data-dependent image only.
npm run guide:admin:capture -- --overwrite
npm run guide:admin:capture -- --id admin-billing-overview --overwrite

# 2. Build from the same localized LaTeX source.
npm run guide:build -- --language en --format pdf
npm run guide:build -- --language en --format docx
```

Generated manuals are written under `artifacts/manuals/<locale>/`.

Queue job diagnostics are optional capture state because a queue may legitimately be empty. The capture workflow reports that condition without failing and never creates, retries or mutates a queue job just to obtain documentation.

For another language, add `manuals/content/<locale>/admin-user-guide-metadata.tex` and
`admin-user-guide-content.tex`, plus screenshots named `<screenshot-id>.<locale>.png` when the Admin
UI genuinely supports that locale. The build command accepts `--allow-missing-screenshots` when a
translator needs a draft containing the existing LaTeX screenshot placeholders.

PDF output uses XeLaTeX. DOCX output deliberately uses `make4ht` (XeLaTeX backend) followed by
Pandoc instead of direct LaTeX-to-DOCX conversion; this preserves the guide's callouts, tables and
embedded screenshots more reliably.

## Merchant YouTube demo — VIDEO-001 capture foundation

VIDEO-001 records deterministic **English, read-only** merchant demo scenes with the native-4K UI profile: a 1600×900 CSS viewport rendered at DPR 2.4, with a matching Chromium compositor scale, into a 3840×2160 video surface. This intentionally makes application text larger in-frame while preserving true 4K raster detail before YouTube transcodes it. Raw Playwright recordings are trimmed with FFmpeg using high-quality VP9 (CRF 8) to remove page-loading lead-in/lead-out without the former CRF-32 text-softening step. VIDEO-002 supplies local Kokoro narration for onboarding, and VIDEO-003 supplies narration, subtitles and final multi-scene composition for the main merchant walkthrough. VIDEO-001 uses browser-native smooth scrolling between relevant page sections so the recording shows the merchant moving through the interface instead of jumping instantly between targets.

Local prerequisites:

- a current Shopify Playwright auth state (`npm run video:merchant:auth`);
- `ffmpeg` on `PATH` for deterministic scene trimming (`brew install ffmpeg` on macOS);
- `SHOPIFY_STORE_ADMIN_URL` for the opening Shopify Admin scene;
- `SHOPIFY_MERCHANT_APP_URL` for the installed embedded app;
- `SHOPIFY_APP_NAV_LABEL` matching the app label visible in Shopify Admin;
- a synthetic merchant fixture in the **ACTIVE** experience: shop `ACTIVE`, onboarding complete, and subscription `ACTIVE` or `TRIALING`. The recorder checks the ACTIVE-only navigation before recording and fails fast if the fixture is in onboarding, post-contract, frozen, support-only, or another restricted state.

Plan the capture without opening a browser:

```bash
npm run video:merchant:plan -- --language en
```

Record all currently safe scenes:

```bash
npm run video:merchant:capture -- --language en --headed
```

Re-record one scene only:

```bash
npm run video:merchant:capture -- \
  --language en \
  --scene merchant-knowledge \
  --overwrite \
  --headed
```

Scene clips are written to `artifacts/videos/en/scenes/` with stable names such as
`01-shopify-launch.webm` and `09-merchant-knowledge.webm`. Loading footage before the first intentional
visual beat is trimmed automatically. The English editorial storyboard lives at
`videos/merchant-demo/storyboard.en.json`. The ACTIVE walkthrough also refuses fixtures that visibly
show a scheduled cancellation or pending plan change, so a public demo does not open on a misleading
billing lifecycle warning.

The capture configuration exposes only holds, scrolling and a narrowly constrained `openDisclosure`
operation for native `<details>` elements after route navigation; it has no generic click, form-submit or
mutation action. Conversation Features, Store Profile and Merchant Knowledge are captured from the
current consolidated Recovery Settings surface, and the Promotions scene expands the read-only history
disclosure. Merchant Knowledge source names and source locations are blurred in the recording.

The support scene is intentionally **deferred** in VIDEO-001 because
the current merchant-support route can mark unread administrative messages as read during page load.
That implicit POST would violate the read-only recording contract.

### Fresh-store onboarding video

Onboarding is intentionally a **separate one-shot capture flow** because it changes durable state. A fresh
store starts in the `ONBOARDING` merchant experience, while the main walkthrough requires `ACTIVE`. The
onboarding recording therefore becomes the natural setup step for a new demo store: it records the welcome
surface, confirms the Store Category and item types, opens Shopify-hosted App Pricing, selects the configured Free plan, pauses on Shopify's approval screen, waits for Moda billing reconciliation/onboarding completion, and finishes only on a healthy Free-plan Recovery overview. Before leaving onboarding, the capture performs a paced top-to-bottom scroll through the product introduction, benefits, how-it-works flow and pricing catalogue, then smoothly returns to the plan action.

On Shopify **development stores**, the hosted pricing page commonly labels plan actions `Test with this plan` and may display test prices such as `$0`. The public narration explicitly identifies this as development-store billing; live stores see Shopify's real pricing for paid plans. After approval, the recorder does **not** accept the first visible Overview as success: it requires the Free plan to expose its lifetime recovery allowance and rejects `Your subscription could not be safely mapped` as an incomplete/unsafe billing state.

Plan the flow first:

```bash
npm run video:merchant:onboarding:plan -- --language en
```

Then, **only on a fresh disposable development store**, run:

```bash
npm run video:merchant:onboarding:capture -- \
  --language en \
  --confirm-mutation \
  --headed
```

The explicit `--confirm-mutation` flag is required because this flow persists the Store Category, its selected
item types, and the Shopify plan. Do not rerun it against the same store after the Free plan has been selected. The
result is written to `artifacts/videos/en/onboarding/01-onboarding-free-plan.webm`.

By default the Shopify plan display name is `Free`. Override `SHOPIFY_ONBOARDING_FREE_PLAN_NAME` if your
Partner Dashboard uses another display name. `SHOPIFY_ONBOARDING_STORE_CATEGORY` can optionally pin the
visible Store Category used by the demo. The onboarding screen can also refine that broad category using the
item-type checkboxes shown underneath it. Set `SHOPIFY_ONBOARDING_STORE_ITEM_TYPES` to the exact visible labels
you want selected, separated by `|`, for example `Clothing Accessories|Handbag & Wallet Accessories`. When
this value is omitted, the recorder pauses on the checkboxes but preserves the application's suggested/default
selection. If Shopify changes the text on the hosted pricing action or a confirmation control, set the exact
visible label with `SHOPIFY_ONBOARDING_PLAN_ACTION_LABEL` or
`SHOPIFY_ONBOARDING_CONFIRM_LABEL` rather than broadening the automation to an unsafe generic click.

## Merchant YouTube demo — VIDEO-002 local AI narration and subtitles

VIDEO-002 adds **local Kokoro narration** to the validated onboarding clip. No cloud account or API key is required. The default voice is the British English Kokoro voice `bf_emma`; narration and subtitles are generated from the same checked-in cue timeline so they cannot silently drift apart.

Set up Kokoro once:

```bash
npm run video:voiceover:setup
```

The setup creates an isolated Python environment under `artifacts/video-tools/kokoro/`, installs `kokoro-onnx`, and downloads the Kokoro v1.0 model/voice pack. The model files are roughly 355 MB in total and remain gitignored under `artifacts/`.

Generate the onboarding narration and `.srt` captions:

```bash
npm run video:merchant:onboarding:narrate -- --language en
```

VIDEO-002 chooses the source clip in this order: `01-onboarding-free-plan.final.webm`, then `01-onboarding-free-plan.edited.webm`, then the normal capture. Override that with `VIDEO_ONBOARDING_SOURCE` when required. The English narration timeline is `videos/merchant-onboarding/voiceover.en.json`.

Render the YouTube-ready MP4 with the narration and an embedded English subtitle track:

```bash
npm run video:merchant:onboarding:render -- --language en
```

Outputs live beside the onboarding capture:

```text
artifacts/videos/en/onboarding/
├── 01-onboarding-free-plan.en.narration.wav
├── 01-onboarding-free-plan.en.srt
└── 01-onboarding-free-plan.en.mp4
```

Upload the `.srt` separately to YouTube even though the MP4 also contains a subtitle track; YouTube caption management is clearer when the sidecar caption file remains explicit. Override the local voice with `VOICEOVER_VOICE`, `VOICEOVER_LANGUAGE`, or `VOICEOVER_SPEED`. If a generated cue would overlap the next cue or run beyond the source video, generation stops and asks for a timeline/speed correction rather than silently compressing or truncating speech.

## Merchant YouTube demo — VIDEO-003 main walkthrough narration and final render

VIDEO-003 turns the validated ACTIVE-store scene captures into the final merchant walkthrough. It reuses the local Kokoro setup from VIDEO-002, generates scene-specific narration and YouTube captions, removes the reviewed internal Shopify loading gaps from the launch and hosted-plan scenes, extends a scene with a still-frame hold when narration needs more time, and assembles the enabled scenes directly into a native **3840×2160** H.264/AAC YouTube master. Scene rendering uses Lanczos scaling only as a guard, x264 `slow`/CRF 12 with the animation tune, and BT.709 metadata; it does not create a lossy 1080p master and then upscale it.

The checked-in English narration timeline is:

```text
videos/merchant-demo/voiceover.en.json
```

The narration is production-facing. In particular, the Recovery Settings narration describes **Let Moda AI choose the best applicable discount** as an available mode and does not call it a future capability.

Generate narration for the complete walkthrough after all enabled scene clips have been captured:

```bash
npm run video:merchant:narrate -- --language en
```

Regenerate after text, voice, or source-video changes with:

```bash
npm run video:merchant:narrate -- --language en --overwrite
```

Then build the final YouTube-ready video:

```bash
npm run video:merchant:render -- --language en
```

Use `--overwrite` when intentionally replacing an existing final render.

The main outputs are:

```text
artifacts/videos/en/
├── moda-interact-shopify-demo.en.mp4
├── moda-interact-shopify-demo.en.srt
├── main-render-report.json
├── narration/
│   └── <scene>.wav
├── narrated-scenes/
│   └── <scene>.mp4
└── main-voiceover/
    └── voiceover-report.json
```

The final MP4 contains H.264 video, AAC narration and an embedded English subtitle track. Keep the sidecar `.srt` for explicit YouTube caption upload. The renderer consumes scene files by the canonical VIDEO-001 scene registry rather than globbing the directory, so stale clips such as an older pre-reorder `04-billing.webm` cannot enter the final video accidentally.

If a captured source scene changes after narration is generated, the renderer stops and requires narration regeneration. This prevents subtitle/audio timing from silently drifting after a recapture.

## Localized targeted-outreach demos

Run from this repository on the Mac used for the other merchant demos. The
recorder uses Chrome, FFmpeg, and the macOS voices configured for the localized
WooCommerce demos.

```bash
npm run demo:targeted-outreach -- --auth
npm run demo:targeted-outreach -- --locale de
npm run demo:targeted-outreach -- --all --headless
```

Shopify checks the recorder session saved by `npm run auth:shopify` in
`playwright/.auth/shopify.json` (or `SHOPIFY_STORAGE_STATE_PATH`), then checks
the dedicated Shopify Chrome profile.
Commerce Studio Test and WooCommerce use the targeted-outreach Chrome profile.
Add `--headless` to a recording command to use the saved sessions without
opening Chrome windows. To reuse one visible Shopify window for the remaining
locales and keep Studio and video rendering headless, run:

```bash
npm run demo:targeted-outreach -- --platform shopify --all --headless --reuse-shopify-window
```

Keep that window open while the recorder works. If its saved login needs
refreshing, complete the initial sign-in prompt. The recorder switches locales
in that window, skips completed exports, and restores the original Shopify
language and regional format when the batch ends. While Shopify Admin still
shows the previous language, the recorder retries about every five seconds
for up to three minutes per page. If the requested language still hasn't
loaded, the recorder reports that locale as incomplete and continues.

For a Shopify batch that needs fresh profiles per locale, add
`--refresh-shopify-profiles` in an interactive terminal. The recorder opens
visible Chrome for the affected Shopify captures and keeps Studio and video
rendering headless when `--headless` is set. If the shared recorder login
cannot open Shopify Accounts, it checks the dedicated profile in visible
Chrome and can refresh that sign-in once for the batch.
`--auth` checks Shopify, Commerce Studio Test, and WooCommerce, and prompts only
for sessions that need sign-in.
Use `--auth --platform shopify` to check the Shopify recording session on its own.
If Shopify saves the preferred language but Admin still opens in another
language, run `--auth --platform shopify --locale de` with the affected locale.
The recorder checks the Discounts page and the embedded Recovery Settings.
If the app cannot be verified in an existing locale profile, the recorder opens
Recovery Settings in that profile. If a new locale profile is needed, use the
same Shopify account in its Chrome window. Wait for the Recovery offer section
in the requested language, then quit that Chrome instance with Command-Q and
follow the terminal prompt. The recorder verifies both pages before saving a
new profile.
If a saved locale profile is busy, the recorder checks the current Shopify
session before opening a fresh locale profile.
If prompted to refresh Shopify Accounts, open your profile from the demo
store’s account menu and wait for **Account and security** before quitting
that Chrome window.
Use `--auth --platform woocommerce` to sign in to WordPress on its own. After
sign-in, the recorder verifies Users → Profile and saves the session for the
configured demo hostname so it is available for headless runs. Repeat this
sign-in if the WordPress session expires or the tunnel hostname changes.
Use `--auth --studio` to refresh Commerce Studio Test on its own. If Studio's
session has expired, the recorder opens a regular Chrome window for the
manual Google sign-in. When Studio opens, quit that Chrome instance with
Command-Q and press Return in Terminal to verify the saved session. If the
shared Chrome profile asks you to sign in to WordPress again, run the
WooCommerce sign-in command after completing Studio sign-in.
If both Shopify sessions need refreshing, the recorder opens a regular Chrome
window using the dedicated profile. Use your Shopify email and password or an
existing Shopify passkey. When the demo store admin opens, quit that Chrome
instance with Command-Q and press Return in Terminal so the recorder can verify
the login. Quit any other recording window using the Shopify profile before
starting this recorder.
`--all --plan` lists the 40 platform and locale combinations without
opening Chrome. Use `--platform shopify` or `--platform woocommerce` to
record one platform. Videos and captions are written under
`artifacts/videos/targeted-outreach/<platform>/<locale>/studio-walkthrough/`.
Rerunning skips completed walkthroughs with current narration. If a shopper
market changes, the recorder rebuilds that locale’s video with the new market.
Add `--force` to a recording command to rebuild an existing walkthrough.
Earlier video exports are kept in the parent folder.
The recorder checks saved locale profiles from both Shopify recording workflows
and can use the current Shopify session when both the Discounts and Recovery
Settings pages render in the requested language. The Recovery Settings check uses
the visible offer heading and fixed-discount label. If a saved profile still
shows the old language, the recorder sets the account language and retries the
profile verified for this walkthrough. A single-locale recording in visible
Chrome, or a batch using `--refresh-shopify-profiles`, can open a fresh sign-in
window when the retry stalls or still shows the old language. The recorder
rechecks the signed-in session if a copied session shows the old language.
Sign in if Chrome prompts you. Wait for the
localized sidebar and Recovery Settings, then quit the
new Chrome instance with Command-Q. The same command captures the merchant
pages before restoring the original account language. If Shopify cannot
restore the original account language during a batch,
verified locale profiles can still record. Sessions that would change account
preferences again are deferred.

Each video uses one initial reminder preview. Studio limits these starts per
admin and shop over a rolling hour and also limits concurrent previews. On a
quota rejection, the batch defers the remaining videos for that demo shop.
It keeps completed files and can continue on the other platform. If the batch
needs more starts in one hour, the selected demo shop’s override is under
**Agent Configuration → Test-only Preview Execution Policy → Hourly preview quota**.
The default allowance is 10 starts per rolling hour. Each demo shop needs 20
successful starts for a complete set, plus any previews already used in that hour.

The staged WooCommerce recording uses the hosted demo store at
`https://woo-test.modainteract.com`. Capture the coupon screens first. The
recorder tries the saved login for that hostname before prompting for sign-in.

```bash
npm run demo:targeted-outreach -- --platform woocommerce --all --coupon-scenes --headless
```

Run `npm run demo:targeted-outreach -- --auth --platform woocommerce` if the
saved WordPress session has expired. This stage selects a published, purchasable
item from the hosted catalogue and saves that product for subsequent runs. It
captures the coupon form and product restriction for each locale and publishes
a 10% coupon limited to that basket item. Each locale has its own
code, such as `BONJOUR10-DE`. The command prints the codes and WooCommerce IDs and
saves the captures under `artifacts/videos/targeted-outreach/woocommerce/coupon-scenes/`.
It resumes from the saved captures, completes a matching coupon draft, or
reuses the published coupon if a prior run was interrupted. Verify the coupon
list in Moda Interact before recording the remaining scenes.

```bash
npm run demo:targeted-outreach -- --platform woocommerce --all --verify-coupons --headless
npm run demo:targeted-outreach -- --platform woocommerce --locale de --headless
npm run demo:targeted-outreach -- --platform woocommerce --all --headless
```

The verification command searches Moda Interact’s coupon catalogue without saving
settings. The recorder reuses the saved coupon screens and basket product and
selects the matching coupon for each locale. It restores the demo store’s original
offer settings after the simulated reminder. The hosted WooCommerce demo uses
`https://commerce.modainteract.com`. Use `--auth --studio --platform woocommerce`
to refresh that Studio session independently of the Shopify test session.

The demo shows a high-value basket being built in Commerce Studio, one product
at a time, followed by the completed basket and its value. A separate scene shows
the shopper’s country being selected and the test number Studio generates. The
demo then shows the basket-specific coupon in the store and in Moda Interact’s
Recovery Settings, followed by the simulated first WhatsApp reminder. For the
German recording, the store admin and narration are German. Studio generates a
Finnish test number, and the WhatsApp preview is in Finnish.

The Shopify demo uses the existing product-specific `BONJOUR10` fixture. The
recorder captures the coupon form, verifies the selected offer in Recovery
Settings, and checks the coupon and shopper language in the finished Studio
Test preview. It captures the setup and result separately to keep the waiting
time out of the video.
The merchant admin and narration use the requested locale. The simulated
shopper market comes from the locale plan and uses a different language from
the merchant. The recorder checks that Studio selected the shopper’s language
from the test phone number before exporting. It verifies the rendered
Shopify Admin language and restores the Shopify and WordPress recording
accounts’ previous language preferences after capture. On WooCommerce, the
recorder sets the language in Users → Profile for the recording account.
If an earlier run left the Shopify account in a different language, use
`npm run demo:targeted-outreach -- --restore-shopify-locale en` to restore
English with UK formatting.
