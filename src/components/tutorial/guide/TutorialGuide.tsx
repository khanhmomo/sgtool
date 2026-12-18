"use client";

import dynamic from "next/dynamic";
import { DocsNav, DocImage, MarkList, Section, Sub, type NavGroup } from "@/components/tutorial/guide/docs";
import { Tip, Warning, Note, Advanced, Flow, FlowNode, FlowArrow, Comparison } from "@/components/tutorial/visuals";

const PublishDemo = dynamic(() => import("@/components/tutorial/demos/PublishDemo"), {
  loading: () => <div className="h-64 animate-pulse rounded-xl bg-slate-100" />,
});

export const NAV_GROUPS: NavGroup[] = [
  {
    group: "Getting started",
    items: [
      { id: "start", label: "Account & autosave" },
      { id: "events", label: "Events & navigation" },
    ],
  },
  {
    group: "Creating events",
    items: [
      { id: "create", label: "Create an event" },
      { id: "types", label: "Event types" },
      { id: "workspace", label: "Workspace tabs" },
      { id: "lifecycle", label: "Status & lifecycle" },
    ],
  },
  {
    group: "Preparing the event",
    items: [
      { id: "briefing", label: "Briefing" },
      { id: "info", label: "Venue, hotels & rooms" },
      { id: "team", label: "Team & CSV import" },
      { id: "checklist", label: "Checklist & Bookshelf" },
    ],
  },
  {
    group: "Tactics",
    items: [
      { id: "tactic-outdoor", label: "Outdoor tactic" },
      { id: "tactic-hyrox", label: "HYROX tactic" },
      { id: "tactic-fitness", label: "Fitness Indoor" },
    ],
  },
  {
    group: "Course & files",
    items: [
      { id: "course", label: "Course & Positions" },
      { id: "files", label: "Files & visibility" },
    ],
  },
  {
    group: "Sharing & race day",
    items: [
      { id: "sharing", label: "Sharing & publishing" },
      { id: "camera-check", label: "Camera check" },
      { id: "send-gpx", label: "Send GPX" },
      { id: "settings", label: "Settings" },
      { id: "tips", label: "Search & tips" },
    ],
  },
];

// plain-text per section for the nav filter
export const SEARCH_INDEX: Record<string, string> = {
  start: "login account acronym autosave saving indicator error",
  events: "events list filters sort dashboard ownership co-leaders",
  create: "new event create name type organizer dates location best-of",
  types: "hyrox fitness indoor outdoor ironman marathon trail bike obstacle editor differences",
  workspace: "tabs briefing information team tactic course files checklist camera settings photographer view copy link",
  lifecycle: "status planning ready live completed archived automatic manual override timezone",
  briefing: "markdown welcome note preview bookshelf template import",
  info: "venue address google maps meeting point hotel accommodation room assignments drag chips",
  team: "roster photographer acronym equipment cameras lenses csv import duplicate merge",
  checklist: "checklist groups progress card memory bookshelf templates",
  "tactic-outdoor": "spot table date tabs categories call time day note copy day ironman skeleton publish reorder arrival lens",
  "tactic-hyrox": "shifts stations skierg wall ball cover jumper ls local support breaks break schedule switch rotation analysis",
  "tactic-fitness": "fitness indoor station template ls column",
  course: "gpx kmz course legs positions map elevation copy km coordinates pre-spots scouting",
  files: "upload files pdf visibility hidden eye preview category",
  sharing: "share link publish photographer view rotate revoke visibility",
  "camera-check": "camera check clock sync challenge code validation accept deny review submission",
  "send-gpx": "gps check-in hand camera light sensor ls spot log accuracy",
  settings: "event details status co-leaders team leaders share rotate revoke delete danger zone ownership",
  tips: "global search mistakes troubleshooting save failed conflict best practice",
};

export default function TutorialGuide() {
  return (
    <div className="flex flex-col lg:flex-row lg:items-start lg:gap-8">
      <DocsNav groups={NAV_GROUPS} searchIndex={SEARCH_INDEX} />

      <div className="min-w-0 max-w-5xl flex-1 space-y-10 pb-10">
        {/* ═══ GETTING STARTED ═══ */}
        <Section id="start" title="Account & autosave" intro="SGTool is where you prepare events and share them with your photographers. Two things to know before anything else.">
          <div className="space-y-3 text-sm leading-relaxed text-slate-600">
            <p>
              <b>Your acronym</b> (e.g. <b>AKT</b>) is your identity across the tool — it is what you assign to
              spots in the tactic, what photographers see next to names, and what they type for camera checks
              and GPS check-ins.
            </p>
            <p>
              <b>Everything autosaves.</b> There is no save button anywhere in the event workspace. Every change
              is written about a second after you stop typing. Watch the tab bar:
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5">
              <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-bold text-blue-600">Saving…</span>
              <span className="ml-2 text-xs text-slate-500">a change is being written — disappears when stored</span>
            </div>
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5">
              <span className="rounded bg-red-100 px-1.5 py-0.5 text-[11px] font-bold text-red-600">Save failed</span>
              <span className="ml-2 text-xs text-red-700">your last change did not reach the server — check connectivity before editing on</span>
            </div>
          </div>
          <Tip>
            Co-leaders can edit the same event simultaneously — the workspace refreshes itself every few
            seconds with their changes, and field-level merging means editing the roster while a co-leader
            edits the tactic does not collide.
          </Tip>
        </Section>

        <Section id="events" title="Events & navigation" intro="The events list is your home base: upcoming first, completed and archived below, with search, status filters, and sorting.">
          <DocImage
            shot="events-list"
            caption="Events — each card shows the date, type, location, status badge, and team acronyms. New event creates one."
            priority
          />
          <div className="space-y-2 text-sm leading-relaxed text-slate-600">
            <p>
              <b>Ownership and co-leaders.</b> The event creator is the owner; co-leaders added in Settings get
              full edit access. Your dashboard shows everything you own or co-lead.
            </p>
            <p>
              The magnifier in the top navigation is <b>global search</b> across event names, locations, and
              organizers — the fastest way back to an event when you manage many.
            </p>
          </div>
        </Section>

        {/* ═══ CREATING EVENTS ═══ */}
        <Section id="create" title="Create an event" intro="Events → New event. Only the name is required — but type, dates, and location decide how the whole workspace behaves.">
          <DocImage
            shot="event-new"
            caption="The creation form. Everything here remains editable later in the workspace Settings tab."
            marks={[
              { n: 1, x: 24, y: 34 },
              { n: 2, x: 24, y: 43 },
              { n: 3, x: 24, y: 71 },
            ]}
          />
          <MarkList items={[
            "<b>Type</b> — the most important choice: it decides the tactic editor and whether the event has a course map.",
            "<b>Start / end date</b> — always set the end date for multi-day events. The tactic seeds one tab per date, and the lifecycle engine uses it to know when the event ends.",
            "<b>Previous-year best-of</b> — optional Sportograf gallery link, shown to photographers as a reference.",
          ]} />
          <Warning>
            Event statuses flip at midnight <b>in the event’s own timezone</b>. For the engine to know that
            timezone, the event needs coordinates somewhere — the venue Google Maps link in the Information
            tab is the easiest source. Without coordinates the engine cannot tell which midnight is right
            and stays conservative.
          </Warning>
        </Section>

        <Section id="types" title="Event types" intro="One event type — three very different planning tools. This table is the whole decision.">
          <Comparison
            columns={["Outdoor (IRONMAN, Marathon…)", "HYROX", "Fitness Indoor"]}
            rows={[
              { label: "Tactic editor", values: ["Spot table with date tabs & categories", "Shift/station tables per day", "Spot table + station template"] },
              { label: "Course & Positions tab", values: [true, false, false] },
              { label: "Rotation Analysis tab", values: [false, true, false] },
              { label: "Send GPX for photographers", values: [true, false, false] },
              { label: "Local support (LS) crew", values: [false, "LS zones + LS Arch station", "LS column per row"] },
              { label: "Generators", values: ["IRONMAN skeleton", "Stations pre-built + break matrix", "Station 1–10 + Finish + Hero Wall"] },
            ]}
          />
          <Note>
            HYROX Youngstars uses kid-named stations and hides the switch schedule and break matrix — breaks
            are edited directly in the tactic. Obstacle races use date tabs even for single-day events.
            Bike races automatically add course positions into the tactic.
          </Note>
          <Warning>
            Pick the type carefully — switching it later keeps your data but changes which editor interprets
            it. An outdoor spot table does not translate into a HYROX shift plan.
          </Warning>
        </Section>

        <Section id="workspace" title="The workspace" intro="Every event opens into the same tabbed workspace. Some tabs depend on the event type: Course & Positions is outdoor-only, Analysis is HYROX-only.">
          <DocImage
            shot="workspace-tabbar"
            caption="The workspace header — tabs, Copy event link, and the blue Photographer view button that opens the shared page exactly as your team sees it."
          />
          <div className="overflow-hidden rounded-lg border border-slate-200">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <th className="px-3 py-2">Tab</th>
                  <th className="px-3 py-2">What it holds</th>
                </tr>
              </thead>
              <tbody>
                {[
                  ["Briefing", "The welcome note photographers read first — Markdown with live preview."],
                  ["Information", "Venue details, hotels, and the room assignment board."],
                  ["Team", "The photographer roster: acronyms, roles, contacts, equipment. Build this first — the tactic references these acronyms."],
                  ["Tactic", "The shooting plan: who stands where, when. The heart of race preparation."],
                  ["Course & Positions", "GPX course map, photographer positions, live field GPS log. Outdoor only."],
                  ["Files", "Uploads with per-file photographer-visibility toggles."],
                  ["Checklist", "Grouped to-do lists with progress."],
                  ["Camera check", "Photographer clock-sync submissions and validation results."],
                  ["Analysis", "HYROX only — duplicate-station rotation review."],
                  ["Settings", "Event details, status, co-leaders, share link, danger zone."],
                ].map(([t, d]) => (
                  <tr key={t} className="border-b border-slate-100 last:border-0">
                    <td className="px-3 py-2 font-semibold text-slate-800">{t}</td>
                    <td className="px-3 py-2 text-slate-600">{d}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Note>
            Your last-used tab per event is remembered when you reopen it, and you can deep-link a tab with
            the <code className="rounded bg-slate-100 px-1">?tab=</code> URL parameter.
          </Note>
        </Section>

        <Section id="lifecycle" title="Status & lifecycle" intro="Statuses move automatically using the event’s own dates and timezone — you rarely touch them.">
          <Flow>
            <FlowNode>PLANNING</FlowNode>
            <FlowArrow label="roster + spots staffed + published" />
            <FlowNode tone="accent">READY</FlowNode>
            <FlowArrow label="event starts" />
            <FlowNode tone="warn">LIVE</FlowNode>
            <FlowArrow label="last day ends" />
            <FlowNode tone="success">COMPLETED</FlowNode>
          </Flow>
          <ul className="space-y-2 text-sm leading-relaxed text-slate-600">
            <li><b>READY is earned, not set</b> — the engine checks a real roster exists, every tactic spot is staffed, and all operational days are published. If it does not flip, one of those is missing.</li>
            <li><b>LIVE overrides everything</b> — once the event period begins the event goes live even if preparation is incomplete.</li>
            <li><b>ARCHIVED is manual and final</b> — archive finished events to keep the dashboard clean; the engine never touches them.</li>
            <li><b>Manual override</b> — deliberately changing the status in Settings pins it: the engine keeps evaluating but never writes over your decision, until you press <b>Resume automatic</b>.</li>
          </ul>
        </Section>

        {/* ═══ PREPARING ═══ */}
        <Section id="briefing" title="Briefing" intro="The first thing photographers read on the shared page — one Markdown text with a live preview.">
          <DocImage
            shot="briefing"
            caption="Editor on top, live preview below — exactly what photographers see."
            marks={[
              { n: 1, x: 20, y: 14 },
              { n: 2, x: 60, y: 14 },
              { n: 3, x: 20, y: 62 },
            ]}
          />
          <MarkList items={[
            "Write in Markdown: <code># headings</code>, <code>- bullets</code>, <code>**bold**</code>, <code>[links](url)</code>.",
            "<b>Import from Bookshelf</b> — drop in a saved template instead of rewriting the same briefing every race.",
            "The preview renders what photographers see. The briefing has no publish toggle — it is visible as written.",
          ]} />
          <Warning>
            The briefing is visible to photographers the moment it is written. Do not paste draft internal
            notes here — use the tactic’s day note or your checklist for those.
          </Warning>
        </Section>

        <Section id="info" title="Venue, hotels & rooms" intro="Everything logistical: the venue, and one or more hotels with the room assignment board.">
          <DocImage
            shot="info-venue"
            caption="The Information tab — venue card, hotel cards, and per-hotel room boards."
            marks={[
              { n: 1, x: 13, y: 12 },
              { n: 2, x: 13, y: 51 },
              { n: 3, x: 13, y: 77 },
              { n: 4, x: 75, y: 47 },
            ]}
          />
          <MarkList items={[
            "<b>Venue</b> — name, address, Google Maps link, meeting point, parking, access instructions. The Maps link also gives the event coordinates used for timezone-aware statuses.",
            "<b>Hotels</b> — check-in/out, booking reference, breakfast, parking. Add several with + Hotel.",
            "<b>Room board</b> — drag acronym chips into rooms (tap-to-pick then tap-a-room on touch). Photographers see their room and roommates on the shared page.",
            "<b>Hotel PDF</b> — a clean printable accommodation sheet for front desks and travel coordinators.",
          ]} />
          <Warning>
            A photographer can only occupy <b>one room across all hotels</b> of the event — assigning someone
            in hotel B silently removes them from hotel A. Intentional, but it surprises new TLs.
          </Warning>
        </Section>

        <Section id="team" title="Team & CSV import" intro="The roster is the foundation — everything in the tactic references these acronyms. Build it before anything else.">
          <DocImage
            shot="team"
            caption="The roster: acronym, name, contacts, role, vehicle — and the equipment icon per row."
            marks={[
              { n: 1, x: 8, y: 20 },
              { n: 2, x: 30, y: 8 },
              { n: 3, x: 88, y: 20 },
            ]}
          />
          <MarkList items={[
            "<b>Acronym</b> — short, unique, uppercase (max 6 characters). This is what photographers type for camera check and Send GPX. Leave it blank and the tool auto-derives one from initials — always set real ones for your team.",
            "<b>Import from CSV</b> — builds the whole roster, including equipment, in one step.",
            "<b>Equipment icon</b> — tap to see the member’s cameras and lenses. Equipment comes from the CSV; it is not typed by hand.",
          ]} />
          <Sub title="CSV import rules">
            <ul className="space-y-1.5 text-sm leading-relaxed text-slate-600">
              <li>• Header row with an <b>Acronym</b> column is required — without it the import stops with an error.</li>
              <li>• Recognized columns: First/Last Name, Email, Phone, Cameras, Lenses, Flashes, Has remote camera. Comma- and tab-separated files both work.</li>
              <li>• <b>Duplicates merge instead of duplicating:</b> a row matching an existing member by acronym, name, or email merges its equipment into the existing row. Re-importing the office’s final sheet before race week is safe.</li>
              <li>• The result message reports exactly what happened: “Imported N photographers, updated equipment for M existing members — saved automatically”.</li>
            </ul>
          </Sub>
          <Tip>
            For HYROX events the equipment matters beyond reference: the Station fit matrix uses lens data
            to rate every photographer against every station.
          </Tip>
        </Section>

        <Section id="checklist" title="Checklist & Bookshelf" intro="Operational to-do lists per event — and your personal template library that ends repetitive typing.">
          <div className="grid gap-4 xl:grid-cols-2">
            <DocImage shot="checklist" caption="Checklist — grouped cards with a progress bar." />
            <DocImage shot="bookshelf" caption="The Bookshelf — reusable templates by category." />
          </div>
          <ul className="space-y-2 text-sm leading-relaxed text-slate-600">
            <li><b>Groups</b> — the classic split is PRE-EVENT / RACE DAY / POST-EVENT, but names are free-form. Tick items off; the progress bar tracks completion.</li>
            <li><b>Card checklist</b> — one click creates a checklist pre-filled with one item per roster member, for tracking copied memory cards at the end of the day.</li>
            <li><b>Import from Bookshelf</b> — applies a saved checklist template as real checklist cards.</li>
            <li><b>The Bookshelf</b> (top navigation) holds your templates by category: Briefing, Tactic, Guide, Checklist, Note, HYROX breaks. Importing always copies — editing the event never modifies the template.</li>
          </ul>
          <Tip>
            After your first well-run event, harvest it: save the briefing text, the checklists, and the
            HYROX break windows into the Bookshelf. The next event starts half-finished.
          </Tip>
        </Section>

        {/* ═══ TACTICS ═══ */}
        <Section id="tactic-outdoor" title="Outdoor tactic" intro="The shooting plan for outdoor events: a table of spots — where each photographer stands, when they arrive, which lens they carry.">
          <DocImage
            shot="tactic-outdoor"
            caption="The tactic tab of a two-day IRONMAN 70.3 — date tabs, categories, publish toggle, and the spot table."
            marks={[
              { n: 1, x: 59, y: 11 },
              { n: 2, x: 11, y: 16.7 },
              { n: 3, x: 20, y: 20.6 },
              { n: 4, x: 14, y: 24.5 },
              { n: 5, x: 37, y: 32 },
              { n: 6, x: 22, y: 32 },
              { n: 7, x: 20, y: 71 },
            ]}
          />
          <MarkList items={[
            "<b>Publish toggle</b> — per day-tab. Saturday can be live for photographers while Sunday is still being planned.",
            "<b>Date tabs</b> — multi-day events auto-create one per date. + Tactic re-adds a removed date or creates a custom named tab (“100K”). Pencil/× rename or remove a tab; removing deletes its rows.",
            "<b>Copy day from…</b> — clones another tab’s full plan into the active one. The fastest way to build day 2.",
            "<b>Categories</b> — the main table is “Race”; + Category adds parallel tables like “Kids race” inside the same day.",
            "<b>Photographer</b> — select from the roster; comma-separate several acronyms for multi-shooter spots. An acronym not on the roster flags amber — never ignore it.",
            "<b>Spot</b> — free text, or pick a course position: the row links to the exact map pin automatically.",
            "<b>Day note &amp; call time</b> — per tab. General notes below go to the photographer page as an amber banner.",
          ]} />
          <Sub title="Details that matter">
            <ul className="space-y-1.5 text-sm leading-relaxed text-slate-600">
              <li>• <b>IRONMAN skeleton</b> (IRONMAN types) pre-fills the classic 11 spots from Swim In to Finish Backdrop — adjust, don’t start from zero.</li>
              <li>• Reorder rows with the arrows — photographers read top-to-bottom as the race timeline. Row colors are for your scanning comfort and carry over to their view.</li>
              <li>• “N spots still unassigned” blocks the automatic READY status — unstaffed rows are an incomplete plan.</li>
              <li>• <b>Tactic PDF</b> generates a print-ready version — the fallback when phones die at the venue.</li>
            </ul>
          </Sub>
        </Section>

        <Section id="tactic-hyrox" title="HYROX tactic" intro="HYROX is a different game: stations inside an arena, one or two shifts per day, covers, local support crew, and planned rotations.">
          <Flow>
            <FlowNode tone="accent">Day — published separately</FlowNode>
            <FlowArrow />
            <FlowNode>Shift — 1–2 per day</FlowNode>
            <FlowArrow />
            <FlowNode>Stations — SkiErg → Wall Ball, Finish, Hero Wall, LS Arch</FlowNode>
            <FlowArrow />
            <FlowNode tone="success">Photographers · Cover · LS</FlowNode>
          </Flow>
          <DocImage
            shot="hyrox-shift1"
            caption="One shift’s station table — the real editor, captured from a live event. Each shift is a complete table like this."
            marks={[
              { n: 1, x: 91, y: 4 },
              { n: 2, x: 32, y: 16 },
              { n: 3, x: 88, y: 16 },
              { n: 4, x: 42, y: 81 },
              { n: 5, x: 62, y: 16 },
            ]}
          />
          <MarkList items={[
            "<b>Break template…</b> — apply saved break windows from your Bookshelf to the whole shift in one step.",
            "<b>Photographers</b> — drag acronym chips from the team pool into station cells (or tap-to-assign). A photographer cannot be in two stations within one shift — the editor enforces it. Green = assigned.",
            "<b>Cover</b> — blue chips: jumpers covering a station during breaks. Cover never triggers rotation alerts.",
            "<b>LS</b> — amber chips: local support crew, typed free-form. Not team members — they never trigger rotation analysis alerts.",
            "<b>Break schedule ↓</b> — stations 1–3 open the shared break matrix instead of inline breaks.",
          ]} />
          <ul className="space-y-1.5 text-sm leading-relaxed text-slate-600">
            <li>• <b>Day selector + publish toggle</b> sit above the tables — one plan per event date, published independently. Saved days outside the event range stay visible (amber) so nothing is silently lost.</li>
            <li>• <b>Copy from…</b> on a shift clones another shift’s full assignment table — the fastest way to build shift 2.</li>
            <li>• <b>Farmers Carry and LS Arch</b> are external stations — the whole row is an LS drop zone; no cover or breaks apply.</li>
          </ul>
          <Sub title="Breaks">
            <DocImage
              shot="hyrox-break-edit"
              caption="The break matrix editor for stations 1–3 — opened with Edit breaks below the station tables, or the Break schedule ↓ links."
            />
            <ul className="space-y-1.5 text-sm leading-relaxed text-slate-600">
              <li>• <b>Stations 4+</b> — inline break time ranges on the row; jumpers from the Cover column fill in.</li>
              <li>• <b>Stations 1–3 (SkiErg, Sled Push, Sled Pull)</b> — self-covered through the shared <b>break schedule matrix</b>: windows plus who covers whom, with a fast generator (start time + duration → windows).</li>
              <li>• <b>Break templates</b> — save recurring windows to your Bookshelf and apply them per shift in seconds.</li>
            </ul>
            <Note>
              There is no US/international template switch — the self-managed stations 1–3 matrix plus jumper
              cover for later stations is how SGTool models both styles. Youngstars hides the matrix and
              switch schedule entirely.
            </Note>
          </Sub>
          <Sub title="Switch schedule">
            <DocImage
              shot="hyrox-switch"
              caption="The switch schedule below the station tables — rotation groups with a station per slot."
            />
            <p className="text-sm leading-relaxed text-slate-600">
              Rotation groups model mid-race moves — ordered photographer names with a station per slot:
              “Photo 1 moves to Photo 2’s station”. Separators (“Round 2”) divide rounds. Photographers see
              the result as a compact table on their page.
            </p>
          </Sub>
          <DocImage
            shot="hyrox-analysis"
            caption="The Analysis tab — duplicate-station review across all days and shifts."
          />
          <div className="space-y-2">
            <div className="flex gap-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-[13px] text-red-900">
              <span className="mt-0.5 h-3 w-3 shrink-0 rounded-full bg-red-500" />
              <span><b>Red — consecutive days.</b> Same photographer, same station, two or more days in a row. High priority.</span>
            </div>
            <div className="flex gap-3 rounded-lg border border-orange-200 bg-orange-50 px-3.5 py-2.5 text-[13px] text-orange-900">
              <span className="mt-0.5 h-3 w-3 shrink-0 rounded-full bg-orange-400" />
              <span><b>Orange — non-consecutive repeats.</b> Often acceptable for specialists — review.</span>
            </div>
            <div className="flex gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[13px] text-amber-900">
              <span className="mt-0.5 h-3 w-3 shrink-0 rounded-full bg-amber-400" />
              <span><b>Yellow — same-day shift repeats.</b> Sometimes intentional for key stations.</span>
            </div>
          </div>
          <Advanced title="Station fit — the equipment-aware matrix">
            The collapsible Station fit card cross-references every roster member’s lenses against every
            station: green when their glass covers it well, yellow when marginal, red when unsuitable —
            aperture-aware for Finish and Hero Wall. Use it while assigning instead of guessing.
          </Advanced>
        </Section>

        <Section id="tactic-fitness" title="Fitness Indoor" intro="The middle ground: the outdoor-style date-tab tactic with indoor adaptations.">
          <ul className="space-y-2 text-sm leading-relaxed text-slate-600">
            <li><b>Station template</b> — one click generates Station 1–10, Finish, and Hero Wall rows.</li>
            <li><b>LS column</b> — every row gets a local-support crew picker; indoor fitness events lean heavily on local crew.</li>
            <li>No course map, no spot-position dropdown, no arrival/finish columns — and date tabs are fixed to the event’s dates (no renaming or custom tabs).</li>
          </ul>
          <Note>
            If your event needs shifts, covers, and rotations, it is a HYROX-type operation — Fitness Indoor
            deliberately stays with the simpler model.
          </Note>
        </Section>

        {/* ═══ COURSE & FILES ═══ */}
        <Section id="course" title="Course & Positions" intro="Outdoor events only: the official course, your photographer positions, and the live field GPS log — on one map.">
          <DocImage
            shot="course"
            caption="Course & Positions — legs on the map, the position list with km values, and the photographer GPX log."
            marks={[
              { n: 1, x: 80, y: 6.5 },
              { n: 2, x: 10, y: 71 },
              { n: 3, x: 10, y: 81 },
            ]}
          />
          <MarkList items={[
            "<b>Upload GPX / Import KMZ</b> — legs render with distance and elevation profiles. Multiple files merge; KMZ placemarks become pre-spots.",
            "<b>Positions</b> — Place on map, or paste a Google Maps link. The tool reports exactly which leg and kilometer each position sits on, and warns when it is measurably off-course.",
            "<b>Photographer GPX log</b> — race-day check-ins appear live under their spot: coordinates, accuracy, on-course status, time.",
          ]} />
          <ul className="space-y-1.5 text-sm leading-relaxed text-slate-600">
            <li>• <b>Copy KM info / Copy coordinates</b> — one-click text for the office system and photographer messages.</li>
            <li>• Loop courses offer multiple distances per position — pick the right ones.</li>
            <li>• <b>Pre-spots</b> are extra landmarks (parking, entrances) that are not shooting positions; “Add to positions” promotes one when plans change.</li>
            <li>• Positions carry Draft/Confirmed status, and scouting photos attach internally — photographers never see them.</li>
            <li>• In the tactic’s spot dropdown, positions link the row to the exact pin — photographers get a maps link to precisely where they stand.</li>
          </ul>
          <Warning>
            Deleting a position also strips it from tactic rows referencing it — check the tactic afterwards.
          </Warning>
        </Section>

        <Section id="files" title="Files & visibility" intro="Every document the event needs — with a per-file audience switch.">
          <DocImage
            shot="files"
            caption="The Files tab — upload with a category, then decide per file who sees it."
            marks={[
              { n: 1, x: 20, y: 15 },
              { n: 2, x: 80, y: 45 },
            ]}
          />
          <MarkList items={[
            "<b>Upload</b> — PDFs, images, and GPX with a category (course/map, briefing, venue, hotel, scouting) and optional description.",
            "<b>Eye toggle</b> — green eye means photographers see it; dimmed with a struck-through eye means internal only (the whole row fades). Photographers preview PDFs and images directly on their phones.",
          ]} />
          <Warning>
            Hidden files are never sent to the photographer page — server-enforced, not cosmetic. But the
            reverse matters too: anything visible is public to anyone with the link. Treat visibility as a
            publication decision.
          </Warning>
        </Section>

        {/* ═══ SHARING & RACE DAY ═══ */}
        <Section id="sharing" title="Sharing & publishing" intro="One link for the whole team — and per-tab publish control over what it shows.">
          <p className="text-sm leading-relaxed text-slate-600">
            Flip the switches: the photographer page on the right updates exactly the way the real shared
            page does. Only published tactic tabs and visible files ever appear — hidden content is not
            visually hidden, it is never sent.
          </p>
          <PublishDemo />
          <DocImage
            shot="photographer-view-top"
            caption="The photographer page — what your team actually opens on their phones."
          />
          <Sub title="Managing the link (Settings tab)">
            <ul className="space-y-1.5 text-sm leading-relaxed text-slate-600">
              <li>• <b>Copy event link</b> — in the workspace tab bar or Settings. Send it when the briefing and tactic are worth reading.</li>
              <li>• <b>Rotate link</b> — a fresh URL; the old one dies immediately. Use it if the link spreads beyond the team.</li>
              <li>• <b>Revoke link</b> — sharing off entirely; the URL returns not-found. Re-enable anytime.</li>
              <li>• Link management is owner-only — co-leaders can edit everything else but cannot rotate or revoke.</li>
            </ul>
          </Sub>
          <Warning>
            No login means the link itself is the credential. Share it in the team channel, not on public
            social media. When in doubt: rotate.
          </Warning>
        </Section>

        <Section id="camera-check" title="Camera check" intro="Sportograf matches photos to athletes by timestamp — a camera three minutes off sorts thousands of photos into the wrong places. Camera check forces every camera to prove its clock before race day.">
          <DocImage
            shot="camera-check-photographer"
            caption="The photographer’s clock screen — a live clock in the event’s timezone plus the rotating check-in code."
            marks={[
              { n: 1, x: 24, y: 36 },
              { n: 2, x: 50, y: 62 },
            ]}
          />
          <MarkList items={[
            "<b>Live clock in the event’s timezone</b> — seconds, date, location. If this screen is missing, the event has no coordinates: set the venue Google Maps link.",
            "<b>Check-in code</b> — five characters rotating every 10 minutes. Photos must be fresh; screenshotting an old clock does not work.",
          ]} />
          <Sub title="What the photographer does">
            <ol className="list-decimal space-y-1.5 pl-5 text-sm leading-relaxed text-slate-600">
              <li>Opens the shared link, taps <b>Camera check</b>, enters their team acronym.</li>
              <li>Sets the camera’s clock to match the screen exactly — date, hour, minute, timezone.</li>
              <li>Photographs the clock screen <b>with the camera being checked</b> — its embedded data reveals what the camera believes the time is.</li>
              <li>Photographs the camera’s playback screen (date/time + JPEG info) and settings screen with their phone — 1–3 photos per camera, up to 5 cameras.</li>
              <li>Picks brand, model, and purpose (hand camera or light sensor) per camera, and validates.</li>
            </ol>
          </Sub>
          <Sub title="What happens then">
            <ul className="space-y-1.5 text-sm leading-relaxed text-slate-600">
              <li>• <b>All checks pass → auto-accepted.</b> You don’t need to do anything.</li>
              <li>• <b>Clear failure → auto-denied</b> with the exact reasons — the photographer sees what to fix, retakes, resubmits.</li>
              <li>• <b>Warnings → pending your review</b> in the Camera check tab. You only decide the ambiguous middle.</li>
            </ul>
          </Sub>
          <DocImage
            shot="camera-check-tab"
            caption="Your review queue — one row per roster member, live-updating, with the verified count in the title."
          />
          <ul className="space-y-1.5 text-sm leading-relaxed text-slate-600">
            <li>• <b>Accept / Deny</b> on pending rows — deny requires a written reason, emailed to the photographer automatically. Write it as instructions (“your clock is 2 hours ahead — still on home time”).</li>
            <li>• False positive? <b>Accept anyway</b> overrides even auto-denied submissions — unusual camera models sometimes confuse the checks.</li>
            <li>• Chase the “Hasn’t sent camera check” rows before race day — traveling across timezones with a camera still on home time is the classic failure.</li>
          </ul>
        </Section>

        <Section id="send-gpx" title="Send GPX" intro="Race morning’s most important question: is every position actually manned? Send GPX lets photographers check in from their spots with one tap — outdoor events only.">
          <div className="grid gap-4 xl:grid-cols-2">
            <DocImage shot="sendgpx-gate" caption="Photographers enter their acronym — verified against the roster." />
            <DocImage shot="sendgpx-type" caption="Then pick hand camera or automated camera (LS 1 / LS 2), and one of their assigned spots." />
          </div>
          <ul className="space-y-2 text-sm leading-relaxed text-slate-600">
            <li><b>Only their own spots appear</b> — the list comes from their assignments in the published tactic. “You have no spots assigned” means an acronym typo, no assignment — or an unpublished day.</li>
            <li><b>One-time GPS capture</b> — send unlocks at ±5 m accuracy, or after 20 seconds with the best available fix. Nothing is tracked continuously.</li>
            <li><b>Light sensors</b> — one check-in per automated camera (LS 1, LS 2); the log distinguishes them in the tag: <code className="rounded bg-slate-100 px-1">MJD2</code> is MJD’s hand camera at their 2nd spot, <code className="rounded bg-slate-100 px-1">MJD2LS1</code> the LS-1 there.</li>
            <li><b>Re-sends sequence, not duplicate</b> — (#2), (#3)… when someone repositions.</li>
            <li><b>You watch the log fill in</b> in Course &amp; Positions — gaps tell you exactly who to call before the race starts.</li>
          </ul>
        </Section>

        <Section id="settings" title="Settings" intro="Event details, statuses, co-leaders, the share link — and the danger zone.">
          <DocImage
            shot="settings"
            caption="The Settings tab — every creation-time field editable, plus the controls that matter operationally."
            marks={[
              { n: 1, x: 20, y: 22 },
              { n: 2, x: 20, y: 61 },
              { n: 3, x: 20, y: 78 },
              { n: 4, x: 20, y: 90 },
            ]}
          />
          <MarkList items={[
            "<b>Event details</b> — every creation field editable, including the type. The status select pins a manual override when you change it deliberately; Resume automatic hands control back to the engine.",
            "<b>Team leaders</b> — add co-leaders with full edit access. Everything merges live when two TLs split a race.",
            "<b>Share link</b> — copy, rotate, revoke. Owner-only.",
            "<b>Danger zone</b> — deletion is permanent and irreversible, files included. For finished events prefer archiving: history stays intact.",
          ]} />
          <Note>
            A status conflict error on save means someone — or the engine — changed the status since you
            loaded the page. The workspace refuses to silently revert transitions; refresh and redo the
            deliberate change.
          </Note>
        </Section>

        <Section id="tips" title="Search & practical tips" intro="Small things that save races.">
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <h3 className="mb-2 text-sm font-bold text-slate-800">The mistakes new TLs make</h3>
              <ul className="space-y-2 text-[13px] leading-relaxed text-slate-600">
                <li><b>Publishing too late</b> — photographers plan travel and equipment around assignments. Publish each day as soon as it’s real; editing after publishing is normal.</li>
                <li><b>Forgetting the end date</b> — multi-day races need it for per-day tabs and correct status timing.</li>
                <li><b>Acronym drift</b> — the roster says MJD, the tactic says MDJ. Amber “not in team” warnings exist exactly for this.</li>
                <li><b>Leaving spots unassigned</b> — blocks READY and means nobody is there on race day.</li>
                <li><b>Never opening Photographer view</b> — if you don’t look at what they see, you don’t know what you’re publishing.</li>
              </ul>
            </div>
            <div>
              <h3 className="mb-2 text-sm font-bold text-slate-800">How experienced TLs work</h3>
              <ul className="space-y-2 text-[13px] leading-relaxed text-slate-600">
                <li><b>Template everything</b> — briefing, checklists, HYROX breaks live in the Bookshelf; new events start half-finished.</li>
                <li><b>Copy days forward</b> instead of rebuilding, then run the Analysis pass once at the end.</li>
                <li><b>Publish early, edit often</b> — the live page is a feature, not a risk.</li>
                <li><b>Race morning is for the GPX log</b>, not phone calls — spots light up as the team checks in.</li>
                <li><b>Archive when done</b> — a clean dashboard is a fast dashboard.</li>
              </ul>
            </div>
          </div>
          <DocImage shot="search" caption="Global search — the fastest way back to any event." />
          <Sub title="When something looks wrong">
            <ul className="space-y-1.5 text-sm leading-relaxed text-slate-600">
              <li>• <b>Red save error</b> — your last change didn’t reach the server. Check connectivity before editing on.</li>
              <li>• <b>Data looks stale</b> — the workspace refreshes itself every few seconds; if a co-leader’s change hasn’t appeared, reload. Your edits are safe on the server.</li>
              <li>• <b>Status won’t flip to READY</b> — read the requirement hints in Settings: missing roster, unstaffed spots, or unpublished days. It’s a checklist, not a bug.</li>
              <li>• <b>A photographer can’t use a tool</b> — almost always acronym mismatch or an unpublished day. Verify against the roster first.</li>
            </ul>
          </Sub>
        </Section>
      </div>
    </div>
  );
}
