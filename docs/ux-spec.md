# Waggle — Tenant-Agnostic UX & Design Specification

**Status:** Canonical UX/UI contract (implementation-ready; **zero application code**).
**Supersedes:** Visual/copy defects in [mock_links.png](file:///home/ubuntu/calhacks-planning/mock_links.png) and [mock_stalled_apps.png](file:///home/ubuntu/calhacks-planning/mock_stalled_apps.png), and any open-ended visual theme exploration in earlier S4 notes.
**Inputs reconciled:** [product_updates.md](file:///home/ubuntu/calhacks-planning/product_updates.md), [antigravity_product_review.md](file:///home/ubuntu/calhacks-planning/antigravity_product_review.md), [antigravity_generalizability_audit.md](file:///home/ubuntu/calhacks-planning/antigravity_generalizability_audit.md).
**Golden rule:** Core routes, entity names, enums, columns, and UI copy are **tenant-agnostic**. Cal Hacks and Hive strings exist **only** in tenant preset configuration (Appendix A), never as hardcoded defaults.

---

## 1. Core Design Principles & Anti-Slop Rules

1. **Locked visual grammar:** Dark-mode-first neutral charcoal minimalism (Linear/Vercel operational aesthetic). Zero drop shadows, zero area gradients, zero rounded card containers wrapping tables, zero glassmorphism, zero decorative motion.
2. **S4 deliverable = two layout/density refinements only** within this exact token system (no competing themes, no light-mode theme required for MVP except QR quiet-zone islands):
   - **`Comfortable` (default):** Standard operational spacing (see §3).
   - **`Compact`:** Tighter row/control heights for high-density audit sessions (power-user toggle in `Settings → Display` and table toolbar).
3. **No pill farms:** Statuses, honesty markers, and exceptions render as **plain muted semantic text** optionally preceded by a single **6×6 px solid dot** (`border-radius: 50%`) — never filled background badges or bordered pills.
4. **Anti-Meta-Ads table discipline:** One compact single-row control bar per view; **6–8 fixed high-signal columns max**; deep breakdowns live exclusively inside the flat right-hand inspector drawer.
5. **Honesty over polish:** Missing cost renders `—` (`Uncosted`), never `$0.00`. Missing denominator renders `—`, never `0%`. Every rate displays its underlying count or maturity window in column header, sub-label, or inspector.
6. **Build S4 against messy golden fixtures**, not happy-path mocks: include `M0`/click-only, uncosted, preset-only, mixed-origin, stale, small-sample (`<10`), immature (`<D+7`), revoked, offline-origin, and non-Hive tenant fixtures.

---

## 2. Visual Tokens (WCAG 2.2 AA Verified)

> **Mockup reconciliation:** PNG captures (`mock_links.png`, `mock_stalled_apps.png`) sample slightly lifted/cool grays (`~#101113` canvas, `#111113` rail, `#18191b` active row) due to image rendering. The hex tokens below lock the authoritative `product_updates.md` neutral palette with mathematically verified WCAG 2.2 contrast ratios.

### 2.1 Surfaces & Borders

| Token | Value | Use | Contrast Note |
|---|---|---|---|
| `--bg-canvas` | `#0e0e0e` | Main viewport, table body, chart plot area | Primary ground |
| `--bg-surface` | `#141414` | Left rail, top bar, inspector drawer, inputs, popovers | Subtle tier step (`1.05:1` decorative) |
| `--bg-hover` | `#1c1c1c` | Row hover, selected row, active nav item, hover menu item | Active state background |
| `--bg-subtle` | `#171717` | Sticky table header, reconciliation strip, summary footer | Separates chrome without cards |
| `--bg-cta-primary` | `#e8e8e8` | Primary solid monochrome button fill (`+ New Link`, `Send Reminder`) | Paired w/ `#0e0e0e` text (**15.76:1**) |
| `--bg-cta-primary-hover` | `#ffffff` | Primary button hover | Paired w/ `#0e0e0e` text (**19.30:1**) |
| `--bg-danger-subtle` | `#241414` | Inline destructive / audit warning banner tint | Paired w/ `#eb7c7c` or `#f0f0f0` |
| `--bg-alert-steep` | `#2a1e13` | Funnel steepest-drop stage highlight tint | Paired w/ `#e8aa63` (**8.01:1**), `#f0f0f0` (**14.25:1**) |
| `--bg-qr-island` | `#ffffff` | **Mandatory** QR container + quiet zone (immune to dark mode) | Paired w/ `#000000` modules (**21:1**) |
| `--border-hairline` | `rgba(255,255,255,0.08)` | Decorative layout dividers, table row rules, drawer edge | Exempt (SC 1.4.11 decorative) |
| `--border-hairline-strong` | `rgba(255,255,255,0.14)` | Popover/modal outer edge, chart axis baseline | Subtle structural emphasis |
| `--border-grid` | `rgba(255,255,255,0.06)` | Chart horizontal hairline gridlines | Plot background only |
| `--border-control` | `#6e6e6e` | Interactive input, select, checkbox, outlined button borders | SC 1.4.11 **3.79 / 3.61 / 3.34:1** across all 3 bgs |
| `--border-alert-steep` | `#8c5f2f` | Funnel steepest-drop node 1px border | SC 1.4.11 **3.49 / 3.33 / 3.08:1** across all 3 bgs |
| `--border-focus` | `#8ab4f8` | Keyboard `:focus-visible` ring (`2px solid`, `2px` offset) | **9.16 / 8.74 / 8.09:1** across all 3 bgs |

*Note on mockup buttons:* `mock_links.png` and `mock_stalled_apps.png` render `+ New Link` and `Send Reminder` as low-contrast dark fills (`~#2e2e30`). Production uses crisp monochrome primary (`--bg-cta-primary` `#e8e8e8` + `#0e0e0e` ink) for the single primary action per view, secondary outlined (`transparent` + `1px solid --border-control` + `#f0f0f0` ink), and ghost (`transparent` + `#a8a8a8` ink, hover `--bg-hover` + `#f0f0f0`).

### 2.2 Text & Semantic Indicator Tokens

All readable text tokens pass WCAG 2.2 AA (`≥4.5:1`) on `#0e0e0e`, `#141414`, and `#1c1c1c`.

| Token | Hex | Contrast (`#0e` / `#14` / `#1c`) | Use |
|---|---|---|---|
| `--text-primary` | `#f0f0f0` | `16.94 / 16.17 / 14.95` | Headings, active nav, row primary names, KPI totals |
| `--text-secondary` | `#a8a8a8` | `8.12 / 7.75 / 7.17` | Inactive nav/tabs, column headers, helper descriptions |
| `--text-mono` | `#949494` | `6.36 / 6.07 / 5.62` | Slugs, short URLs, timestamps, request IDs |
| `--text-muted` | `#8a8a8a` | `5.59 / 5.34 / 4.94` | Sub-labels, footnotes, pagination, `—` placeholder labels |
| `--text-disabled` | `#6b6b6b` | `3.62 / 3.46 / 3.20` | **Disabled/inactive controls ONLY** (never readable metadata) |
| `--semantic-measured` | `#6ec89b` | `9.56 / 9.12 / 8.44` | `Measured` / `Live` / connected healthy dot + text |
| `--semantic-estimated` | `#7ab3e8` | `8.68 / 8.28 / 7.66` | `Estimated` / preset-backed / `Origin-signed` dot + text |
| `--semantic-stale` | `#e5ad5b` | `9.62 / 9.18 / 8.49` | `Stale` / `Immature` / `Cooldown` / `Bare ref` warning |
| `--semantic-steep` | `#e8aa63` | `9.52 / 9.09 / 8.41` | Funnel steepest-drop label (`8.01:1` on `--bg-alert-steep`) |
| `--semantic-sample` | `#9e9ea6` | `7.26 / 6.93 / 6.41` | `Small sample (<10)` / `Unavailable` / residual muted dot |
| `--semantic-model` | `#b59be8` | `8.11 / 7.74 / 7.16` | `Model-sensitive` (First vs. Last Touch swing) |
| `--semantic-danger` | `#eb7c7c` | `7.08 / 6.76 / 6.25` | `Error` / `Retired` / `Conflict` / `Revoked` / destructive action |

### 2.3 Typography

- **Sans stack (`--font-sans`):** `Inter`, `-apple-system`, `BlinkMacSystemFont`, `"Segoe UI"`, `sans-serif`.
- **Mono stack (`--font-mono`):** `"JetBrains Mono"`, `"IBM Plex Mono"`, `ui-monospace`, `SFMono-Regular`, `Menlo`, `monospace`.
- **Numeric discipline:** Apply `font-variant-numeric: tabular-nums lining-nums` on **all** counts, percentages, rates, currency, durations, progress ratios (`2/4`), and chart axes; right-align numeric table columns and headers.
- **Scale:**

| Role | Size / Line-Height | Weight | Tracking | Font / Style |
|---|---|---|---|---|
| Page title (`H1`) | `20px / 28px` | `600` | `-0.02em` | Sans, `--text-primary` |
| Inspector title / Hero KPI | `20px / 24px` (KPI `22px / 26px`) | `600` | `-0.02em` | Sans, `tabular-nums` |
| Section heading (`H2` / Inspector section) | `11px / 16px` | `500` | `+0.06em` | Sans, uppercase, `--text-secondary` |
| Table column header | `11px / 16px` | `500` | `+0.05em` | Sans, uppercase, `--text-secondary` |
| Body / row primary | `13px / 18px` (`Compact`: `12px / 16px`) | `500` | `0` | Sans, `--text-primary` |
| Table numeric cell | `13px / 18px` (`Compact`: `12px / 16px`) | `400` (`500` totals) | `0` | Sans, `tabular-nums`, right-aligned |
| Mono slug / URL / timestamp | `12px / 16px` | `400` | `0` | Mono, `--text-mono` |
| Honesty marker / helper / footnote | `11.5px / 16px` | `400` | `+0.01em` | Sans, semantic or `--text-muted` |
| Top bar / nav item | `13px / 18px` | `500` | `0` | Sans |

### 2.4 Spacing, Radii, Elevation, Motion

- **Spacing base:** `4px` grid (`4, 8, 12, 16, 20, 24, 32, 40, 48px`).
- **Radii:**
  - App shell, tables, inspector drawer, reconciliation strip, dividers: **`0px`**.
  - Buttons, inputs, selects, tooltips, popovers, modal dialogs: **`4px`** (`2px` on checkboxes and QR island outer frame).
  - Status dots: **`50%`** (`6px × 6px`).
  - Progress block segments: **`1px`**.
- **Elevation:** **`box-shadow: none` everywhere.** Separation uses hairline borders and surface steps only. Modal backdrop: `rgba(0,0,0,0.65)` (no blur).
- **Motion:** Functional only — drawer slide `120ms cubic-bezier(0.2,0,0,1)`, hover bg `80ms linear`, opacity fades `100ms`. Zero chart draw-in animations, zero pulsing dots, zero skeleton wave shimmer (use static `--bg-hover` blocks). Under `prefers-reduced-motion: reduce`, set all durations to `0ms`.

### 2.5 Chart Grammar & Series Palette

Flat, full-width, embedded directly on `--bg-canvas` (zero card frame):
- Gridlines: horizontal only, `1px solid rgba(255,255,255,0.06)`. X-axis baseline: `1px solid rgba(255,255,255,0.14)`.
- Lines: crisp `1.5px–2px` solid stroke (`stroke-linecap: butt`); **zero area gradient fills**; dashed `4 3` strictly for `Target/Pace`, `Estimated`, or `Incomplete cohort (<D+7)`.
- Hover crosshair: `1px solid rgba(255,255,255,0.22)` vertical rule + flat `--bg-surface` tooltip (`1px solid --border-hairline-strong`, `tabular-nums`, explicit units + `measurement_basis`).
- Series palette (all ≥5.5:1 on `#0e0e0e`, distinguishable via stroke dash/marker shape as well as color):
  1. Primary / First Touch: `#e8e8e8` (solid)
  2. Secondary / Last Touch: `#7ab3e8` (solid)
  3. Reference / Target / Prior Cycle: `#8a8a8a` (dashed `4 3`)
  4. Positive / Conversions: `#6ec89b` (solid)
  5. Alert / Threshold / Drop: `#e5ad5b` (dashed `2 2`)
  6. Tertiary / Referral / Compare: `#b59be8` (solid)

---

## 3. Layout Measurements & Shell Geometry

Reference normalization from `1344×756` mockups scaled to a canonical `1440×900` desktop canvas (`Comfortable` / `Compact`):

| Region | Measurement (`Comfortable`) | `Compact` | Notes |
|---|---|---|---|
| **Left Rail width** | `208px` (collapsed icon rail: `52px`) | `192px` | Fixed; `1px solid --border-hairline` right border; `--bg-surface` |
| **Brand/Workspace header** | `52px` tall | `44px` | Tenant logo mark (`20×20px`), app title (`Waggle`), active org name subtitle (`11px`, `--text-muted`) |
| **Nav item height** | `34px` (`px: 12px`, icon `16px`, gap `10px`) | `30px` | Active item: `--bg-hover` fill + `#f0f0f0` text + `2px` left bar (`#e8e8e8`) |
| **Top Bar height** | `48px` | `44px` | Sticky top; `--bg-surface` (`#141414`); `1px` bottom hairline; spans right of rail |
| **Program tab underline** | `2px solid #f0f0f0`, flush to bottom hairline | Same | Tabs align horizontally left; `gap: 20px`; `overflow-x: auto` fade when >5 programs |
| **Top Bar right status** | `12px` mono/tabular-nums, `--text-muted` | Same | Single headline count + freshness sync date (e.g., `14,270 edge clicks · Synced 2m ago`); never mixes unattributed counts into click totals |
| **Main Header block** | `pt: 20px, pb: 12px, px: 24px` | `pt: 14px, pb: 10px, px: 16px` | `H1` + 1-line subtitle (`scope · bucket count · horizon`) |
| **Single-row Control Bar** | `44px` tall (`px: 24px`, `gap: 8px`) | `38px` (`px: 16px`) | Left: underline group sub-tabs. Right: selector chips/dropdowns + search (`240px`) + primary CTA (`height: 30px`) |
| **Table Column Header** | `32px` tall, sticky | `28px` | `--bg-subtle`, `1px` top & bottom hairline, `px: 12px` per cell |
| **Table Data Row** | `42px` tall (`sub-link child: 34px`) | `34px` (`child: 28px`) | `1px` bottom hairline; zero zebra striping; hover/selected = `--bg-hover` |
| **Table Total / Residual Row** | `42px` tall | `34px` | Residual row separated by `1px` hairline-strong; Total row sticky optional, `font-weight: 500`, `--bg-subtle` |
| **Funnel Strip (`/incomplete`)** | `76px` tall (`my: 12px`) | `64px` | Flat inline horizontal stages separated by arrow transition edge cells; zero shadows |
| **Reconciliation Strip** | `32px` tall | `28px` | Single-line `tabular-nums` equation directly beneath funnel strip (`--bg-subtle`) |
| **Pagination Footer** | `44px` tall | `38px` | Sticky bottom of table pane; `1px` top hairline; left = range + explicit selection count; right = prev/pages/next |
| **Inspector Drawer width** | `360px` docked (`≥1440px`), `380px` overlay (`<1360px`) | `340px` | Full viewport height below Top Bar; `1px` left hairline; `--bg-surface`; internal padding `20px`; vertical scroll independent of table |
| **Modal Dialog** | `width: 480px` (`560px` for export/reminder confirmation), `max-h: 85vh` | Same | Centered, `0px` shadow, `1px solid --border-hairline-strong`, `--bg-surface` |

**Z-index stack:** `0` canvas/tables · `10` sticky headers/footer · `20` top bar & left rail · `30` overlay inspector drawer · `40` dropdowns/tooltips/popovers · `50` confirmation modals & focus-trapped dialogs · `60` live toast banner (bottom-right, max 1 visible, non-blocking).

**Scroll containment:** `html/body` overflow hidden on desktop (`≥1024px`). Table pane scrolls vertically inside `main`; inspector drawer scrolls independently; Top Bar and Left Rail stay pinned. Focus/scroll position in table persists on inspector open/close.

---

## 4. Navigation & Information Architecture

### 4.1 Five-Item Shell (Tenant-Agnostic)

Exact primary sidebar order (no Chat, no Inbox, no extraneous ops tabs):

| # | Route | Default Core Label | Preset Label (Cal Hacks) | Rail Slot | Visibility / Gating |
|---|---|---|---|---|---|
| 1 | `/programs/:programId/links` | **Links** | `Links` | Primary top | Always visible (landing default screen) |
| 2 | `/programs/:programId/incomplete` | **Incomplete** | `Stalled Apps` | Primary top | **Capability-gated** (see §9.1); **hidden** if connector lacks `supports_stage_progress` |
| 3 | `/programs/:programId/overview` | **Overview** | `Overview` | Primary top | Always visible |
| 4 | `/programs/:programId/learnings` | **Learnings** | `Learnings` | Primary top | Always visible |
| 5 | `/settings` | **Settings** | `Settings` | Bottom above user footer | Visible to all; mutating tabs role-gated |

**User footer (bottom of Left Rail):** Displays authenticated user display name, email (`11px` mono `--text-muted`), active role indicator text when restricted (e.g., `Outreach PII` or `Reviewer`), and Sign Out icon button (`aria-label="Sign out"`). **Never** hardcode emails or domains.

### 4.2 Top Bar = `Program` Tabs (NOT `Campaign` Tabs)

- Each top tab represents one **`program`** record (owns `series_key`, `timezone`, `hourly_rate` default, verified short `host` bindings, connector flags, milestone deadlines, and cycle seal status).
- Cross-bucket pushes inside a program (e.g., "Launch Week", "Final 48h") are **`campaign`** records filtered inside `Links` and `Overview`, never conflated with top-level `program` tabs.
- When `>5` active programs exist, show the 4 pinned/most recent programs plus a `More ▾` searchable program switcher (including archived/sealed programs clearly marked `Sealed`).
- Switching `Program` tabs preserves the current route when valid; if target program lacks `supports_stage_progress` while on `/incomplete`, redirect cleanly to `/links` with a brief `aria-live` notice.

### 4.3 Home for Every Surviving Feature (Zero Orphaned Surfaces)

| Surviving Feature / Slice | Exact Location Inside 5-Item Nav |
|---|---|
| `Campaign` cross-bucket pushes | `Links` → Campaign filter chip; `Overview` → `Pace & Funnel` campaign breakdown |
| `Contact Leads` (opted-in non-applicants) | `Overview` → `Contacts` sub-tab (only shown when tenant has contacts/list connector) |
| `Partners` / club/affiliate directory | `Overview` → `Partners` sub-tab (only shown when partner entities exist) |
| `Journeys` / First vs. Last Touch | `Overview` → `Attribution` sub-tab + per-bucket `Links` inspector |
| `Data Health` (freshness, reconciliation, `ref_integrity`, queue/DLQ) | `Overview` → `Data Health` sub-tab |
| `Now` (live pacing pulse, recent anomalies, upcoming schedule flips) | `Overview` → `Now` sub-tab (default sub-tab of `Overview`) |
| `Cost Presets` (drop/period defaults) | `Settings` → `Cost Presets` tab (also quick-linked from `Links` inspector `Cost` section) |
| `Cycle Seal & Handoff` | `Learnings` → `Cycle Seal` sub-tab |
| `Stage Definitions` / `Controlled Tags` | `Settings` → `Stages` / `Tags` tabs |
| `Roles & Decision-Blindness Mutex` | `Settings` → `Roles & Access` tab |
| `Privacy, Retention & Export Audit` | `Settings` → `Privacy & Audit` tab |

---

## 5. `Links` Screen Behavior (Primary Screen)

### 5.1 Canonical Entity Hierarchy

`organization` → `program` → optional `campaign` (cross-bucket push) → `source_bucket` (rollup parent) → `placement_ref` (1 default universal link per bucket + optional typed child sub-links) → optional `short_binding` (`host_id` + short code/alias) &/or `origin_endpoint` (`/r/<ref>` direct path).

- **`Unattributed` is NOT a `source_bucket` with a link or QR.** It is a read-only computed residual row representing subjects/conversions with zero bound touches. Never call it `Direct` (direct links are tracked origin links).
- **No mandatory per-building / bulk 40-QR workflow** in core UI. Optional child sub-links support targeted placements, bio vs. story splits, individual sends, or creative tests without cluttering the default view.
- **No double-hop UX confusion:** Edge-wrapped links (`short_binding`) redirect directly to the origin landing URL carrying an edge-minted signed click ref; `/r/<ref>` endpoints serve **direct** origin links only. The inspector displays the exact `route_mode` (`Wrapped short` vs. `Direct origin`).

### 5.2 Control Bar (Single Row)

Left side — **Bucket-group underline tabs** dynamically derived from the tenant's bucket registry so **every** bucket belongs to a tab (zero orphaned buckets):
- `All` (default; shows every bucket + residual `Unattributed` + `Total`)
- Tenant-configured `bucket_group` tabs (e.g., Cal Hacks preset: `Offline / QR` · `Social` · `Email` · `Partners` · `Community` — mapping `Discord & Community` to `Community` and `LinkedIn` to `Social`, explicitly displaying member count on hover/filter).

Right side (compact inline controls, `gap: 8px`, wrap to 2nd line only `<1180px`):
1. **Attribution view selector:** `First Touch` | `Last Touch` | `Compare` (header badge updates immediately; neither model is labeled "canonical"). Disabled with `M0 · clicks only` note when conversion binding is off.
2. **Cost basis toggle:** `Loaded` (default) | `Cash` (updates column header text explicitly).
3. **Maturity / Window selector:** e.g., `All cohorts` | `D+7 mature` (default for comparisons) | `D+14` | `By deadline` + optional `Campaign` filter chip inside a compact `Filters ▾` popover (`Campaign`, `Origin`, `Integrity`, `Tag: angle/format`, `Cost status`).
4. **Search input:** `220px`, placeholder `Search bucket, slug, tag…` (client-side filter or POST body — **never** puts query text into server access-logged URLs if sensitive).
5. **Primary CTA:** `+ New Link` (creates either a child sub-link inside an existing bucket or a new `source_bucket` + default universal link; excludes `Unattributed`).

### 5.3 Table Columns (7 Fixed Columns, Anti-Meta-Ads Budget)

| # | Column Header | Align | Width | Content & Rules |
|---|---|---|---|---|
| 1 | `SOURCE BUCKET` | Left | flex (min `220px`) | Expand chevron (if child sub-links or mixed origins exist) + canonical bucket display name + compact muted inline honesty text/dot (e.g., `· Estimated`, `· Mixed origin`, `· Stale`) |
| 2 | `LINK / ORIGIN` | Left | `210px` | Mono short URL from verified DB `host` config (e.g., `short.example/flyers`, **no `https://`**) or `Direct: /r/<code>` or `—` for `Unattributed`. Clicking URL copies without toggling row inspector |
| 3 | `CLICKS / SCANS` | Right | `104px` | Human-filtered, bot-excluded count (`tabular-nums`). Tooltip/sub-label states origin (`Edge`, `Origin`, or `Mixed — expand`). `Unattributed` shows **`—`** (never summed into `Total` clicks) |
| 4 | `STARTED` | Right | `84px` | Attributed count under active `First`/`Last` model (`—` if conversion binding off / M0) |
| 5 | `SUBMITTED` *(preset label for terminal goal stage)* | Right | `94px` | Attributed terminal-stage count (`—` if M0); appends `‡` muted marker if `Model-sensitive` (`|First − Last| ≥ 20%` or `≥15` subjects) |
| 6 | `CONV. %` *(horizon shown in header sub-line, e.g., `D+7`)* | Right | `92px` | `Submitted ÷ Started` (or tenant funnel formula explicitly noted in tooltip). Shows `—` if denominator `< 10` (`Small sample`) or `Immature` if `< D+7` |
| 7 | `LOADED COST / GOAL` *(switches to `CASH COST / GOAL`)* | Right | `124px` | Currency (`$1.10`) or **`—`** (`Uncosted`) — **never `$0.00`**. Prepends `~` muted marker when `Estimated` (preset-backed). **Total row** obeys §11.2 coverage denominator rule |

### 5.4 Row Interaction, Hierarchy & `+ New Link` Flow

- **Bucket rollup row (default):** Aggregates its universal default link + all child sub-links with **zero double counting**.
- **Expandable child sub-links:** Clicking chevron reveals indented child rows (`pl: 28px`, subtle vertical tree hairline `1px solid --border-hairline`) showing sub-link label, `slug`, `angle`/`format` tags, `route_mode`, `ref_integrity`, and metrics.
- **Mixed-origin buckets (mandatory honesty split):** If a bucket mixes `edge_redirect` links (e.g., bio link), `origin_arrival` links (e.g., direct story sticker), and unmeasurable surfaces (e.g., organic feed post), parent row displays `Mixed` honesty marker and **`—`** for uncomparable blended ratios (CTR/CPC), prompting expansion into labeled origin sub-rows (`Edge clicks`, `Origin arrivals`, `Unmeasurable surface`).
- **Sorting:** Clickable column headers with `aria-sort`; `Unattributed` and `Total` stay pinned at the bottom regardless of sort order; `—` always sorts last in both ascending and descending directions.
- **Double-click / `Enter` on link cell:** Opens quick-copy action menu (`Copy wrapped URL`, `Copy direct URL` if enabled, `Download QR SVG`, `Download QR PNG`).
- **`+ New Link` modal fields:**
  - Mode toggle: `Child sub-link` (default; picks parent `source_bucket`) | `New source bucket` (auto-provisions 1 universal default link).
  - Display name, Slug (validated unique per `host_id` on shared domains — live availability check), Route mode (`Wrapped short` on verified `host_id` | `Direct origin` | `Both`).
  - Optional `campaign` tag, nullable `placement` text note (labeled `Manual note`), optional `link_schedule` (active from / redirect swap / sunset target).
  - **Phase 1 Creative Tags (child sub-links only!):** `angle` and `format` dropdowns sourced from **controlled tenant enum vocabularies** (`untagged` default; **free text blocked**; admins manage enums in `Settings → Tags`). **Hidden/disabled on universal default bucket links** with inline note: *"Create a child sub-link to tag a specific creative angle or format — avoids corrupting bucket-level history."*
  - Edits to tags or destination create a new **`link_version`** with effective-from timestamp; past clicks retain historical version tags.

---

## 6. Source Bucket Rows & Inspector Drawer

Clicking any bucket row, child sub-link, or `Unattributed` row opens (or swaps content in) the flat right-hand inspector drawer without losing table scroll or sort state.

### 6.1 Inspector Anatomy (7 Stacked Sections, `1px` Hairline Separators)

1. **Header:** Canonical display name (`20px`), mono slug/host (or `Residual — no link`), active status dot + text (`Measured`, `Estimated`, `Stale`, `Mixed`), Prev/Next row arrows (`↑`/`↓`), and `× Close` (`Esc`).
2. **Link & QR Block** *(omitted for `Unattributed`, replaced by explanation: "Subjects with zero bound touches across all tracked placements")*:
   - QR preview island (see §7 exact spec) + mono display URL (selectable, zero wrapping mid-slug) + inline action row: `Copy URL` (shows `Copied` `1.5s` polite toast) · `Download SVG` · `Download PNG`.
   - Route & integrity line: e.g., `Wrapped short · Signed click ref` (or `Direct origin · Origin-signed` / `Bare ref — degraded`).
   - If viewing a **parent bucket** with child sub-links, shows a `Sub-links (N)` toggle list with `+ Add sub-link` and per-child `angle`/`format` tags + `link_version` effective date range.
3. **Funnel Overview:**
   - Horizontal 3-step display: `Clicks/Scans` (labeled with origin, e.g., `Edge clicks`) → `Started` → `Submitted` (count `20px` `tabular-nums` above `11px` muted label; `—` when unavailable).
   - Transition rate line directly below: `22.4% click-to-start · 52.9% start-to-submit · Horizon: D+7` (suppressed to `Small sample (<10)` when denominator `<10`).
4. **Attribution Comparison (First vs. Last Touch):**
   - Side-by-side 2-column hairline block showing `First Touch`, `Last Touch`, and `Delta` for `Started`, `Submitted`, and `Cost / Goal`.
   - Displays `Model-sensitive` (`--semantic-model`) when delta crosses threshold (`≥20%` and `≥15` subjects). Click-only M0 shows muted placeholder: *"Conversion attribution unlocks after origin binding is enabled."*
5. **Cost Breakdown:**
   - Explicit formula lines (`tabular-nums`), never ambiguous stacked totals:
     - `Cash direct:` `$120.00` (`measured_actual` · receipt ref)
     - `Labor / non-cash:` `4.0h × $30.00/h = $120.00` (`estimated_preset` · rate snapshotted)
     - `Loaded direct:` **`$240.00`** (`Cash + Labor`)
     - `Loaded / Goal:` `$240.00 ÷ 218 = $1.10` (`218 submitted`)
     - `Loaded / Check-in:` **`—`** (`Hidden until check-in stage closes`) — once complete: `$240.00 ÷ 109 = $2.20` (**always prints count**)
   - **Supersession notice** if an actual replaces a preset: *"Receipt #14 ($142.00) supersedes Drop Preset 'Flyer Run' ($120.00) for Dec 2026."*
   - **Uncosted state:** Shows `No cost logged for this bucket.` + `Add cost entry` / `Apply preset` link (links to `Settings → Cost Presets` / quick modal).
   - **Parent vs. child rule:** If viewing a child sub-link with no dedicated cost, displays `Inherits parent bucket cost pool` — never divides parent cost arbitrarily across child clicks.
6. **Manual Notes (Non-Verified):**
   - Free-text placement note (e.g., building names, partner contacts) explicitly labeled **`Manual note (unverified)`**. Never implies live sensor inventory or building-level attribution.
7. **Provenance & Freshness:**
   - Key-value hairline grid (`11.5px` mono values):
     - `Measurement basis:` `Measured` / `Reported` / `Estimated` / `Unavailable`
     - `Click origin:` `Edge redirect` / `Origin arrival` / `None` / `Mixed`
     - `Ref integrity:` `Signed click` / `Origin-signed` / `Bare ref` / `UTM only`
     - `Last click/scan:` `2026-12-28 23:06 UTC (2m ago)` *(exact UTC/tenant-TZ tooltip; hours under 72h)*
     - `Last conversion sync:` `2026-12-28 23:00 UTC (8m ago)` *(split from last click!)*
     - `Link version:` `v2 (effective Dec 12, 2026–present)` + compact `View history` expander.
     - Footer quick-link: `View in Data Health →`

---

## 7. QR Presentation & Accessibility

Every linkable `placement_ref` (default universal bucket link or child sub-link) renders a downloadable, scan-reliable QR code. **Never** generate a QR code for `Unattributed`.

| Requirement | Specification |
|---|---|
| **Polarity & Quiet Zone** | Pure black modules (`#000000`) on pure white background (`#ffffff`) with **≥4-module white quiet zone on all 4 sides** baked into **both** screen preview SVG and downloaded SVG/PNG files. |
| **Dark-Mode & Forced-Colors Immunity** | Island sets `background: #ffffff; color-scheme: light; forced-color-adjust: none;` and inline SVG uses explicit `#000000` / `#ffffff` fills (never `currentColor`, never CSS `filter: invert()`). |
| **Preview Container Size** | `112×112px`–`148×148px` dynamic integer island sized so **quiet zone = exact 4 modules** (e.g., v2 `25×25` + `8` = `33` modules → `132×132px` at `4px/mod`; v3 `29×29` + `8` = `37` modules → `111×111px` at `3px/mod` or `148×148px` at `4px/mod`), framed by `1px solid --border-hairline-strong` (`border-radius: 2px`) on `#141414` inspector; crisp `shape-rendering="crispEdges"`. |
| **Error Correction Level** | **ECC `Q` (25%)** for printed/offline buckets (resists flyer scuffs/creases); **`M` (15%)** minimum for screen-only links. Zero decorative center logos in core MVP. |
| **Download Formats** | **SVG:** Clean vector `<rect>`/`<path>` grid, integer `viewBox`, explicit `width`/`height` + embedded white quiet-zone `<rect>`, zero external fonts. **PNG:** Crisp raster at **`1024×1024px`** (digital) and **`2048×2048px`** (print, ~6.8 in at 300 DPI), zero anti-aliasing blur. |
| **Recommended Min Print Size** | Footer caption in download popover: *"Print ≥ 2.5 cm × 2.5 cm (1 in) for hand flyers; ≥ 5 cm (2 in) for posters."* |
| **Accessibility** | Inline QR `<svg role="img" aria-label="QR code for {short_url} ({bucket_name})">`. Always paired beside selectable text URL (`go…` / tenant host) and keyboard-focusable `Copy URL`, `Download SVG`, `Download PNG` buttons. Zero info encoded only in the QR. |
| **CI Decode Verification** | Slice tests must render & decode generated SVG/PNG (with white quiet zone) via an automated QR decoder against both short URLs and longest supported tenant hostnames before release. |

---

## 8. `Overview`, `Learnings` & `Settings` Screens

### 8.1 `Overview` (`/programs/:programId/overview`)

Sub-tabs (underline bar, left side of control row; right side = Date range, Attribution model, Cost basis, Horizon):

1. **`Now` (default):**
   - Top KPI strip (flat horizontal hairline cells, **no card boxes**): `Tracked Clicks` (origin-labeled), `Started`, `Submitted` (goal stage), `Unattributed Share %`, `Costed Spend` (`X of Y buckets costed`), `Data Freshness`. Each cell carries 1 inline honesty marker + comparison to pace target (dashed) when configured.
   - Full-width flat Pace line chart (cumulative submissions vs. target/prior-cycle dashed line; zero gradients; tabular legend; screen-reader data table toggle `View as table`).
   - Compact `Needs Attention` flat list (max 5 items: stale connectors, immature/missing presets, upcoming `link_schedule` swaps, `Model-sensitive` swings, reconciliation drift alerts) linking directly to root fix.
2. **`Pace & Funnel`:**
   - Program-wide cumulative conversion chart + optional `Campaign` push comparison bars (flat horizontal hairlines, zero 3D/rounded bars).
   - Stage-by-stage conversion table respecting `<10` complementary suppression (`<10` + secondary cell masking on aggregate views).
3. **`Attribution` (First vs. Last Touch + Journeys):**
   - Side-by-side table showing `First Touch`, `Last Touch`, `Assisted / Multi-touch share`, and `Model-sensitive` flag per bucket.
   - Flat horizontal diverging bar showing `% shift` (`Last − First`) so teams see where attribution flips decisions.
   - Top anonymized transition paths (`Bucket A → Bucket B → Goal`), suppressed below `n=10`.
   - Explicitly separates **Signed click / Origin-signed** vs. **Bare ref / UTM-only** coverage %.
4. **`Data Health`:**
   - Connector sync status table (`Connector`, `Basis`, `Last Sync`, `Freshness`, `Lag`, `Error/DLQ Count`, `Delete-by Window`).
   - `Ref Integrity` breakdown (% `signed_click`, `origin_signed`, `registry_bare`, `utm_only`, `retired` rejected, `unknown_new` unverified).
   - Cross-screen reconciliation check strip: confirms `Links total == Overview total == Incomplete funnel total` for identical program + horizon + consent scope; highlights any discrepancy in `--semantic-danger`.
   - External provenance expiry notice (e.g., `linkedin_api` 8-week org / 6-month post delete-by countdown).
5. **`Contacts`** *(conditional: shown only when tenant configures opted-in contact lists)*:
   - Aggregate Contact Engagement Ladder counts (§10.1), source list health, and **aggregate** send-batch metrics (Delivered, Bounced, Unsubscribed — **never per-person Opens**).
6. **`Partners`** *(conditional: shown only when partner/affiliate entities exist)*:
   - Partner table using identical 6-column anti-slop rules: partner name, linked bucket/sub-links, clicks, attributed goals, `cost/goal` (`—` if uncosted), honesty dot.

### 8.2 `Learnings` (`/programs/:programId/learnings`)

Sub-tabs:

1. **`Retention & Referrals` (Cross-Cycle):**
   - Requires `series_key` + verified stable cross-cycle `subject_id` across Cycle N → Cycle N+1 (explicit banner notes earliest measurable pair, e.g., `14.0 → 15.0`, and survivorship caveat for erased/opted-out Cycle N users).
   - **Strictly splits two tables:** `Cycle N Acquisition Bucket → Cycle N+1 Return` vs. `Cycle N+1 Reactivation Bucket` (never conflated).
   - Rows sliced **conditioned on Cycle N milestone** (e.g., `Submitted → Returned`, `Attended → Returned`) — never raw click-to-return; footnote explicitly notes graduation/cohort-age confounding and forbids decision/accept-rate slicing as marketing performance.
   - `<10` + complementary suppression enforced on every `bucket × milestone` cell.
   - **Referral Quality section:** Locked empty state (`Requires referral capability / PR D`) until connector emits `referrer_subject_id`; once live, counts **unique, non-self, human, goal-completed** referees only (with sybil/organizer-link cap flag).
2. **`Creative Tags` (`angle` / `format`):**
   - Evaluates **child sub-links only** carrying immutable `link_version` tags (excludes `untagged` universal bucket defaults, reporting % coverage).
   - **M0 honesty lock:** Before conversion binding is enabled, renders `Clicks only` — **hides** `angle → submits/completion` charts.
   - Explicitly states: *"Organic feed-post views are not attributed to bucket links."*
3. **`Cycle Seal` (Handoff):**
   - Checklist preview of immutable snapshot (`rollup_sealed`) before sealing a completed cycle: Measured + `client_supplied` aggregates **included**; **`linkedin_api` rows and derived copies strictly excluded** (purgeable per delete-by rule).
   - Displays `Sealed` badge text + timestamp + SHA checksum + read-only export (JSON/CSV, formula-safe).

### 8.3 `Settings` (`/settings`)

Vertical secondary list inside main pane (`180px`, `1px` right hairline) — zero nested modal mazes:

1. **`Organization & Programs`:** Tenant display name, brand mark, `program` CRUD (`series_key`, `timezone`, default `hourly_rate` — **future-only**, deadline dates, season state toggle reading/writing atomic `program_state` KV key), verified custom/shared short `host` bindings.
2. **`Stages`:** Unified `program_stage` spec editor (order, canonical key, display label, `is_terminal`, `is_reversible`, `funnel_eligible`, `is_decision_blind`, `progress_section` boolean/order). Eliminates duplicate stage definitions.
3. **`Tags (Controlled Vocab)`:** Manage `angle` and `format` enums (`slug`, `label`, `active/deprecated` — deprecated values remain readable on historical `link_version` rows, unselectable on new links).
4. **`Cost Presets`:** Define default presets scoped to **`(bucket, drop/period, category)`** — **never per sub-link**. Fields: cash amount, estimated volunteer/staff minutes, category, effective period. Displays live **supersession rule preview** (`measured_actual` replaces matching preset, never sums). Editing mutates **future/unmaterialized periods only**; existing rows carry `hourly_rate_snapshot` + `cost_kind`.
5. **`Connectors & Capabilities`:** List connected conversion & channel adapters (generic `conversion-sdk`, `hive` adapter, email/social APIs) with live **Capability Flags Matrix** (`arrival_logging`, `cookie_binding`, `stage_progress`, `incomplete_pii_lookup`, `reminder_execution`, `referral_tracking`, `decision_blindness`, `erasure_webhook`). Secrets are **write-only** (masked, step-up auth to rotate; never displayed after save).
6. **`Roles & Access`:** Role matrix (`org_admin`, `marketing_editor`, `outreach_pii`, `outreach_exporter`, `decision_reviewer`, `viewer`). Enforces **mutual exclusion mutex** between `decision_reviewer` (preset: `admissions_reviewer`) and `outreach_pii` / `outreach_exporter` during configured active review window dates; displays audit banner of any blocked dual-hat assignment.
7. **`Privacy, Retention & Audit`:** Read-only compliance gate status (`M0` / `M1 pseudonymous` / `M1+ transient PII` / `M2 cookie binding`), distinct **Analytics Opt-Out** vs. **Reminder Email Opt-Out** policy toggles, external `erasure_ledger` health, retention countdown (`program end + 24m` vs. `linkedin_api` 8w/6m limits), CSV export rate/row caps, and paginated immutable `audit_log` (every PII read, export, reminder run, secret rotation, cycle seal).
8. **`Display & Presets`:** Default density (`Comfortable` | `Compact`), tenant terminology overrides (e.g., `Incomplete` → `Stalled Apps`, `Goal` → `Submitted`, `Decision role` → `Admissions Reviewer`, `Bucket` display names).

---

## 9. Capability-Gated `Incomplete` View (Preset: `Stalled Apps`)

Internal canonical route: **`/programs/:programId/incomplete`**. Never assume draft autosave, emails, or admissions firewalls exist for every tenant.

### 9.1 Four-State Capability Gating Matrix

| State | Required Connector Flags & Role | UI Behavior |
|---|---|---|
| **1. Unsupported** | `!supports_stage_progress` | **Hidden from Left Rail.** Direct route visit redirects to `/links` with polite message: *"Incomplete-progress view is not enabled for this program's connector."* |
| **2. Aggregate-Only** *(e.g., M0 / pre-M1+ / non-PII role)* | `supports_stage_progress` only (or user lacks `outreach_pii`, or review-window mutex active) | Visible in nav. Renders **Funnel Drop-Off Bar + Reconciliation Strip + Aggregate Source/Stage Table**. PII table, `Export (.csv)`, and `Send Reminder` are replaced by muted lock notice stating exact gate (`Unlocks after PII addendum approval` / `Requires Outreach PII role` / `Blocked during active review window`). |
| **3. Operational PII Read** *(Option B default)* | `supports_stage_progress` + `supports_incomplete_pii_lookup` + `outreach_pii` role + no active mutex | Full view: calls **on-demand authenticated origin admin endpoint** via delegated per-user token (zero Waggle DB/Redis/CDN PII persistence; `Cache-Control: no-store`). Shows `Export (.csv)` **only** for `outreach_exporter`. |
| **4. Reminder Execution** *(PR C)* | State 3 + `supports_reminder_execution` | Enables `Send Reminder` button backed by **origin-side execution** with locked templates, server-side cooldown, frequency cap, idempotency, and holdout protection. |

> **Operational `<10` scope note:** Individual rows in State 3/4 are explicitly declared an authorized operational PII surface (outside aggregate `<10` suppression), visible **only** to `outreach_pii` leads. Individual identities **never** appear in `Links`, `Overview`, `Learnings`, AI summaries, MCP, or sponsor recaps.

### 9.2 Funnel Drop-Off Bar & Reconciliation Strip (Defects Fixed)

- **Horizontal funnel separates NODE counts from EDGE drop-off** (never conflating them as `mock_stalled_apps.png` did):
  - **Stage node** (e.g., `Essays`): displays **entered count** (`492`) and **currently stalled count** (`stalled >48h: 162`).
  - **Transition edge** (`→` arrow cell between nodes): displays **transition loss** (`−424 · 46.3%`). Highlight steepest **transition edge** (and/or highest-loss node) with `--bg-alert-steep`, `1px solid --border-alert-steep`, and `#e8aa63` text (`STEEPEST DROP` + icon triangle — non-color cue).
- **Mandatory maturity/window scoping:** Funnel bar matches the active inactivity filter or clearly splits `In progress (≤48h)` so 20-minute-old accounts never inflate drop-off.
- **Reconciliation Strip (directly under funnel):** Single-line `tabular-nums` equation that **must sum exactly**:
  `Unsubmitted (504) = Stalled >48h (318) + Active ≤48h (142) + Opted-out / Suppressed (28) + Excluded / Cooldown (16)` *(values illustrative; live sums asserted)*.
- **Cross-screen invariant:** `Goal` count in funnel equals `Links` and `Overview` for identical program + horizon + consent scope; any mismatch surfaces a `--semantic-danger` drift banner.

### 9.3 Control Bar & Table Columns (State 3/4)

**Control bar (single row):**
- Left: Stage filter underline tabs with exact counts (`All Stalled (318)` · dynamically generated incomplete `program_stage` tabs, e.g., `Profile (94)` · `Short Essays (162)` · `Resume (62)`).
- Right: `Idle threshold ▾` (`>24h`, `>48h` default, `>72h`, `>7d`) · `Source ▾` (includes **`Unattributed`**!) · `Search email, bucket, status…` (**client-memory filter or POST body — NEVER `?q=email` in URL!**) · Secondary `Export (.csv)` (role-gated) · Primary `Send Reminder` (State 4 only).

**Table (6 fixed columns + checkbox):**
1. **Checkbox** (row select; header selects **current page only**).
2. **`IDENTIFIER`** — email (`13px` sans or mono; `Cache-Control: no-store`, excluded from Sentry/analytics/logs).
3. **`SOURCE BUCKET`** — canonical registry name matching `Links` verbatim (always includes **`Unattributed`**; **never** drops unattributed stalled rows! Note: joined transiently in authorized BFF only — `source_bucket` **never** crosses into origin/Hive APIs).
4. **`PROGRESS`** — discrete section-completion block meter + unambiguous bitmask string (see §10.2: e.g., `2/4 done · Essays, Resume left`).
5. **`LAST ACTIVE`** — mono `tabular-nums`: **exact hours under 72h** (e.g., `49h ago` — fixes `2d ago` boundary ambiguity!), days `≥72h` (`4d ago`), full UTC + tenant-TZ timestamp on hover/tooltip.
6. **`REMINDER STATUS`** — muted text/dot: `Not sent` · `Sent 3d ago (1/3)` · `Cooldown (58h left)` · `Holdout` · `Unsubscribed` · `Bounced` · `Failed`. **ZERO per-person `Opened` status** (dropped permanently for privacy + Apple MPP noise; aggregate batch delivery stats live in `Overview → Contacts`).

**Selection hygiene (fixes phantom-selection bug):**
- Changing tab, filter, idle window, or search **clears selection immediately**.
- Selecting header checkbox checks visible page rows only (e.g., `16 selected on this page`) and shows a flat inline banner: `All 16 on this page selected. Select all 318 matching stalled records?` requiring explicit confirmation.
- Footer reads exact state: `Showing 1–16 of 318 · 0 selected` (never pre-selecting cross-page counts silently).

### 9.4 Temporary `.csv` Export Bridge Guardrails

Displayed only to `outreach_exporter` until origin-executed reminders replace it (and removable per tenant policy):
- Click opens confirmation modal requiring: **step-up re-auth** (if session >15m), **mandatory `reason` text** (min 10 chars), visible row count (`≤500` or tenant cap) & daily quota remaining, and prominent warning: *"Downloaded CSV files bypass later opt-outs, submissions, and erasure requests. Delete immediately after use; do not upload to personal tools; re-verify before sending."*
- Server enforces: `Cache-Control: no-store`, CWE-1236 CSV formula neutralization (prefix leading `=`, `+`, `-`, `@`, `\t`, `\r` with `'`), rate limit, and immutable `audit_log` row (`actor`, `timestamp`, `program_id`, `filter_spec`, `subject_hash[]`, `row_count`, `reason`).

### 9.5 `Send Reminder` Execution Guardrails (State 4)

- Confirmation modal shows: **locked approved template picker** (zero free-text mass email), eligible count vs. skipped breakdown (`cooldown`, `max cap`, `reminder opted-out`, `holdout`), and final-deadline checkbox (**disables holdout** so final deadline notices reach everyone).
- Execution runs **inside origin/Hive** with send-time re-check (`status = draft`, `idle > threshold`, not opted out, not recently reminded), hard cooldown (**≥72h** default, max 2–3 reminders/cycle), and idempotency key (`campaign_run_id + subject_id`) preventing double-sends on retry.

### 9.6 Graceful Degradation & Firewall Integrity

- If origin PII endpoint is offline/5xx/times out: **aggregate funnel bar, reconciliation strip, and stage counts remain visible**; PII table shows flat error panel `Contact list unavailable (origin unreachable) · Retry` with request ID.
- If user holds conflicting `decision_reviewer` role during open review window: PII table is hard-blocked server-side and displays `Disabled during active review window (ends {date})`.
- **Zero essay text, resumes, or application responses** are ever requested, rendered, or stored.

---

## 10. Deterministic Warmth & Section-Progress Semantics

**Banned:** Opaque `0–100` lead scores.
**Banned:** Merging opted-in contacts (`contact_id`) and registered subjects (`subject_id`) into one per-person warmth ladder.

### 10.1 Two Strictly Separate, Mutually Exclusive Ladders

#### A. Contact Engagement Ladder (`contact_id` — opted-in non-applicants / subscribers)

*Prerequisite notice:* Under cookieless / non-tracking modes (e.g., M1), click and repeat-visit observations per contact are **technically unobservable**. Unobservable tiers render `— (Requires cookie tracking / M2)` — **never** fabricate `Warm` or `Cold` from zero-visibility data.

| Tier | Deterministic Predicate (first matching rule wins) | Decay Window | Display Marker |
|---|---|---|---|
| **Unsubscribed / Suppressed** | Reminder or marketing email opt-out, hard bounce, or complaint | Permanent until re-opt-in | `--semantic-sample` dot |
| **Warm** | Active opt-in AND (≥1 verified CTA click in M2 **OR** ≥2 consented repeat visits) | Last signal `≤14d` (decays to `Cool/Dormant`) | `--semantic-estimated` dot |
| **Cool / Dormant** | Previously `Warm`, last verified signal `15–60d` ago | `>60d` → `Cold` | `--text-muted` dot |
| **Cold** | Active opt-in, zero verified clicks/visits observed (only computable when M2 tracking active; else `Unobservable`) | — | `--text-muted` dot |

#### B. Subject / Applicant Progress Ladder (`subject_id` — authenticated origin accounts)

Evaluated strictly from `completed_sections[]` bitmask + `last_active_at` + stage state (zero essay/resume content):

| Tier | Deterministic Predicate (mutually exclusive & exhaustive) | Display Marker |
|---|---|---|
| **Terminal** | Reached terminal goal stage (`submitted`, `withdrawn`, `accepted`, etc.) | `--semantic-measured` (goal) / `--text-muted` |
| **Stalled — Deep** | Incomplete, `completed_sections.length ≥ 2`, `idle > stall_threshold` (default `48h`) | `--semantic-steep` dot |
| **Stalled — Early** | Incomplete, `started`, `completed_sections.length ∈ {0, 1}`, `idle > stall_threshold` | `--semantic-stale` dot |
| **Active — Deep** | Incomplete, `completed_sections.length ≥ 2`, `idle ≤ stall_threshold` (and `≤7d`) | `--semantic-estimated` dot |
| **Active — Early** | Incomplete, `started`, `completed_sections.length ∈ {0, 1}`, `idle ≤ stall_threshold` | `--text-secondary` dot |
| **Account Only** | Account created, zero sections started/saved | `--text-muted` dot |

- **Recency decay enforced:** A subject with `2+` sections idle for 21 days is **`Stalled — Deep`**, never permanently `"Hot"`.
- **Anti-tautology lift rule:** UI **forbids** claiming "conversion lift by tier" from comparing `Deep` vs. `Early` submission rates (selection bias). Lift is displayed **only** as **within-tier incremental lift** from randomized holdout vs. treatment (e.g., `Reminder vs. Holdout inside Stalled — Deep`), labeled `Holdout-measured` with confidence note.

### 10.2 Section-Progress Bitmask Contract (Fixes Non-Linear Skip & Off-by-One)

- Connectors emit **`completed_sections[]`** (array/bitmask of tenant-defined `progress_section` IDs) + optional **`current_section_id`** + **`last_active_at`** — **never** a scalar `furthest_section` index alone.
- **Denominator excludes account creation:** If a form has 4 sections (`Profile`, `Essays`, `Resume`, `Team`), the denominator is **`4`**, never `5` (fixes `mock_stalled_apps.png` `3/5 · Short Essays` ambiguity).
- **Canonical text format:**
  - Normal: **`2/4 done · missing: Essays, Resume`** (compact mode: `2/4 · Essays, Resume left`).
  - Non-linear skip (e.g., `Profile` + `Resume` done, `Essays` skipped): **`2/4 done · skipped: Essays`** (highlighted with muted `--semantic-stale` dot so reminders target `Essays`, never mislabel `Essays` complete!).
- **Discrete block-meter visual spec (non-color redundant):** `N` square blocks (`8×8px`, `gap: 3px`, `border-radius: 1px`):
  - **Completed:** Solid fill (`#e8e8e8`).
  - **Skipped (earlier incomplete before a later completed section):** Dashed/hatched `1px solid #e5ad5b` hollow square with center `2×2px` dot.
  - **Incomplete:** Empty hollow square (`1px solid #6e6e6e`).
  - Wrapped in `role="img" aria-label="2 of 4 sections completed: Profile and Team done; Essays skipped; Resume incomplete"`.

---

## 11. Honesty Labels & Uncosted Display Contract

### 11.1 Frozen Honesty & Provenance Enum Registry

Rendered as **6×6px dot + muted semantic text** (or inline text after `·`), **never filled pills**. Tooltip/disclosure popover gives plain-language definition.

| Enum Family | Value | Color Token | Meaning / Placement |
|---|---|---|---|
| `measurement_basis` | `Measured` | `--semantic-measured` | Directly observed event (edge redirect, server binding, receipt) |
| `measurement_basis` | `Reported` | `--text-secondary` | External platform API / self-reported survey figure |
| `measurement_basis` | `Estimated` | `--semantic-estimated` | Modeled, preset-backed, or blended estimate |
| `measurement_basis` | `Unavailable` | `--semantic-sample` | Not observable under active connector/mode |
| `click_origin` | `Edge` / `Origin` / `Mixed` / `None` | `--text-muted` / `--semantic-stale` (`Mixed`) | Distinguishes wrapped redirect vs. direct origin vs. residual |
| `ref_integrity` | `Signed click` / `Origin-signed` | `--semantic-measured` / `--semantic-estimated` | Cryptographically verified click ref |
| `ref_integrity` | `Bare ref` / `UTM only` | `--semantic-stale` | Degraded fallback; lower tamper integrity |
| `ref_integrity` | `Unknown-new` / `Retired` | `--semantic-stale` / `--semantic-danger` | Valid sig absent from snapshot / revoked kill-switch hit |
| `freshness` | `Live` / `Stale` | `--semantic-measured` / `--semantic-stale` | `Stale` when sync lag exceeds connector SLA |
| `sample_size` | `Small sample` | `--semantic-sample` | Denominator `< 10` (rates show `—` on aggregates) |
| `maturity` | `Immature` | `--semantic-stale` | Cohort age `< D+7` (excluded from mature comparisons) |
| `attribution` | `Model-sensitive` | `--semantic-model` | `‡` marker when `|First − Last| ≥ 20%` and `≥ 15` subjects |
| `cost_status` | `Actual` / `Preset` / `Uncosted` | `--semantic-measured` / `--semantic-estimated` / `--text-muted` | `Preset` prefixes `~`; `Uncosted` renders `—` |
| `note` | `Manual note (unverified)` | `--text-muted` | User-entered placement note |

**Complementary suppression:** On all aggregate views (`Overview`, `Learnings`, public/sponsor recaps), cells with `n < 10` render `<10` (or `—`), and secondary adjacent cells are masked as needed to defeat subtraction from totals.

### 11.2 Uncosted & Unit-Cost Math Rules

1. **Uncosted ≠ `$0.00`:** Any bucket/sub-link with neither an `actual` entry nor an active `preset` renders **`—`** (accessible label: `Uncosted — no cost logged`). `$0.00` is legal **only** when a user explicitly records a verified `$0.00` actual entry.
2. **Total row coverage rule (fixes `$0.12` dilution defect):** Never divide costed spend by uncosted or `Unattributed` goals.
   - `Total` cost/goal computes **`sum(costed bucket spend) ÷ sum(costed bucket goals)`**, accompanied by mandatory sub-label **`(X of Y buckets costed)`** (or renders `—` if `X = 0`).
   - Shared program overhead (software, venue, agency) displays on a **separate line** (`Program total incl. overhead`), never folded silently into channel-direct rows.
3. **Explicit basis label:** Every cost header and inspector line states **`Loaded`** (`Cash + Labor × hourly_rate_snapshot`) or **`Cash`**.
4. **Preset supersession:** `cost_kind IN ('estimated_preset', 'measured_actual')`. An actual entry matching `(bucket, drop/period, category)` **supersedes** the preset via `superseded_by_entry_id` — **never sums both**. Preset-backed KPIs carry `~` + `Estimated`.
5. **Post-completion ratio gate:** `Cost / Attendee` (or any post-event stage cost ratio) renders **`—`** until that stage closes, and **always prints denominator count** alongside (`$2.20 · 109 check-ins`).

---

## 12. Empty, Loading & Error States Matrix

| View / Condition | Visual & Copy Contract (Flat, Zero Illustrations/Blobs) | Action |
|---|---|---|
| **Initial loading (tables/inspector/charts)** | Exact-height static `--bg-hover` bars (`opacity: 0.6`, **zero shimmer animation**) matching row/column geometry → zero CLS | Automatic |
| **Zero programs in org** | Centered hairline-free block on `--bg-canvas`: `No programs configured yet.` + 1-line helper | `Create program` (admin) |
| **Zero links in new program** | Table empty body: `No source buckets yet.` (suggests preset bootstrap without forcing Cal Hacks names) | `+ New Link` / `Apply starter preset` |
| **Zero clicks / M0 early launch** | Table renders real `0` counts (`Edge clicks`) with `M0 · clicks only` note; conversion columns show `—` | `Test link` / `View Data Health` |
| **Zero search/filter results** | Inline row: `No matches for current filters.` (shows active chip summary) | `Clear filters` |
| **Immature cohort (`< D+7`)** | Rates render `—` with `Immature` muted dot; comparison charts use dashed tail segment | `Switch to All cohorts` |
| **Uncosted program (`0` buckets costed)** | Cost column shows `—`; Total shows `— (0 of Y costed)` | `Configure cost presets` |
| **`/incomplete` unsupported connector** | Hidden from rail; direct route redirects to `/links` + `aria-live` notice | — |
| **`/incomplete` aggregate-only (M0 / no role)** | Funnel + Reconciliation + Aggregate table stay visible; PII region shows lock rule + exact missing gate | `View role/policy status` |
| **`/incomplete` review-window mutex active** | PII table blocked; shows end date of active review window | — |
| **`/incomplete` origin PII offline / 5xx** | Aggregate funnel remains intact; PII table shows `Contact list unavailable (origin unreachable) · Ref: {req_id}` | `Retry` |
| **Connector `Stale` / rate-limited / disconnected** | Yellow/red dot + `Stale (last sync 6h ago)` inline on affected metrics & `Data Health` | `Reconnect` / `View logs` |
| **`linkedin_api` rows purged (delete-by hit)** | Affected metric cell shows `Expired` (`--semantic-sample`), tooltip explains retention limit | `Upload manual CSV` *(if permitted)* |
| **Export denied / rate-limited** | Inline modal error with remaining cooldown time (never silently fails) | `Close` |
| **Mutation save failure (link/preset/cost)** | Pessimistic rollback + inline `--semantic-danger` banner inside modal/drawer + `Ref: {req_id}` (zero silent swallow) | `Retry` |

---

## 13. Keyboard, Accessibility (WCAG 2.2 AA) & Responsive Behavior

### 13.1 Keyboard Navigation & Shortcut Map

Shortcuts fire **only** when focus is outside `<input>`, `<textarea>`, `<select>`, and `contenteditable`. Viewable via `?` help dialog:

| Key | Action |
|---|---|
| `g l` / `g i` / `g o` / `g r` / `g s` | Go to `Links` / `Incomplete` (if visible) / `Overview` / `Learnings` / `Settings` |
| `/` | Focus current view's search input |
| `c` | Open `+ New Link` modal (on `Links`) |
| `↑` / `↓` (or `j` / `k`) | Roving tabindex across table rows (updates inspector if open) |
| `←` / `→` | Collapse / expand child sub-links or mixed-origin row |
| `Enter` / `Space` | Open inspector drawer for focused row (`Space` toggles checkbox inside `/incomplete`) |
| `Esc` | Layered close: popover → modal → inspector drawer → clear active selection |
| `y` | Copy focused link's URL (triggers polite toast) |
| `[` / `]` | Previous / Next program tab |
| `?` | Open keyboard shortcut reference modal |

### 13.2 Core Accessibility Requirements

- **Focus management:** Global `:focus-visible` outline `2px solid #8ab4f8`, `offset: 2px`. Opening modal or overlay inspector traps focus inside and restores focus to triggering row/button on close. Provide `Skip to main content` link as first tab stop.
- **Landmarks & semantics:** `<nav aria-label="Primary">`, `<header>` (program tabs `role="tablist"`), `<main>`, `<aside aria-label="Details inspector">`. Tables use `<table>`, `<thead>`, `<th scope="col" aria-sort="…">`, `<tbody>`, `<tfoot>`. Never `<div>`-based fake tables.
- **Live announcements:** Single `aria-live="polite"` region announces filter result count changes, explicit selection totals, copy confirmation, tab redirect, and export completion. `role="alert"` for error banners and blocked mutex states.
- **Non-color redundancy:** Status dots always pair with text; `Model-sensitive` adds `‡`; `Estimated` adds `~`; `Steepest drop` adds warning triangle icon + label; section-progress blocks distinguish completed / skipped / empty by fill/shape/border + full `aria-label`; chart series differ by dash pattern as well as hue.
- **Screen-reader formatting for `—`:** Wrap bare em-dashes in `<span aria-hidden="true">—</span><span class="sr-only">Uncosted</span>` (or `Not applicable` / `Unavailable` / `Immature` matching exact cause).
- **Zoom & reflow:** Support `200%` browser zoom cleanly with zero clipped text; at `400%` (`320px` CSS width), reflow to stacked single-column layout without losing copy/inspect/navigation actions.
- **Touch targets:** On `pointer: coarse` / `<768px`, bump buttons, checkboxes, chevrons, and nav links to `≥44×44px` hit areas.

### 13.3 Responsive Breakpoints

| Breakpoint | Shell & Rail | Table & Columns | Inspector Drawer |
|---|---|---|---|
| **`≥1440px` (Large Desktop)** | `208px` expanded rail | All 7 columns visible comfortably | **Docked** right pane (`360px`) |
| **`1360–1439px` (14" Laptop)** | `192px` rail | All 7 columns visible | **Docked** (`336px`) — collapses control labels if tight |
| **`1280–1359px` (13" MacBook)** | `192px` rail | All 7 columns visible (never crushed!) | **Overlay sheet** (`380px`, right-anchored, scrim, focus-trap) |
| **`1024–1279px` (Compact Laptop / Tablet Landscape)** | **`52px` collapsed icon rail** (tooltips + expand toggle) | Pinned `SOURCE BUCKET` column (`sticky left-0`), horizontal scroll with right-edge hairline fade for overflow cols | **Overlay sheet** (`380px`) |
| **`768–1023px` (Tablet Portrait)** | Slide-over nav drawer (hamburger in Top Bar) | Pinned first col + horizontal scroll; control bar wraps to 2 clean hairline rows | **Full-height sheet** (`min(420px, 90vw)`) |
| **`<768px` (Mobile Read-Only / Quick-Copy)** | Slide-over nav drawer; Program tabs collapse to dropdown selector | Stacked compact rows (`Bucket` + `Link` + `Clicks` + `Goal` + `Cost/Goal`); tap opens sheet; `Export`/bulk reminder disabled w/ *"Use desktop for bulk outreach"* note | **Full-screen bottom/full sheet** with prominent QR island & `Copy URL` |

---

## 14. Mockup Defect Resolution Register

Every defect identified in [mock_links.png](file:///home/ubuntu/calhacks-planning/mock_links.png) and [mock_stalled_apps.png](file:///home/ubuntu/calhacks-planning/mock_stalled_apps.png) is **explicitly banned** from implementation:

| Source | Defect Observed in Mockup | Exact Resolution Enforced in This Spec |
|---|---|---|
| `mock_links.png` | IG, Email, Partners, Discord, LinkedIn show `$0.00` Cost/Submit | Render **`—`** (`Uncosted`) unless actual or preset exists (§11.2) |
| `mock_links.png` | Total Cost/Submit shows `$0.12` (`$240 ÷ 1,970` incl. uncosted + Unattributed) | Divide costed spend ÷ costed goals only + display `(X of Y buckets costed)`; overhead separate (§11.2) |
| `mock_links.png` | `Unattributed / Direct` shows `2,410` `CLICKS` summed into `16,680` with `—` short link | Rename `Unattributed` (never `Direct`), read-only residual, `CLICKS = —`, excluded from `Total` clicks (§5.1, §5.3) |
| `mock_links.png` | Inspector `$120 print` + `$240 loaded` looks like `$360`; table hides Cash vs. Loaded | Explicit `Loaded`/`Cash` header + formula breakdown w/ `hourly_rate_snapshot` (§6.1, §11.2) |
| `mock_links.png` | `Cost / Attendee: $2.20` omits attendee count (`109`) and event-complete guard | Show `—` until check-in stage closes; always display count beside ratio (§6.1, §11.2) |
| `mock_links.png` | `40 active posters (Soda, Cory, Hearst)` implies building-level live tracking | Label `Manual note (unverified)` only (§6.1) |
| `mock_links.png` | Zero attribution model selector; zero honesty/freshness markers; single `Last scan` | Add `First`/`Last`/`Compare` selector, honesty dot+text, split `Last click` vs. `Last conversion sync` (§5.2, §6.1, §11.1) |
| `mock_links.png` | Sub-tabs `All \| Flyers \| Social \| Email \| Partners` omit Discord, LinkedIn, Unattributed | Dynamic `bucket_group` tabs derived from registry — zero orphaned buckets (§5.2) |
| `mock_links.png` | `CLICKS` vs. inspector `Scans`; no `D+7` cohort maturity horizon | Origin-labeled counts (`Edge`, `Origin`, `Mixed`); maturity horizon selector + `Immature` flag (§5.2, §5.3) |
| `mock_links.png` | Hardcoded `go.hackberkeley.org` vs. `team@calhacks.io`; dark-tight QR quiet zone | Verified per-tenant DB `host`; pure `#fff`/`#000` QR w/ ≥4-module quiet zone & dark-mode immunity (§7) |
| `mock_stalled_apps.png` | Funnel `Short Essays (492)` labels `162 stalled · 46% drop-off` (`424/916=46.3%`, NOT `162`) | Edge shows drop-off (`−424 · 46.3%`); node shows active stalled (`stalled >48h: 162`) (§9.2) |
| `mock_stalled_apps.png` | `916 − 412 = 504` unsubmitted vs. `318` stalled (`186` vanish) | Mandatory Reconciliation Strip summing `Stalled + Active + Opted-out + Cooldown` (§9.2) |
| Both mocks | Same tab/date (`Cal Hacks 14.0`, `Dec 28, 2026`): `1,970` vs. `412` Submitted | Cross-screen invariant check in `Overview → Data Health` + drift alert (§8.1, §9.2) |
| `mock_stalled_apps.png` | `3/5 · Short Essays` includes `Account Created` & breaks on skipped sections | Exclude account creation + emit `completed_sections[]` bitmask (`2/4 done · skipped: Essays`) (§10.2) |
| `mock_stalled_apps.png` | Footer `Showing 1–16 of 318 · 162 selected` with 0 checked checkboxes | Clear selection on filter change; header checks page only; explicit `Select all N matching` (§9.3) |
| `mock_stalled_apps.png` | Zero `Unattributed` rows; names drift (`Campus Flyers` vs. `Campus Flyers (QR)`) | Canonical bucket registry names verbatim; always include `Unattributed` (§9.3) |
| `mock_stalled_apps.png` | `2d ago` sits ambiguously on `Idle > 48h` boundary | Exact hours `<72h` (`49h ago`) + UTC/tenant-TZ tooltip (§9.3) |
| `mock_stalled_apps.png` | Per-person `Opened` status (no timestamp, MPP-broken, violates S24) | **Permanently removed**; aggregate batch send stats only in `Overview → Contacts` (§9.3) |
| `mock_stalled_apps.png` | `sara.l@ucsd.edu` shows `Sent 1d ago` in active sendable list; unguarded export | Server-side `≥72h` cooldown + frequency cap + audited/formula-safe temporary CSV bridge (§9.4, §9.5) |

---

## Appendix A: Tenant Preset Configuration Matrix (Not Core Assumptions)

Core code consumes **schema/preset values**, never hardcoded hackathon strings:

| Config Slot | Cal Hacks Preset (`preset: "calhacks"`) | Non-Hive Fixture Tenant (`preset: "saas_launch"`) |
|---|---|---|
| **Top Tab (`program`)** | `Cal Hacks 14.0`, `AI Hackathon 2027`, `Club Recruitment` | `Q1 Launch`, `Webinar Series` |
| **Route 2 Label (`/incomplete`)** | `Stalled Apps` (enabled after `supports_stage_progress`) | **Hidden** (`supports_stage_progress: false`) |
| **Goal Stage (`is_terminal`)** | `Submitted` (post-event: `Checked in`) | `Signed Up` (repeat conversions allowed) |
| **Incomplete `progress_section`s** | `Profile`, `Short Essays`, `Resume`, `Team` (`4` total) | *(none)* |
| **Default `source_bucket`s** | `Campus Flyers (QR)`, `Instagram Bio & Stories`, `Email Blasts`, `Club Partners`, `Discord & Community`, `LinkedIn` | `Organic Search`, `Newsletter`, `Product Hunt`, `Partner Links` |
| **Bucket Group Sub-tabs** | `Offline / QR`, `Social`, `Email`, `Partners`, `Community` | `Search`, `Content`, `Partners` |
| **Controlled `angle` Vocab** | `prizes`, `founders`, `beginner-friendly`, `deadline`, `community` | `speed`, `pricing`, `case-study`, `demo` |
| **Controlled `format` Vocab** | `poster`, `hand-flyer`, `reel`, `story`, `carousel`, `email`, `post` | `banner`, `text-link`, `video`, `inline-cta` |
| **Decision-Blind Role Name** | `Admissions Reviewer` (mutex vs. `Outreach PII`) | *(not used — `decision_blindness: false`)* |
| **Verified Short Host** | DB-configured org binding (e.g., `go.<verified-domain>`) | Shared platform host (`<tenant-code>` global-unique per `host_id`) |
| **Default Labor Rate** | Editable `hourly_rate` snapshot per program (e.g., `$30.00/h`) | Optional (`null` if cash-only tenant) |
| **Connector Adapter** | `connectors/hive` (implements generic `conversion-sdk`) | `connectors/webhook-generic` (or CSV ingest) |
| **Cross-Cycle Key** | `series_key` (`cal_hacks`) w/ stable `subject_id` | Optional (`null` for one-off launches) |
