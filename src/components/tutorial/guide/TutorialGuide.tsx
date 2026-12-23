"use client";

import dynamic from "next/dynamic";
import { DocsNav, DocImage, MarkList, Section, Sub, type NavGroup } from "@/components/tutorial/guide/docs";
import { Tip, Warning, Note, Advanced, Flow, FlowNode, FlowArrow, Comparison, Steps, Step, ExpectedResult } from "@/components/tutorial/visuals";

const PublishDemo = dynamic(() => import("@/components/tutorial/demos/PublishDemo"), {
  loading: () => <div className="h-64 animate-pulse rounded-xl bg-slate-100" />,
});

export const NAV_GROUPS: NavGroup[] = [
  {
    group: "Get oriented",
    items: [
      { id: "start", label: "Saving & collaboration" },
      { id: "events", label: "Events & duplication" },
      { id: "create", label: "Create an event" },
      { id: "workspace", label: "Workspace by type" },
      { id: "readiness", label: "Readiness & lifecycle" },
    ],
  },
  {
    group: "Build the event",
    items: [
      { id: "briefing", label: "Briefing" },
      { id: "info", label: "Venue, hotels & rooms" },
      { id: "team", label: "Team & equipment" },
      { id: "checklist", label: "Checklist & Bookshelf" },
      { id: "files", label: "Files & PDF exports" },
    ],
  },
  {
    group: "Build the tactic",
    items: [
      { id: "tactic-outdoor", label: "Outdoor tactic" },
      { id: "tactic-hyrox", label: "HYROX tactic" },
      { id: "rotation", label: "HYROX rotations" },
      { id: "issues", label: "Tactic Intelligence" },
      { id: "history", label: "History & conflicts" },
    ],
  },
  {
    group: "Course & race day",
    items: [
      { id: "course", label: "Course & Positions" },
      { id: "send-gpx", label: "Send GPX" },
      { id: "operations", label: "Outdoor Operations" },
      { id: "camera-check", label: "Camera check" },
    ],
  },
  {
    group: "Share & maintain",
    items: [
      { id: "sharing", label: "Sharing & publishing" },
      { id: "settings", label: "Settings & access" },
      { id: "reference", label: "Behavior reference" },
    ],
  },
];

// plain-text per section for the nav filter
export const SEARCH_INDEX: Record<string, string> = {
  start: "login account acronym autosave saving collaboration live co-leader notification",
  events: "events list filters sort dashboard duplicate copy event sections overflow",
  create: "new event create name type organizer dates location best-of duplication",
  workspace: "tabs briefing information team tactic operations course files checklist camera analysis settings event types",
  readiness: "event readiness lifecycle status planning ready live completed archived automatic manual override timezone blocking advisory",
  briefing: "markdown briefing preview bookshelf template import photographer public",
  info: "venue address google maps meeting point hotel accommodation room assignments drag chips timezone coordinates",
  team: "roster photographer acronym equipment cameras lenses flashes remote csv import duplicate merge station fit eligibility",
  checklist: "checklist groups inline edit progress memory card bookshelf templates breaks",
  files: "upload files pdf jpg png webp gpx visibility hidden eye preview category tactic hotel pdf offline export",
  "tactic-outdoor": "outdoor spot table date tabs categories call time day note copy day ironman skeleton publish reorder arrival lens fitness indoor",
  "tactic-hyrox": "hyrox shifts stations skierg wall ball cover jumper ls local support breaks break schedule switch multi day shift youngstars analysis",
  rotation: "generate rotations configure review apply exact coverage jumper pool eligibility availability locks workload proposal published warning",
  issues: "tactic intelligence issues conflict warning advisory go to row overlap unknown acronym lens unmanned station duplicate",
  history: "revision history comparison restore safe restore conflict recovery copy local draft retention publication",
  course: "course positions gpx kmz import export layers position list day filter submission state txt csv copy kml one-shot audit",
  "send-gpx": "send gpx one-shot location report automatic matching hand camera ls naming sequence ambiguity confirmation accuracy assignment date submission timestamp tracking",
  operations: "operations outdoor only race day schedule position overview action required notes confirmations issues camera gpx evidence",
  "camera-check": "camera check clock sync challenge code validation accept deny revoke resubmission automatic email exception",
  sharing: "share link publish photographer view rotate revoke visibility autosave notification restore published tactic",
  settings: "event details status manual automatic co-leaders team leaders share rotate revoke delete danger zone ownership",
  reference: "behavior rules retention timezone one-shot tracking operations outdoor notifications publication restore jumper sequence assignment timestamp",
};

function StepGrid({ children }: { children: React.ReactNode }) {
  return <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">{children}</div>;
}

export default function TutorialGuide() {
  return (
    <div className="flex flex-col lg:flex-row lg:items-start lg:gap-8">
      <DocsNav groups={NAV_GROUPS} searchIndex={SEARCH_INDEX} />

      <div className="min-w-0 flex-1 space-y-10">
        <Section
          id="start"
          title="Saving, autosave and collaboration"
          intro="SGTool saves workspace edits automatically, but save state and publication state are different things."
        >
          <StepGrid>
            <Steps>
              <Step n={1} title="Edit normally">
                Most fields save automatically after you change them. While a write is in flight, <b>Saving…</b> appears in the workspace tab bar.
              </Step>
              <Step n={2} title="Check the tab bar before leaving">
                When <b>Saving…</b> disappears, the currently queued writes have completed. A red save error means the server did not accept the write — do not assume the change is safe.
              </Step>
              <Step n={3} title="Let live collaboration catch up">
                The workspace uses a lightweight revision probe and reloads changed event data automatically. Independent edits by co-leaders are preserved; overlapping stale tactic edits open the conflict recovery dialog described in <a className="font-semibold text-blue-700" href="#history">History & conflicts</a>.
              </Step>
            </Steps>
          </StepGrid>

          <Flow>
            <FlowNode tone="accent">Edit in a tab</FlowNode>
            <FlowArrow label="queued" />
            <FlowNode>Server write</FlowNode>
            <FlowArrow label="acknowledged" />
            <FlowNode tone="success">Saving… clears</FlowNode>
            <FlowArrow label="revision changes" />
            <FlowNode tone="muted">Other editors refresh</FlowNode>
          </Flow>

          <Warning title="Autosave is not notification">
            Autosave writes event data; it does not email, message or otherwise notify photographers or co-leaders. Publishing makes eligible content visible when the photographer page loads or reloads, but you must still communicate the link and any important update through your normal team channel.
          </Warning>
        </Section>

        <Section
          id="events"
          title="Events list and duplication"
          intro="Open events you own or share as a co-leader, and reuse a previous event without copying race-day activity."
        >
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(320px,0.8fr)]">
            <StepGrid>
              <Steps>
                <Step n={1} title="Find the event">
                  Use the Events list search, status grouping and sort control. The card shows lifecycle status, type, dates, location, team initials and mapped-position count.
                </Step>
                <Step n={2} title="Open the card menu">
                  Use the overflow control on the event card and choose <b>Duplicate event</b>.
                </Step>
                <Step n={3} title="Set the new identity and date span">
                  Enter the new event name, start date and end date. Day-specific content shifts relative to the new start date; times stay as written.
                </Step>
                <Step n={4} title="Choose sections and create">
                  Select exactly what to copy, review the exclusion note, then create. You land in the new independent event after the write succeeds.
                </Step>
              </Steps>
            </StepGrid>
            <DocImage
              shot="duplicate-event"
              caption="Duplication copies selected planning content only. Live operational state is deliberately excluded."
              marks={[
                { n: 1, x: 47, y: 31 },
                { n: 2, x: 49, y: 57 },
                { n: 3, x: 52, y: 78 },
                { n: 4, x: 62, y: 86 },
              ]}
            />
          </div>
          <MarkList items={[
            "<b>Name/date span</b> — the new event identity; relative day offsets are preserved.",
            "<b>Copy sections</b> — information, briefing, roster/equipment, tactic, schedule, course/positions and checklist can be selected independently.",
            "<b>Never copied</b> — share link, publication state, camera checks, GPX logs, operational notes, history, co-leader permissions and completion state.",
            "<b>Create event</b> — duplicates files referenced by copied content so later edits stay independent.",
          ]} />
        </Section>

        <Section
          id="create"
          title="Create an event"
          intro="The event type and civil date span decide which editor, readiness requirements and race-day surfaces apply."
        >
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(320px,0.8fr)]">
            <DocImage shot="event-new" caption="Create the shell first; briefing templates, roster, course and tactic content are added inside the workspace." />
            <StepGrid>
              <Steps>
                <Step n={1} title="Choose the correct type">
                  HYROX uses the station/shift editor. Fitness Indoor uses the row/day editor without course or Operations. Outdoor types use row/day tactics plus Course & Positions and Operations.
                </Step>
                <Step n={2} title="Enter the real date span">
                  Start/end dates are event civil dates, not viewer-local dates. They control event-day tabs, lifecycle boundaries, GPX day attribution and retention.
                </Step>
                <Step n={3} title="Add location context">
                  Location, country, venue coordinates or a coordinate-bearing map link later help derive the event timezone. Do not invent coordinates just to satisfy lifecycle automation.
                </Step>
                <Step n={4} title="Create, then use readiness">
                  The new event opens directly in the workspace. Work top-to-bottom through the readiness panel rather than guessing what is missing.
                </Step>
              </Steps>
            </StepGrid>
          </div>
          <Tip>
            A descriptive type is not enough by itself — use the exact supported type such as <b>HYROX</b>, <b>HYROX Youngstars</b>, <b>Fitness Indoor</b> or <b>Bike Race</b> when that behavior is needed.
          </Tip>
        </Section>

        <Section
          id="workspace"
          title="Workspace tabs by event type"
          intro="Tabs and tactic structure follow the event type. Outdoor Operations and Course & Positions are not indoor features."
        >
          <DocImage shot="workspace-tabbar-current" caption="Current outdoor workspace tab order. HYROX replaces Operations/Course with HYROX-specific Tactic and Analysis workflows; Fitness Indoor hides both outdoor-only surfaces." />
          <Comparison
            columns={["Outdoor", "HYROX", "Fitness Indoor"]}
            rows={[
              { label: "Tactic editor", values: ["Rows, days, categories", "Stations, shifts, cover/breaks", "Rows and days"] },
              { label: "Operations tab", values: [true, false, false] },
              { label: "Course & Positions", values: [true, false, false] },
              { label: "HYROX Analysis", values: [false, true, false] },
              { label: "Send GPX", values: [true, false, false] },
              { label: "Camera check / Files / Checklist", values: [true, true, true] },
            ]}
          />
          <div className="grid gap-3 md:grid-cols-3">
            <Note title="Outdoor variations">
              IRONMAN types can generate a spot skeleton. Obstacle races use date tabs even for single-day events. Bike Race hides KMZ/pre-spot import and new map spots feed the tactic list directly.
            </Note>
            <Note title="HYROX variations">
              HYROX Youngstars uses kid-named stations and hides the adult switch schedule/break matrix; breaks are edited directly in the tactic.
            </Note>
            <Note title="Deep links">
              The active tab, tactic day and focus target are represented in workspace URLs so readiness, issues and Operations can open the exact place needing attention.
            </Note>
          </div>
        </Section>

        <Section
          id="readiness"
          title="Event Readiness and lifecycle"
          intro="Readiness is the canonical pre-event checklist. Lifecycle status is schedule- and readiness-driven unless a human pins a manual override."
        >
          <DocImage
            shot="readiness"
            caption="The Information tab opens with applicable blocking requirements, separate advisories, authoritative status and lifecycle mode."
            marks={[
              { n: 1, x: 43, y: 31 },
              { n: 2, x: 71, y: 32 },
              { n: 3, x: 43, y: 50 },
              { n: 4, x: 48, y: 88 },
            ]}
          />
          <MarkList items={[
            "<b>Blocking progress</b> — only applicable blocking requirements count in the fraction: team leader, roster, staffed tactic rows and publication.",
            "<b>Automatic/manual mode</b> — automatic lifecycle management is paused when a person pins a status; Resume automatic returns control to the engine.",
            "<b>View/Fix links</b> — jump directly to the responsible tab, day or row instead of searching manually.",
            "<b>Timezone/schedule warning</b> — uncertain coordinates or invalid dates pause boundary evaluation rather than guessing.",
          ]} />
          <div className="grid gap-5 xl:grid-cols-2">
            <StepGrid>
              <Sub title="Use it during preparation">
                <Steps>
                  <Step n={1}>Open <b>Information</b> and scan blocking rows first.</Step>
                  <Step n={2}>Use <b>Fix</b> or <b>View</b>; the target tab/day opens focused.</Step>
                  <Step n={3}>Treat amber advisories as operational risk, not as Ready blockers.</Step>
                  <Step n={4}>Recheck publication after the roster and tactic are final.</Step>
                </Steps>
              </Sub>
            </StepGrid>
            <StepGrid>
              <Sub title="What the lifecycle means">
                <ul className="space-y-2 text-sm leading-relaxed text-slate-600">
                  <li><b>Planning</b> — before the event with incomplete blocking readiness.</li>
                  <li><b>Ready</b> — before the event with all applicable blocking requirements met.</li>
                  <li><b>Live</b> — the event-local schedule has started, even if preparation remained incomplete.</li>
                  <li><b>Completed</b> — the event-local schedule has ended; it is not a post-event work or report confirmation.</li>
                  <li><b>Archived</b> — terminal/protected manual state.</li>
                </ul>
              </Sub>
            </StepGrid>
          </div>
          <Warning title="Manual status has consequences">
            Changing status in Settings pins manual override and pauses automatic management. Use it deliberately, then choose <b>Resume automatic</b> when the exception is over. Automatic transitions use trusted server time and event-local civil midnights; if no reliable coordinates exist near a boundary, SGTool preserves the current status rather than guessing.
          </Warning>
        </Section>

        <Section
          id="briefing"
          title="Briefing"
          intro="One markdown briefing is shown on the public photographer page when sharing is enabled."
        >
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(320px,0.75fr)]">
            <DocImage shot="briefing-panel" caption="Write in markdown, import a reusable template when useful and verify the rendered preview below the editor." />
            <StepGrid>
              <Steps>
                <Step n={1} title="Write for race day">
                  Put meeting time/place, contact expectations, safety constraints and non-obvious instructions first.
                </Step>
                <Step n={2} title="Use markdown deliberately">
                  Supported syntax includes headings, bullets, bold text and links. The preview is the rendering photographers receive.
                </Step>
                <Step n={3} title="Optionally import from Bookshelf">
                  Import replaces the current editor text with the selected template body; edit it afterward for this specific event.
                </Step>
              </Steps>
            </StepGrid>
          </div>
          <Warning title="The briefing is public content">
            Do not paste passwords, private incident notes, internal financial information or sensitive personal data here. Tactic history, operational notes and hidden files remain private, but the briefing itself is part of the photographer-facing event data.
          </Warning>
        </Section>

        <Section
          id="info"
          title="Information: venue, hotels and rooms"
          intro="Keep geographic, meeting and accommodation facts here — readiness and lifecycle use this information where appropriate."
        >
          <DocImage shot="info-venue-panel" caption="Venue, meeting point, hotels and room assignments live together in Information. Coordinates and coordinate-bearing map links also support event-local timezone resolution." />
          <div className="grid gap-5 md:grid-cols-3">
            <StepGrid>
              <Sub title="Venue and meeting point">
                <p className="text-sm leading-relaxed text-slate-600">Enter the address or place name, then verify the map link opens the intended place. A short Google share link may not contain coordinates; prefer a link or explicit coordinates that identify the location unambiguously.</p>
              </Sub>
            </StepGrid>
            <StepGrid>
              <Sub title="Hotels">
                <p className="text-sm leading-relaxed text-slate-600">Add each hotel with address, map link, check-in/out facts and notes. Use the <b>Hotel PDF</b> export for a compact offline accommodation reference.</p>
              </Sub>
            </StepGrid>
            <StepGrid>
              <Sub title="Rooms">
                <p className="text-sm leading-relaxed text-slate-600">Create rooms inside the correct hotel and drag or assign photographer chips. Keep names and contact details synchronized with the Team roster.</p>
              </Sub>
            </StepGrid>
          </div>
          <Tip>
            Reliable position/course/venue coordinates benefit both lifecycle boundary evaluation and event-local time display. If location is uncertain, SGTool intentionally shows uncertainty rather than silently picking a timezone.
          </Tip>
        </Section>

        <Section
          id="team"
          title="Team roster and equipment"
          intro="The roster is the authoritative source for assignment identity, contact details and equipment evidence."
        >
          <DocImage shot="team-panel" caption="Use compact roster rows for identity, role, vehicle and contact facts. The camera icon opens equipment details; CSV import can create and update rows automatically." />
          <div className="grid gap-5 xl:grid-cols-2">
            <StepGrid>
              <Sub title="Add or import people">
                <Steps>
                  <Step n={1}>Use <b>Add</b> for small corrections or a small team.</Step>
                  <Step n={2}>For a dispatch sheet, choose the CSV file. SGTool recognizes acronym, names, email, phone, cameras, lenses, flashes and remote-camera columns.</Step>
                  <Step n={3}>Review the import result. Existing matches are not duplicated; equipment can be merged into the existing member while non-matching rows are added.</Step>
                </Steps>
              </Sub>
            </StepGrid>
            <StepGrid>
              <Sub title="Maintain equipment accurately">
                <p className="text-sm leading-relaxed text-slate-600">Camera bodies, lenses, flashes and remote-camera information feed Station Fit, lens advisories in Tactic Intelligence and equipment-fit preferences in rotation generation. Enter verified facts only; unknown equipment is not treated as a failure by itself.</p>
              </Sub>
            </StepGrid>
          </div>
          <Note title="Acronyms are operational identifiers">
            Use the exact acronym photographers will type on the public page. Unknown or mistyped acronyms in tactic assignments appear as conflicts, amber off-roster chips or unmatched GPX evidence rather than being silently accepted as roster members.
          </Note>
        </Section>

        <Section
          id="checklist"
          title="Checklist and Bookshelf"
          intro="The event checklist tracks custom preparation tasks; Bookshelf stores reusable text templates outside any single event."
        >
          <div className="grid gap-5 xl:grid-cols-2">
            <DocImage shot="checklist-panel" caption="Group event-specific tasks, edit inline and use completion state as an operational memory aid." />
            <DocImage shot="bookshelf" caption="Bookshelf templates can hold briefing, checklist and break-schedule text for reuse across events." />
          </div>
          <StepGrid>
            <Steps>
              <Step n={1} title="Create groups that match your workflow">
                Examples: accreditation, transport, memory cards, radios, venue access. Checklist completion is custom task state — it is separate from canonical Event Readiness.
              </Step>
              <Step n={2} title="Edit items inline">
                Add, rename, reorder or complete items directly. Progress is a fraction of actual items, not a readiness or performance score.
              </Step>
              <Step n={3} title="Reuse Bookshelf content intentionally">
                Import briefing/checklist templates where supported. HYROX shift headers can also load break templates from Bookshelf.
              </Step>
            </Steps>
          </StepGrid>
        </Section>

        <Section
          id="files"
          title="Files, visibility and PDF exports"
          intro="Files are event attachments with explicit photographer visibility. PDF exports are the supported offline reference."
        >
          <DocImage
            shot="files-panel"
            caption="Choose a category and description before upload. Eye state is server-enforced: hidden files are not sent to the public photographer page."
            marks={[
              { n: 1, x: 22, y: 23 },
              { n: 2, x: 66, y: 22 },
              { n: 3, x: 76.8, y: 60 },
              { n: 4, x: 76.8, y: 79 },
            ]}
          />
          <MarkList items={[
            "<b>Category</b> — course/map, briefing, venue, hotel, scouting or other.",
            "<b>Upload types</b> — PDF, JPG, PNG, WEBP, GIF, GPX or XML; extension and content type are validated together.",
            "<b>Visible eye</b> — the file can appear on the photographer page when sharing is enabled.",
            "<b>Hidden eye</b> — TL-only file; hidden content is filtered server-side rather than merely visually hidden.",
          ]} />
          <div className="grid gap-5 md:grid-cols-3">
            <Note title="Tactic PDF">
              Outdoor tactics use the PDF button in the tactic toolbar. HYROX uses the <b>PDF — pick day…</b> control because each day exports separately.
            </Note>
            <Note title="Hotel PDF">
              Use the hotel export in Information for accommodation/room details. Together with tactic PDFs, this is the accepted offline reference — there is no bundled offline event pack.
            </Note>
            <Note title="Preview and download">
              Image/PDF previews are available where supported. Downloading a file does not change its public visibility.
            </Note>
          </div>
        </Section>

        <Section
          id="tactic-outdoor"
          title="Outdoor and Fitness Indoor tactic"
          intro="Row-based tactics organize spots by event day or custom tab, then by optional race category."
        >
          <DocImage shot="tactic-outdoor-panel" caption="The outdoor tactic combines publication, templates, issues, scoped history, PDF export and row editing in one toolbar." />
          <div className="grid gap-5 xl:grid-cols-[minmax(320px,0.72fr)_minmax(0,1fr)]">
            <StepGrid>
              <Steps>
                <Step n={1} title="Create the day structure">
                  Use event-day tabs for dates and custom tabs for parallel race formats such as 100K. Rename or remove tabs deliberately; custom tabs can carry their own date range.
                </Step>
                <Step n={2} title="Use categories for parallel races">
                  Within one day, add categories such as Kids race or a second distance. The main table can also be renamed.
                </Step>
                <Step n={3} title="Build rows">
                  Generate the IRONMAN skeleton or Fitness Indoor station template where offered, or add spots manually. Set photographer, lens, arrival/finish window and notes; reorder rows into the real race sequence.
                </Step>
                <Step n={4} title="Set day context">
                  Add call time and a markdown day note. Use <b>Copy day from…</b> only when another day is genuinely similar, then adjust names/times.
                </Step>
                <Step n={5} title="Publish each operational day">
                  The toggle applies to the active tactic scope. Hidden scopes are not sent to photographers; published scopes can change immediately after edits save.
                </Step>
              </Steps>
            </StepGrid>
            <DocImage shot="tactic-outdoor-table" caption="Rows are compact editing surfaces. Arrival/finish times drive overlap checks and Operations timing; row order drives the photographer-specific GPX assignment sequence." />
          </div>
          <Advanced title="Row details that affect later workflows">
            <ul className="list-disc space-y-1.5 pl-5">
              <li>Multiple acronyms in one primary photographer field are treated as shared primary assignment, not automatically as cover.</li>
              <li>Fitness Indoor adds an LS column and uses a station template; it still does not gain outdoor Operations, course import or Send GPX.</li>
              <li>Changing row order or publication after submissions does not rewrite historical GPX labels. Future matching uses the current published assignment order.</li>
              <li>Empty arrival/finish values are unknown, not zero-length or proof of availability.</li>
            </ul>
          </Advanced>
        </Section>

        <Section
          id="tactic-hyrox"
          title="HYROX tactic"
          intro="HYROX tactics are organized by event day, shift and station. Manual editing remains available alongside rotation generation."
        >
          <DocImage shot="hyrox-shift1" caption="Each shift is a station matrix: primary photographers, break windows and cover. Finish supports a split photographer/LS cell; external stations use external-crew behavior." />
          <div className="grid gap-5 xl:grid-cols-2">
            <StepGrid>
              <Sub title="Day and shift structure">
                <Steps>
                  <Step n={1}>Choose the event day in the <b>Day</b> selector. DAY numbering follows dates inside the event span.</Step>
                  <Step n={2}>Set call time and a day note; publish each operational day independently.</Step>
                  <Step n={3}>Use <b>Shift 2</b> for two-shift operation, copy one shift from another when useful, or remove Shift 2 when not needed.</Step>
                  <Step n={4}>Copy a day only as a starting point. Rotation generation can also create missing second-shift rows after explicit Apply.</Step>
                </Steps>
              </Sub>
            </StepGrid>
            <StepGrid>
              <Sub title="Station assignments">
                <ul className="space-y-2 text-sm leading-relaxed text-slate-600">
                  <li><b>Photographers</b> — green roster chips; amber means off-roster or external.</li>
                  <li><b>Breaks</b> — time ranges for stations that use in-cell break planning.</li>
                  <li><b>Cover</b> — blue cover chips for jumpers/backup coverage.</li>
                  <li><b>LS</b> — automated-camera crew in the Finish split cell or external LS stations.</li>
                  <li><b>Notes</b> — station-specific instructions rendered with the day.</li>
                </ul>
              </Sub>
            </StepGrid>
          </div>
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(330px,0.72fr)]">
            <StepGrid>
              <Sub title="Daily jumper pool">
                <Steps>
                  <Step n={1}>Open the day and use <b>Add jumpers</b> in the blue Jumper Pool below the Team pool. Search and toggle multiple roster members; the count updates immediately and autosaves.</Step>
                  <Step n={2}>Remove a jumper with the <b>×</b> on their chip. The empty pool stays visible so the day clearly has no designated jumpers.</Step>
                  <Step n={3}>Use <b>Copy</b> to apply the same selection to other event days — each day still keeps its own independent pool, shared by Shift 1 and Shift 2.</Step>
                  <Step n={4}>Assign jumpers to <b>Cover</b> exactly like any other photographer (drag or tap). Jumpers keep LS duties and are never auto-assigned anywhere.</Step>
                </Steps>
              </Sub>
            </StepGrid>
            <div className="space-y-4">
              <DocImage shot="hyrox-jumper-pool" caption="The Jumper Pool lives below the Team pool: count, BOTH SHIFTS scope, blue cover-style chips with removal, compact Add jumpers and Copy controls." />
              <DocImage shot="hyrox-jumper-picker" caption="The searchable multi-select adds jumpers. Primary conflicts list the affected station and shift with an explicit Remove control." />
            </div>
          </div>
          <Note title="Jumpers and existing primary assignments">
            Adding a jumper never silently removes their existing primary station assignments. If one exists, the pool shows the affected station and shift as a <b>primary conflict</b> — resolve it explicitly or keep it. The Rotation Generator excludes the day&apos;s jumpers only from generated primary stations, prepopulates from the same day-scoped pool, and writes modified selections back on Apply. On two-shift days those confirmed jumpers are also the only people the generator may use for temporary switch coverage; it never invents additional jumpers.
          </Note>
          <div className="grid gap-5 xl:grid-cols-2">
            <DocImage shot="hyrox-breaks" caption="The break matrix handles the self-managed first stations; later station breaks remain in the tactic cells." />
            <DocImage shot="hyrox-switch" caption="The switch schedule communicates planned group movement, including simultaneous batch members and open-end labels when generation creates them. Manual edits stay possible; mismatch warnings are advisory rather than a lock." />
          </div>
          <Note title="Youngstars and analysis">
            HYROX Youngstars uses kid-station names and hides adult-only structures, so automatic Switch generation is not used there. HYROX events also keep the existing Analysis tab for workload and coverage review; it complements, but does not replace, the editable tactic. Analysis uses the same workload engine as the Rotation Generator, so manually edited tactics show net hours, breaks, difficulty-weighted score, hard-station exposure, repeats and incomplete-data reasons without requiring generation.
          </Note>
        </Section>

        <Section
          id="rotation"
          title="HYROX Rotation Generator"
          intro="Generation is a deterministic proposal. Nothing is written until you review and explicitly apply it."
        >
          <DocImage
            shot="rotation-configure-modal"
            caption="Configure selects exact day/shift scopes, primary-station coverage, photographer eligibility, availability, locks, jumpers, workload timing, station difficulty and preference options."
          />
          <MarkList items={[
            "<b>Days & shifts</b> — include existing or missing shift scopes; missing rows are created only on Apply, never during preview.",
            "<b>Primary station coverage</b> — exact hard constraints globally or per day/shift cell.",
            "<b>Daily jumper pool</b> — prepopulated from the editor&apos;s saved day pools and synchronized back on Apply; confirmed jumpers cannot receive generated primary-station assignments on their designated day.",
            "<b>Transition pattern strategy</b> — automatic, consistent, manually selected or flexible. Standard equal-staffing days use two-to-three-station exchange patterns; incompatible locks, breaks, qualifications or unequal staffing are disclosed rather than silently lowering coverage.",
            "<b>Generate preview / Apply rotation</b> — preview first; apply remains a separate explicit write.",
          ]} />
          <div className="grid gap-5 xl:grid-cols-2">
            <StepGrid>
              <Sub title="Working Hours & Difficulty">
                <ul className="space-y-2 text-sm leading-relaxed text-slate-600">
                  <li>Defaults are usable immediately. Open the advanced timing controls only when the event needs exact wave, handover, coverage or day-specific overrides.</li>
                  <li>Difficulty describes the operational burden of photographing a station, not athlete exercise difficulty. Farmers Carry and LS Arch stay outside generated primary rotation; they start unscored, and any explicit rating applies only to manual work.</li>
                  <li>Station progression ratios and missing last-wave timing are disclosed planning estimates. They are not validated HYROX athlete-timing measurements.</li>
                  <li>Assumptions save automatically as you edit. Changing workload-relevant inputs makes an existing preview stale, so regenerate before Apply.</li>
                </ul>
              </Sub>
            </StepGrid>
            <StepGrid>
              <Sub title="Reading the workload review">
                <ul className="space-y-2 text-sm leading-relaxed text-slate-600">
                  <li><b>Working hours</b> means estimated net working time after applicable merged break intervals; it is not gross duty span.</li>
                  <li><b>Score</b> is net time multiplied by configurable difficulty weights. It is a planning comparison, not measured fatigue or attendance.</li>
                  <li>Expand a photographer for per-day assignments, gross/net time, breaks, cover work, difficulty and incomplete/provisional reasons.</li>
                  <li>Incomplete jumper, cover, availability-limited or unknown-station data is labelled honestly instead of being treated as zero workload.</li>
                </ul>
              </Sub>
            </StepGrid>
          </div>
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(330px,0.72fr)]">
            <DocImage
              shot="rotation-review-modal"
              caption="Review shows the deterministic generated plan, the current-vs-generated fairness comparison with soft-target status, publication impact, constraints, optimization note and the workload table before anything is written."
            />
            <StepGrid>
              <Steps>
                <Step n={1} title="Configure hard facts first">
                  Eligibility, unavailability, station restrictions, exact coverage and locked generated cells are constraints. Preferences such as net-time balancing, weighted workload, difficult-station sequences or equipment fit influence the proposal but do not override hard coverage.
                </Step>
                <Step n={2} title="Inspect the preview">
                  Blue cells are proposed changes. Check required/eligible counts, conflicts, repeat metrics, workload spread and the generated Switch schedule preview. Impossible exact constraints produce explanations rather than a silently partial plan.
                </Step>
                <Step n={3} title="Review the shift handover">
                  On two-shift days, first check the prominent transition-coverage indicator for every date (for example 17/17 photographers — Complete). Then compare the detected staffing profile and selected exchange pattern, initial jumper utilization such as 4/4, peak concurrent jumpers, dependency stages, longest chain, exchange-group count, maximum stations per group, batch-two movement, follow-up groups, the reasons for any initially idle jumper, initiating/releasing jumper endpoints, open-end labels and long-chain warnings. A station under a moving photographer is their current Shift 1 station; the destination is the station shown in the next ordered position, while a blue cover endpoint labels temporary jumper coverage/release rather than a primary assignment. Read the shared instruction once at the top; technical dependency, simulation and coverage assumptions stay in each day&apos;s expandable details. Handover stages are dependency order, not measured minutes. Read any pattern fallback or alternative-selection note before Apply. If the day already has a manual Switch schedule, the review shows exactly what will be replaced.
                </Step>
                <Step n={4} title="Pin exact generated cells if needed">
                  Locks preserve chosen generated assignments when you regenerate the rest.
                </Step>
                <Step n={5} title="Apply only when satisfied">
                  Apply validates the current server scope, independently repeats transition-completeness validation, and writes assignments plus the reviewed Switch schedule together. It preserves LS arrays, cover, breaks, unrelated notes and publication flags, and does not publish anything automatically. The generated switch rows remain editable afterwards.
                </Step>
              </Steps>
            </StepGrid>
          </div>
          <Warning title="Published days need extra care">
            Applying to an already-published date can change photographer-visible content immediately after the write succeeds, even though publication flags remain unchanged. The review warning is explicit. You remain in control: edit manually before or after applying, or discard the proposal by closing without Apply.
          </Warning>
        </Section>

        <Section
          id="issues"
          title="Tactic Intelligence and issue navigation"
          intro="Deterministic checks point you to suspicious assignments; they never change the tactic or block publication by themselves."
        >
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(320px,0.72fr)]">
            <DocImage
              shot="tactic-issues"
              caption="Open Issues from the tactic toolbar, scan by severity, then use Go to jump to the affected row or HYROX cell."
              marks={[
                { n: 1, x: 69, y: 16 },
                { n: 2, x: 69, y: 23 },
                { n: 3, x: 69, y: 35 },
                { n: 4, x: 95, y: 18 },
              ]}
            />
            <StepGrid>
              <Steps>
                <Step n={1} title="Start with conflicts">
                  Conflicts are inconsistent facts — for example an assigned acronym that is not in the roster or duplicated people in one shift where not allowed.
                </Step>
                <Step n={2} title="Then handle warnings">
                  Warnings include unassigned rows, overlapping primary windows, zero-length/invalid timing or unmanned required HYROX stations.
                </Step>
                <Step n={3} title="Review advisories last">
                  Advisories are non-blocking review hints such as verified lens/station mismatches. Missing equipment or timing evidence is explained rather than treated as proof.
                </Step>
                <Step n={4} title="Use Go to">
                  The editor switches to the relevant day/category/shift and highlights the row or cell. Fix the underlying fact; the issue list recomputes from current data.
                </Step>
              </Steps>
            </StepGrid>
          </div>
          <Note title="Advisory, not autopilot">
            Tactic Intelligence does not infer travel time from straight-line distance, prove attendance, or decide that intentional cover/LS/jumper/shared assignments are conflicts. You remain responsible for operational judgment.
          </Note>
        </Section>

        <Section
          id="history"
          title="Tactic History, Safe Restore and conflicts"
          intro="Scoped private history lets you inspect and recover tactic content without overwriting unrelated event data."
        >
          <div className="grid gap-5 xl:grid-cols-2">
            <DocImage
              shot="history-comparison"
              caption="History opens for the selected tactic scope. The checkpoint comparison is explicit that a checkpoint is the before-state of a write, not the result of that write."
              marks={[
                { n: 1, x: 75, y: 39 },
                { n: 2, x: 75, y: 57 },
                { n: 3, x: 75, y: 82 },
                { n: 4, x: 84, y: 92 },
              ]}
            />
            <DocImage
              shot="conflict-recovery"
              caption="A save conflict preserves the newer server version and your unsaved local editor state; choose a recovery action deliberately."
              marks={[
                { n: 1, x: 81, y: 70 },
                { n: 2, x: 70, y: 95 },
                { n: 3, x: 82, y: 95 },
                { n: 4, x: 94, y: 95 },
              ]}
            />
          </div>
          <MarkList items={[
            "<b>Checkpoint list</b> — private scoped revision checkpoints with author/time/reason and older checkpoints loaded on demand.",
            "<b>Checkpoint comparison</b> — field-level before/current differences; unrelated scopes remain untouched.",
            "<b>Restore preview</b> — states exactly which date/scope will change and warns when the scope is published.",
            "<b>Conflict actions</b> — Keep editing, Copy local draft, Review history or Discard draft after confirmation.",
          ]} />
          <div className="grid gap-5 xl:grid-cols-2">
            <StepGrid>
              <Sub title="Restore safely">
                <Steps>
                  <Step n={1}>Open <b>History</b> from the exact outdoor day or HYROX day you want to inspect.</Step>
                  <Step n={2}>Select a checkpoint and read the before-state notice before comparing values.</Step>
                  <Step n={3}>Review the scope, differences and publication warning in Restore preview.</Step>
                  <Step n={4}>Confirm only when the checkpoint is correct. The write is version-checked and creates its own history checkpoint.</Step>
                </Steps>
              </Sub>
            </StepGrid>
            <StepGrid>
              <Sub title="Resolve a conflict">
                <Steps>
                  <Step n={1}>Do not refresh immediately. Your unsaved local editor state is still present.</Step>
                  <Step n={2}>Use <b>Copy local draft</b> if the edits matter; keep the copied representation somewhere safe.</Step>
                  <Step n={3}>Use <b>Review history</b> or reload/server state to understand what changed.</Step>
                  <Step n={4}>Reapply manually, or use <b>Discard draft…</b>. Discard requires confirmation, reloads server state and never overwrites the server version.</Step>
                </Steps>
              </Sub>
            </StepGrid>
          </div>
          <Warning title="Restore can become visible immediately">
            Restore preserves the publication flag; it does not unpublish the day. If that tactic scope is already published, restored content may affect the photographer page as soon as the restore write succeeds and the page reloads.
          </Warning>
          <Note title="Retention boundary">
            Tactic history is retained through the event and for 10 complete event-local calendar days after the final event day, subject to the documented retention policy and count/write-recovery protections. Invalid or timezone-uncertain schedules are not purged unsafely. A post-expiration edit can create a bounded late-edit recovery generation under the same rule. Do not treat history as a permanent archive.
          </Note>
        </Section>

        <Section
          id="course"
          title="Course & Positions"
          intro="Outdoor course geometry, planned positions and one-shot location evidence share one operational map and list."
        >
          <DocImage
            shot="course-map"
            caption="Use Layers, Export, Add GPX and Import KMZ from the course header. The legend distinguishes course legs, planned positions, latest hand-camera fixes and LS fixes."
            marks={[
              { n: 1, x: 62, y: 10 },
              { n: 2, x: 68, y: 10 },
              { n: 3, x: 77, y: 10 },
              { n: 4, x: 85, y: 10 },
            ]}
          />
          <MarkList items={[
            "<b>Layers</b> — independently show course/positions plus hand-camera and LS fix layers; pre-spot layers appear only where applicable.",
            "<b>Export</b> — authorized GPX/KML export; private one-shot reports are excluded unless explicitly enabled.",
            "<b>Add GPX</b> — imports one or more files and merges legs into the event course model.",
            "<b>Import KMZ</b> — imports pin spots/paths; a re-import replaces prior KMZ-sourced legs while preserving non-KMZ/GPX legs.",
          ]} />
          <div className="grid gap-5 xl:grid-cols-2">
            <StepGrid>
              <Sub title="Build the position list">
                <Steps>
                  <Step n={1}>Add positions manually or place them on the map. Link each position to meaningful course kilometer values where applicable.</Step>
                  <Step n={2}>Use <b>Copy KM info</b> to transfer position/distance text into tactic notes or external instructions.</Step>
                  <Step n={3}>Use the event-day selector and submission-state filter to focus the current operational day.</Step>
                  <Step n={4}>Select a row or marker; list and map selection stay synchronized. Use <b>Map detail</b> from Operations to land here with the right context.</Step>
                </Steps>
              </Sub>
            </StepGrid>
            <DocImage shot="position-controls" caption="The position list combines day scope, submission filter, add/place actions and TXT/CSV/Copy-all position-list output." />
          </div>
          <DocImage shot="position-review" caption="A selected position separates the selected-day assignment from sender evidence, latest hand-camera/LS reports and the full one-shot audit log." />
          <div className="grid gap-5 xl:grid-cols-[minmax(330px,0.7fr)_minmax(0,1fr)]">
            <StepGrid>
              <Sub title="Export the right artifact">
                <ul className="space-y-2 text-sm leading-relaxed text-slate-600">
                  <li><b>TXT / CSV / Copy all</b> — planned output for the event position list, independent of the submission-state filter, for TL coordination.</li>
                  <li><b>GPX/KML export</b> — authorized map export of course geometry, planned positions, selected day and optionally one selected position.</li>
                  <li><b>One-shot submissions</b> — private and off by default; include only when you intentionally need the latest day-aware location evidence in the export.</li>
                  <li><b>Not tracking export</b> — exported one-shot reports remain discrete fixes, never continuous tracks.</li>
                </ul>
              </Sub>
            </StepGrid>
            <DocImage shot="course-export" caption="The authorized export dialog makes private-location inclusion an explicit opt-in." />
          </div>
          <Note title="Bike Race exception">
            Bike Race suppresses KMZ/pre-spot import UI. New spots placed for Bike Race or Obstacle Race feed the tactic list directly; use the normal outdoor workflows for other types.
          </Note>
        </Section>

        <Section
          id="send-gpx"
          title="Send GPX one-shot reports"
          intro="Photographers send single location fixes from the public outdoor event page. SGTool does not continuously track them."
        >
          <div className="grid gap-5 xl:grid-cols-2">
            <DocImage shot="sendgpx-automatic-modal" caption="After acronym identification, the normal workflow asks only whether the fix is for a hand camera or a supported automated-camera LS slot." />
            <DocImage shot="sendgpx-confirm-modal" caption="If GPS accuracy/distance cannot distinguish eligible assigned positions, the photographer must explicitly confirm a candidate or retry GPS. Nothing is written before that choice." />
          </div>
          <StepGrid>
            <Steps>
              <Step n={1} title="Photographer enters the team acronym">
                The identity gate exposes only day-scoped assignment context needed for the workflow — not the full planned-position list or coordinates.
              </Step>
              <Step n={2} title="They choose hand camera or LS 1/LS 2">
                The browser collects the best available reading over a few seconds for this single submission, then stops. The server resolves the relevant event-zone day and matches only positions assigned to that photographer and eligible for the selected camera type.
              </Step>
              <Step n={3} title="Automatic match or honest failure">
                Planned coordinates, GPS accuracy, straight-line distance and conservative ambiguity margins decide. Missing coordinates, no eligible assignment, insufficient accuracy or excessive distance fail without a write. Manual choice is only an exceptional post-failure fallback requiring explicit confirmation.
              </Step>
              <Step n={4} title="TL reviews evidence in Course or Operations">
                Reports appear as discrete one-shot submissions with coordinates, accuracy when present, event-local sent time, straight-line offset and assignment context.
              </Step>
            </Steps>
          </StepGrid>
          <DocImage shot="gpx-audit-log" caption="The audit table retains every one-shot submission. Straight-line offsets are not road distance, travel time or proof of movement." />
          <div className="grid gap-5 md:grid-cols-2">
            <Warning title="Names follow the individual daily sequence">
              Labels use the photographer acronym plus that photographer’s own ordered assignment sequence in the published tactic day — not a global course position number. The sequence counts each tactic row involving that photographer in row order; a hand-camera report has no suffix, while an automated-camera report appends the LS slot. Example: <b>TUT2</b> is a hand-camera report for TUT’s second assigned row that day; <b>TUT2LS1</b> is sequence 2 reported for LS1. Repeat submissions to the same logical target add a retransmission number such as <b>(#2)</b>; historical labels are not renamed.
            </Warning>
            <Note title="Assignment date and sent time are separate">
              The stored <b>day</b> is the event-local assignment/publication day used for matching. <b>Sent</b> is the server receipt instant shown in event-local time. Do not infer one from the other, especially around midnight, early test submissions or uncertain event timezone.
            </Note>
          </div>
        </Section>

        <Section
          id="operations"
          title="Outdoor Operations"
          intro="Operations is the outdoor race-day workspace. HYROX and Fitness Indoor do not have this tab; use their Tactic, Analysis and Camera check workflows."
        >
          <DocImage
            shot="operations"
            caption="Operations combines selected-day schedule, position evidence, action-required items and private operational notes without implying continuous tracking or attendance."
            marks={[
              { n: 1, x: 22, y: 19 },
              { n: 2, x: 72, y: 19 },
              { n: 3, x: 22, y: 56 },
              { n: 4, x: 72, y: 56 },
            ]}
          />
          <MarkList items={[
            "<b>Schedule/timeline</b> — planned items for the selected event day; invalid timing is shown as unknown rather than forced into order.",
            "<b>Action required</b> — severity-sorted operational exceptions with Open links to the owning workflow.",
            "<b>Position overview</b> — planned assignment, latest one-shot evidence and explicit TL confirmation remain separate facts.",
            "<b>Operational notes</b> — private, timestamped actor-attributed notes and resolutions; never sent to the photographer page.",
          ]} />
          <div className="grid gap-5 xl:grid-cols-2">
            <StepGrid>
              <Sub title="Use it during the day">
                <Steps>
                  <Step n={1}>Choose the correct event day and compare planned timing with trusted event-local time.</Step>
                  <Step n={2}>Work the action list from critical to advisory; open the source tab to fix roster, tactic, camera or GPX problems.</Step>
                  <Step n={3}>Use <b>Confirm</b> only when a TL has actually verified deployment or completion. Confirmation is a manual fact, not proof inferred from GPS.</Step>
                  <Step n={4}>Record concise operational notes so other leaders can understand decisions later.</Step>
                </Steps>
              </Sub>
            </StepGrid>
            <div className="space-y-3">
              <Warning title="Evidence has strict meaning">
                A one-shot GPX report is a single submitted fix with its own accuracy/age. It is not live location, continuous presence, road distance, travel time or proof of physical attendance. Missing/stale/unknown evidence remains explicit.
              </Warning>
              <Note title="Outdoor only">
                Operations APIs and navigation are unavailable for HYROX and Fitness Indoor. Completed status does not turn Operations into an official post-event report; SGTool deliberately does not provide that reporting system.
              </Note>
            </div>
          </div>
        </Section>

        <Section
          id="camera-check"
          title="Camera Check"
          intro="Photographers validate camera clock/settings from the public page; TLs review exceptions and control final acceptance."
        >
          <div className="grid gap-5 xl:grid-cols-2">
            <DocImage shot="camera-check-photographer" caption="The public flow uses challenge photos and clear retry instructions. Clean checks can auto-accept instantly; clear failures return to the photographer for correction." />
            <DocImage shot="camera-check-tab-panel" caption="The workspace list shows each roster member, live submissions, acceptance state, photo detail and review controls." />
          </div>
          <StepGrid>
            <Steps>
              <Step n={1} title="Ask photographers to submit early">
                They open the shared event link, choose Camera check, identify themselves and photograph the current challenge exactly as instructed.
              </Step>
              <Step n={2} title="Let automatic validation do the first pass">
                Validation checks evidence such as clock synchronization and camera details. Clean submissions can be accepted automatically; unambiguous failures are returned immediately with fix instructions.
              </Step>
              <Step n={3} title="Review exceptions in Camera check">
                Expand a submission, inspect photos and warnings, then <b>Accept</b> or <b>Deny</b>. Use <b>Accept anyway</b> only when validation was a false positive; use <b>Revoke</b> to move an accepted submission back to pending review.
              </Step>
              <Step n={4} title="Give a useful denial reason">
                Denial requires a reason and returns the photographer to resubmission. The photographer normally sees outcomes on screen during validation; SGTool sends the additional denial email only when denying a submission that had previously been accepted.
              </Step>
            </Steps>
          </StepGrid>
          <Warning title="Email wording nuance">
            The review dialog uses <b>Deny and email</b>, but the implemented server behavior emails only the high-risk case: denial after prior acceptance. For a first-time pending denial, do not rely on email alone — communicate through your normal team channel if the photographer is no longer watching the page.
          </Warning>
        </Section>

        <Section
          id="sharing"
          title="Sharing and publishing"
          intro="The share link opens the read-only photographer page. Publication flags and file visibility decide which tactic/file content exists there."
        >
          <StepGrid>
            <Steps>
              <Step n={1} title="Enable sharing as the event owner">
                Use <b>Share event</b> in the workspace or the Photographer share link card in Settings. Copy the link or open <b>Photographer view</b> to inspect exactly what is public.
              </Step>
              <Step n={2} title="Publish only ready tactic days">
                Each outdoor day/custom scope and HYROX operational day has its own publication state. Hidden content is not sent to the public page at all.
              </Step>
              <Step n={3} title="Control files independently">
                The file eye is separate from tactic publication. Hidden files remain TL-only even when the event link itself is shared.
              </Step>
              <Step n={4} title="Rotate or revoke when access changes">
                Rotate creates a new link and invalidates the old public URL. Revoke disables public access until sharing is enabled again. These owner actions do not delete event content.
              </Step>
            </Steps>
          </StepGrid>
          <PublishDemo />
          <Warning title="Published content is live public content">
            Saving an edit or restoring history does not send a notification, but if the affected day/file is already published/visible the photographer page can change as soon as it reloads. Review public impact before restoring, applying rotations or editing published assignments.
          </Warning>
        </Section>

        <Section
          id="settings"
          title="Settings, status and access"
          intro="Settings holds event identity, lifecycle override, team-leader access, sharing controls and deletion."
        >
          <DocImage shot="settings-panel" caption="Changing status manually pins manual mode. The purple control marks manual or legacy-protected mode and offers Resume automatic." />
          <div className="grid gap-5 xl:grid-cols-3">
            <StepGrid>
              <Sub title="Event details">
                <p className="text-sm leading-relaxed text-slate-600">Edit type, dates, location, organizer, website and best-of reference. Changes to dates or type can alter lifecycle behavior, tactic structure, readiness applicability, GPX attribution and exports.</p>
              </Sub>
            </StepGrid>
            <StepGrid>
              <Sub title="Team leaders">
                <p className="text-sm leading-relaxed text-slate-600">The creator is the owner. Add co-leaders for collaborative operational editing. Ownership-only controls such as sharing/deletion remain with the owner; admins have separate operational capabilities.</p>
              </Sub>
            </StepGrid>
            <StepGrid>
              <Sub title="Danger zone">
                <p className="text-sm leading-relaxed text-slate-600">Deleting permanently removes the event, positions and file metadata after confirmation. Do not use deletion as a cleanup shortcut for a duplicated experiment unless you are certain.</p>
              </Sub>
            </StepGrid>
          </div>
        </Section>

        <Section
          id="reference"
          title="Behavior reference"
          intro="Concise rules to check before making race-day decisions."
        >
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            <table className="hidden w-full text-left text-sm md:table">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-2.5 font-semibold">Behavior</th>
                  <th className="px-4 py-2.5 font-semibold">Exact meaning</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-600">
                <tr><td className="px-4 py-2.5 font-semibold text-slate-800">Autosave</td><td className="px-4 py-2.5">Writes to the server when acknowledged; it does not notify photographers or co-leaders.</td></tr>
                <tr><td className="px-4 py-2.5 font-semibold text-slate-800">Publication</td><td className="px-4 py-2.5">Controls whether tactic content is sent to the public page. Edits/restores/generator Apply can affect already-published content immediately after save.</td></tr>
                <tr><td className="px-4 py-2.5 font-semibold text-slate-800">Revision retention</td><td className="px-4 py-2.5">Through the event plus 10 complete event-local calendar days after the final event day, subject to retention policy, caps and recovery protections; not permanent storage.</td></tr>
                <tr><td className="px-4 py-2.5 font-semibold text-slate-800">Rotation generation</td><td className="px-4 py-2.5">A deterministic proposal. TLs review, edit and explicitly apply; nothing publishes automatically.</td></tr>
                <tr><td className="px-4 py-2.5 font-semibold text-slate-800">Daily jumpers</td><td className="px-4 py-2.5">Confirmed jumpers are excluded from generated primary-station assignments for their designated day; manual cover use remains a TL decision.</td></tr>
                <tr><td className="px-4 py-2.5 font-semibold text-slate-800">Send GPX</td><td className="px-4 py-2.5">One-shot location reports, not continuous tracking. Names use each photographer’s individual published daily assignment sequence, with LS slot suffix where applicable.</td></tr>
                <tr><td className="px-4 py-2.5 font-semibold text-slate-800">Dates vs timestamps</td><td className="px-4 py-2.5">Assignment day and server submission instant are separate facts. Event dates/times are civil event values; real instants are shown with explicit event-local context where supported.</td></tr>
                <tr><td className="px-4 py-2.5 font-semibold text-slate-800">Operations</td><td className="px-4 py-2.5">Outdoor-only race-day operations. It is not available for HYROX/Fitness Indoor and is not an official post-event report.</td></tr>
                <tr><td className="px-4 py-2.5 font-semibold text-slate-800">Offline reference</td><td className="px-4 py-2.5">Use tactic PDF, per-day HYROX PDFs and hotel PDF. There is no bundled offline print pack, offline cache or post-event report export.</td></tr>
              </tbody>
            </table>
            <dl className="divide-y divide-slate-100 md:hidden">
              {[
                ["Autosave", "Writes to the server when acknowledged; it does not notify photographers or co-leaders."],
                ["Publication", "Controls whether tactic content is sent to the public page. Edits, restores and generator Apply can affect already-published content immediately after save."],
                ["Revision retention", "Through the event plus 10 complete event-local calendar days after the final event day, subject to retention policy, caps and recovery protections; not permanent storage."],
                ["Rotation generation", "A deterministic proposal. TLs review, edit and explicitly apply; nothing publishes automatically."],
                ["Daily jumpers", "Confirmed jumpers are excluded from generated primary-station assignments for their designated day; manual cover use remains a TL decision."],
                ["Send GPX", "One-shot location reports, not continuous tracking. Names use each photographer’s individual published daily assignment sequence, with LS slot suffix where applicable."],
                ["Dates vs timestamps", "Assignment day and server submission instant are separate facts. Event dates/times are civil event values; real instants are shown with explicit event-local context where supported."],
                ["Operations", "Outdoor-only race-day operations. It is not available for HYROX/Fitness Indoor and is not an official post-event report."],
                ["Offline reference", "Use tactic PDF, per-day HYROX PDFs and hotel PDF. There is no bundled offline print pack, offline cache or post-event report export."],
              ].map(([term, body]) => (
                <div key={term} className="px-4 py-3">
                  <dt className="text-sm font-semibold text-slate-800">{term}</dt>
                  <dd className="mt-1 text-sm leading-relaxed text-slate-600">{body}</dd>
                </div>
              ))}
            </dl>
          </div>
          <ExpectedResult>
            You can now use the navigation filter or anchors to jump directly to the workflow you need; no sequence, completion tracking or lesson progress is required.
          </ExpectedResult>
        </Section>
      </div>
    </div>
  );
}
