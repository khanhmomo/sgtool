# SGTool UI specification

## 1. Design direction

SGTool is a working tool for team leaders in the field, not a generic SaaS dashboard or online course. Preserve its established visual identity and learnability. The TL should immediately know what needs attention, where to act and whether data is current. Use visual summaries only where they help make an operational decision.

Inspect the live checkout and rendered UI before editing. The reference archive uses slate surfaces, white panels, blue actions, Lucide icons, shared `src/components/ui.tsx` and `src/lib/design.ts` tokens. Reuse actual button, input, table, dialog, badge, typography, spacing and focus patterns. Respect the existing color meaning in each context; do not make a green live indicator override event-status tokens everywhere. Color always has a label, icon or accessible equivalent.

- Compact, legible, consistent grouping. No oversized hero sections, unnecessary cards, decorative numbering, duplicate metrics, filler text, tooltips as the only explanation, or random empty chart space.
- Information hierarchy: state / relevant number → evidence → action. Show thresholds and units when they matter. Use tables for comparisons, small progress bars for fractions, timelines for sequence, and map layers for spatial information.
- One obvious primary action in each scope. Put bulk/destructive actions behind appropriate confirmation and preview. Prefer existing dialogs/drawers over new routes.
- Existing screens need not have the same layout. Retain their established interaction patterns unless the assigned task justifies a targeted change.
- Avoid adding icon-only actions without accessible names; use keyboard focus, meaningful tooltips, visible labels on ambiguous controls and legends on dense visuals. Avoid flashing or unnecessary animation; respect reduced motion.
- Use realistic data fixtures only in dev/tests/tutorial illustrations. Never seed fake production analytics. No data is different from zero; distinguish unknown, stale, failed, not applicable and not monitored.

### Authenticated light/dark theming

The authenticated application supports explicit Light and Dark Mode. Light remains the default and the approved light appearance is the reference; dark mode is an intentional operational palette, not an inversion or a license to redesign density, spacing, navigation or page layout. The header control is the compact icon button immediately left of the profile menu: Moon means dark is available, Sun means light is available. It needs an accessible action label, keyboard operation and equivalent mobile placement; do not add a theme tab or require a settings page.

Theme preference is per authenticated account and server-authoritative. Switching must be immediate and presentational: no full reload, no event refetch/autosave, no loss of editor text, selected day/shift, tab, rotation preview, map viewport, upload or drag state. Persist through the existing user PATCH only, coalesce rapid switching, and surface failure honestly without trapping the user or retrying forever.

The event workspace tab bar is the second level of a contiguous two-level header: it sits directly beneath the main header at rest and while scrolling, separated only by the existing 1px border — no empty intermediate strip. Its sticky offset comes from the measured `--sg-header-height`, never a hardcoded pixel value, because header height varies by breakpoint and font metrics. In dark mode the tab bar surface is opaque and stable regardless of what scrolls beneath it.

Use the centralized `--sg-*` semantic tokens and existing primitives. Dark status colors must preserve operational meanings and remain distinguishable with text/icons rather than color alone. User-selected tactic highlight colors are data: never rewrite them, and keep highlighted rows identifiable/readable in both themes. Instructional screenshots may remain light; do not fabricate dark versions. PDF/print output and public photographer surfaces are excluded absolutely: no inherited variables, classes, controls or visual changes, including when opened from a dark authenticated workspace. Portaled authenticated dialogs/menus/popovers must remain inside the scoped themed shell.

## 2. Protected interfaces

### Photographer site

No redesign, new tab, sign-in, personalized interface, notification, GPS tracking or extra submission workflow. Preserve `/e/[slug]`, `PublicEvent.tsx`, `HyroxPublicView` inside HyroxTactic, `SendGpx.tsx`, Camera Check forms, published tactic/day selection, maps, PDF links and mobile layout. Do not modify their DOM, labels, visual spacing or behavior to implement new TL features. Compare screenshots and exercise interactions with a representative outdoor, multiday and HYROX event. Fix security in compliance with the project rules, and review any unavoidable public impact before changes.

### Admin

Keep the approved Command Center grid: thin system strip, compact operational KPI row, Live Operations with timeline beneath on the left, fixed world map on the right, Action Required below left and Upcoming Operations below right. No desktop document scroll at supported sizes; each dense panel scrolls internally with a stable header. Desktop grid tracks shrink; do not force artificial equal-height content or stretch charts to fill space. Mobile page can scroll naturally.

The world map is a stable whole-world visualization: no zoom, drag, re-fit on selection, animated projection or cropping of continents. Fit the available area proportionally; maintain full world bounds including southern South America. Pins are interactive for selection/deep-link only. Navigation round-trips, updates, resizing, fullscreen changes and hidden→visible mounts must not break projection or reset selection unnecessarily. Use existing SVG implementation. No substitution with a map tile library.

Keep the System & Analytics views Overview, Performance, Infrastructure, Incidents & Errors, and Usage as represented by the live checkout. Each answers a different question. Keep detailed infrastructure diagnostics out of Command Center: it only needs system health summaries and actionable exceptions. Usage differentiates photographer/public-event traffic from authenticated TL traffic; do not conflate them, unique people, sessions and requests. Show measured coverage, period, freshness and limitations. No new overview cards without operational value.

## 3. TL navigation

Reuse the current event workspace tabs and URL state. Do not create a new landing dashboard, readiness/checklist tab, equipment tab, history page or additional feature tabs. The implemented outdoor-only **Operations** tab sits next to Tactic. Retain the current tabs (Briefing, Information, Team, Tactic, Operations, Course & Positions, Files, Checklist, Camera Check, Analysis and Settings) with existing role/event-type visibility and deep links. No new tab if equivalent functionality already exists.

| Location | New capability | Interaction |
|---|---|---|
| Information | Event readiness | Compact panel with requirement links |
| Operations | Outdoor race-day operational view | Selected day, timeline, current issues, expandable context |
| Tactic | History, Issues, Generate rotations (HYROX only) | Toolbar grouped with existing actions; drawer or dialog |
| Course & Positions | Planned vs submitted location; exports | Existing map layers and spot details |
| Events list | Duplicate | Existing overflow menu, selective dialog |
| Tutorial | Reference for TL workflows | Anchor navigation and accurate visuals |

Illustrative wireframes below specify information hierarchy, not pixel-exact UI, data or mandatory copy. Use live screens as the primary visual reference. Do not build a second independent component library.

## 4. Information — Event readiness

```text
Event readiness                       PLANNING*
 [3 / 4 requirements met]   [progress bar]    Automatic
 Team leader           ✓ Assigned               View →
 Roster                ✓ 8 assigned             View →
 Tactic staffing       ! 2 positions open       Fix  →
 Publication           ✓ Published              View →
 Advisory: 1 missing course detail               View →
```

*Illustrative wording only; actual badge must reflect authoritative status (Planning, Ready, Live, Completed, Archived). Use compact rows or an existing summary card. Show numerator/denominator of applicable blocking requirements; advisories have a separate label, not counted as failures. Show precise next action (e.g. Tactic → Day 2) with focus on the affected row. Existing Checklist remains distinct for custom TL tasks. No new manual checkbox simulator for lifecycle. Manual mode must be obvious and resumable via the existing authorized control. Show unknown timezone where relevant.

## 5. Operations — one daily workspace

Desktop shell should prioritize a single screen for key operational information, using existing content width. Stable header includes event status, event-local time (server-backed), selected day and date; clearly mark Today vs selected historical/future day. On mobile stack panels by action priority.

```text
 Operations             Day 2 of 4 · Sat 12 Dec   [‹] [Today] [›]
 LIVE · 10:42 event local time · UTC−06:00         data age 15s
 ┌─────────────┬─────────────┬──────────────┬──────────────────┐
 │ Coverage    │ Camera check│ Reported GPX │ Open issues      │
 │ 12/14 plan  │ 7/8 checks  │ 5/9 fixes    │ 2 require action │
 └─────────────┴─────────────┴──────────────┴──────────────────┘
 ┌───────────────────────────────┬───────────────────────────┐
 │ Schedule / current & next     │ Action required           │
 │ 09:30  First wave (planned)   │ ! Position unassigned     │
 │ 11:00  Next action (planned)  │ ! Missing report          │
 │ 12:30  ...                    │ [Open affected section]   │
 ├───────────────────────────────┴───────────────────────────┤
 │ Assignments by location          |  briefing / quick links │
 │ Add TL note or confirmation (explicit action)             │
 └───────────────────────────────────────────────────────────┘
```

Use only metrics with meaningful denominators from current data. Label planned coverage vs TL-confirmed deployment; never suggest live attendance or continuous whereabouts. Operations is outdoor-only: show relevant spot assignments, one-shot location and unknown accuracy/age, and reuse the existing Course & Positions view for detail without loading a second interactive map by default. HYROX and Fitness Indoor events do not use this Operations tab; their existing Tactic, Analysis and Camera Check workflows remain the operational interfaces. Hide nonapplicable widgets entirely.

Display a compact severity-sorted action list; deep-link to Team, Tactic, Camera Check, or Course & Positions with appropriate date/filter. Use existing Checklist items when operationally relevant, not a parallel copy. TL-only notes/confirmations carry a timestamp and actor. Editing them must be intentional, not triggered by viewing the page. Operations remains an outdoor race-day workspace; it is not an official post-event reporting surface.

## 6. Tactic enhancements

### History and recovery

Use a compact toolbar action opening a right drawer (desktop) or full-width mobile sheet. Top controls: scope (day/section), list of revisions with author/time/reason, selected revision. Display changed rows with field-level before/after and count; unchanged rows hidden by default. A clear Restore preview states which scope will change, whether current public visibility would be affected and what remains untouched; primary apply only after confirmation. Preserve existing publication flags. Show stale/conflict with Reload/review, not automatic overwrite. Undo/redo scope is clear; disable when unsafe. Keep history private.

### Issues

Toolbar summary can be an icon with text and count, e.g. Issues 3. In drawer group by conflict, warning, suggestion with a legend. Each row contains exact issue, day/shift/row context and Go to row action. Explain missing evidence instead of presenting uncertain issues as definite. No giant error banner on every row or speculative red states. Existing table highlighting should remain distinguishable from issue color.

### Generate rotations

HYROX only (subject to actual supported templates). Dialog flow: Configure → Review, without creating a wizard route. Show eligible roster, target shifts, locks, constraints and selected template. Preview using existing tactic-grid visual language; highlight only changed cells. Show unsatisfied hard constraints and rationale; disable apply if invalid. Soft preferences and projected workload are advisory. Apply requires an explicit action, version reconciliation and history snapshot. Already-published day warning must be visible. Keep existing manual editing and highlight colors intact.

The Configure stage displays "Station changes between shifts — Required" as a mandatory hard constraint, never as a toggleable preference; generated rotations guarantee zero same-day primary station repetitions and the Review stage explicitly confirms this before Apply. Infeasible configurations (conflicting locks, qualifications or staffing) must surface blocking errors identifying the affected photographers, dates, stations and shifts rather than silently relaxing the rule. The Configure stage includes a compact **Working Hours & Difficulty** section. Defaults must be usable without mandatory data entry; advanced event timing, shift handover, station coverage windows, progression ratios, day overrides, difficulty overrides, difficulty weights and the explicitly labelled preliminary break allowance expand in place. The advanced station table includes Farmers Carry and LS Arch with an explicit outside-primary-rotation label so their manual-work assumptions can be reviewed without generating primaries there. Copy must call these editable planning assumptions, never validated HYROX athlete-timing measurements. This private configuration autosaves through the normal serialized workspace save queue (debounced, flushed on close, with a manual save-now control); no separate save step is required before generating. Changing timing, difficulty or other workload-relevant inputs after a preview invalidates that preview because the solver input itself changed — regeneration is then required before Apply — but the act of saving assumptions never invalidates a preview on its own.

The Review stage must include an event-level fairness comparison before Apply: average/range/spread of estimated working hours, relative workload range, consecutive-day and same-day repetition counts for the current tactic versus the generated proposal, computed through the identical calculation and scope. An incomplete pre-existing tactic must be flagged as an unreliable baseline — missing assignments are never presented as low workload. Disclosed soft fairness targets (spread within 60 minutes, relative workload within 95–105%, zero consecutive-day repetitions) show achieved/unmet/insufficient-data states without implying guarantees. The Review stage must also include the photographer workload table before Apply: net working hours after applicable breaks, deviation from the comparable-team average, difficulty-weighted score with relative percentage, hard-station count, consecutive-day repeats and other repeats as separate columns, status and sort controls (hours, relative workload, hard stations, consecutive repeats, other repetitions, name). Photographers expand to per-day/per-shift breakdowns with estimated working windows, gross duty span, net time, break, cover, rostered LS time, difficulty, explicit repetition explanations naming station/kind/day/shift occurrences, estimation and incomplete-data reasons. Calculation assumptions remain available in a compact expandable disclosure. Summary cards show comparable average/min/max/spread and completeness separately from incomplete jumper or availability-limited rows. Desktop uses a horizontally contained table; narrow viewports use cards. Do not invent a universal fairness threshold or present workload score as measured fatigue; relative workload indicators describe the heaviness of the assigned tactic, never photographer quality.

HYROX Analysis uses the same workload table and assumptions for manually edited tactics. It is read-only analysis, not a second generator or competing calculation. Rostered LS assignments count toward net time but are unscored for difficulty because the difficulty scale describes photography work; this limitation must be disclosed rather than hidden.

### Editor overlays

Color palette and other popovers must not clip behind table cells, sticky headers or panel overflow. Use existing portal/positioning primitives if suitable, measure available space, flip above/below and clamp to viewport. Support Escape, outside click, focus return and keyboard choice. Test near bottom/right edges, while scrolling, at mobile width and zoom. Do not change photographer highlight rendering.

## 7. Team, course and event duplication

**Team equipment:** SG-11 is skipped. Keep the existing roster equipment fields as factual input for Station Fit, Tactic Intelligence and rotation preferences; do not add a company-inventory readiness table, confirmation workflow, equipment leaderboard or personal profile.

**Course & Positions:** layer toggles for course, planned spots, latest submitted hand/LS fix and approved TL-only access points. Existing map style, geometry, elevation and spot list stay intact. Match marker/line types with a visible legend. On selection show spot, role, source, distance/accuracy where measured and submitted timestamp. No label of live location; distinguish not submitted vs stale, and never draw a fake track. Preserve zoom controls appropriate to this existing interactive course map (unlike the fixed admin world map).

**Duplicate:** Events overflow → dialog. Name/date fields, selectable sections, preview relative days and dependencies, explicit exclusion of live activity and publication. Clear summary before Create. Handle pending, failure, cancel and duplicate clicks without multiple events. On success go to new event; do not silently redirect before write confirmed.

## 8. Field use and exports

Distinguish server-acknowledged saves from pending or failed writes, and surface conflicts honestly. Do not pretend a map, network resource or unavailable evidence works. SGTool does not provide a bundled offline event pack, offline cache or post-event report: the supported offline references are the existing tactic PDF, per-day HYROX tactic PDFs and hotel PDF. Printable/downloadable output must include relevant event day/timezone context, avoid truncated columns or raw JSON, remain limited to authorized users and never expose private TL-only data publicly.

## 9. Tutorial page

Treat tutorial as an on-demand reference, not a learning center. Existing tutorial route stays. Use section anchors by workflow with a sticky desktop contents column (mobile compact index). Sections have action title, short step list, authentic UI screenshot or faithful illustration, optionally one small annotated highlight and a concise troubleshooting note. Do not create courses, lessons, progress %, certificates, levels, gamification, locked chapters or forced navigation. Recheck each visual against current TL UI and supported event type. Use safe fixture data and mask real identifiers, tokens, contacts and locations. Interactive examples are isolated previews; never cause actual writes, GPS, email or AI calls.

## 10. Responsive, data and accessibility acceptance

Test real browser at 1280×720, 1440×900, 1920×1080, 2560×1440 and mobile 390×844 plus 320–360 px where feasible. Check normal and fullscreen Command Center, long names, empty and dense data, errors, slow responses, modal positioning, keyboard navigation and 200% zoom. Respect existing desktop classes when adding mobile behavior, as AGENTS.md says.

- Command Center desktop: no document-level vertical or horizontal overflow. Panels may scroll within. The full map persists after navigation, resizing, filtering and refresh.
- TL pages: no horizontal document scroll; sensible vertical scroll when content needs it. Keep key status and primary action prominent. Existing dense tactic grid may use its own established internal scrolling; do not break or redesign it. Responsive tables become compact rows or show only useful columns with detail disclosure where appropriate.
- Mobile: no clipped palette, tiny hit targets, hidden action, awkward text wrapping or unavailable tooltip-only information. Prefer concise labels and natural wraps over unreadable truncation; ellipsize long identifiers only with accessible full value. No column forced to overflow because of a single string.
- Avoid fixed heights that hide content; use flex/grid min-width/min-height correctly. Maintain scroll and selected state while background updates. Avoid layout shifts and skeletons when fresh cached data is available.
- Timings and counts reflect real data, with unit, date window, source or freshness as appropriate. Explicit empty/unknown/stale/error/no-permission states. Retry/refresh must be functional. No placeholder metric cards solely to fill a gap.
- Preserve server/client markup and event civil dates, use existing trusted clock and timezone helpers. Avoid expensive per-card fetches or continuous polling; prefer existing SWR/cache and bounded queries.
- Use before/after screenshots and a short behavioral checklist. Do not claim desktop checks passed from CSS inspection alone. Compare protected photographer and admin surfaces for regression before sign-off.
