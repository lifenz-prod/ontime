# Planning Center connector

Generates an Ontime rundown from a Planning Center Online (PCO) Services plan,
including the PRE section and both Sunday services.

## Status

Usable. The API client, the rundown builder and the rules config are unit tested
against a fixture shaped like a real Central AM plan. The connector is registered
as a **rundown source provider**, so a plan can be recalled over OSC, websocket or
HTTP, an import page at `/pco-import` for picking a plan and saying what each of its
items becomes, and a settings panel for credentials, pins and defaults.

## What PCO gives us, and what it does not

| Need                    | PCO source                                        |
| ----------------------- | ------------------------------------------------- |
| Service start times     | `PlanTime.starts_at`, `time_type: 'service'`      |
| Rehearsal times         | `PlanTime.starts_at`, `time_type: 'rehearsal'`    |
| Run sheet order         | `Item.sequence`                                   |
| Segment durations       | `Item.length` (seconds)                           |
| Section dividers        | `Item.item_type: 'header'`                        |
| Per-service differences | `ItemTime.exclude` / `.length` / `.length_offset` |

**Items carry durations, not absolute start times.** Every time is computed from
a `PlanTime.starts_at`. This is why the builder needs a timezone: those timestamps
are UTC, and Ontime works in local time of day (9am NZST arrives as `21:00Z` the
previous day).

**`Plan.sort_date` is the exception, and it lies.** It carries a `Z` and is not a
UTC instant: PCO writes the organisation's local wall clock into it. On the same
Sunday, Central AM's 9am plan reads `2026-08-23T09:00:00Z` while its service time
reads `2026-08-22T21:00:00Z`, and Central PM's 6pm plan reads
`2026-08-23T18:00:00Z`. So `sort_date` is read as written and never converted --
converting it moves every afternoon service to the next day. Only `starts_at` goes
through `pcoTime.ts`.

**`service_position` decides the direction of travel.** This is not a detail:

| position | placement                                                        |
| -------- | ---------------------------------------------------------------- |
| `pre`    | back-times as one contiguous run **ending** at the service start |
| `during` | accumulates **forward** from the service start                   |
| `post`   | continues after the last `during` item                           |

Verified against the live 23 August Central AM plan to the second: prayer 25:00 +
doors 12:20 + online message 1:00 + pre-service video 1:40 = 40:00, and
`9:00 - 40:00 = 8:20`, where the prayer meeting starts. Accumulating those forward
instead would put doors open at 9:00.

**The item list starts at doors, but the plan does not.** Everything earlier —
soundchecks, rehearsals, production checks, the briefings — is on the plan as
`PlanTime` records rather than as items:

| Need                  | PCO source                                             |
| --------------------- | ------------------------------------------------------ |
| The production run    | `PlanTime.starts_at`/`ends_at`, `time_type: 'rehearsal'` |
| The two briefings     | header items stating a time in their **title**          |
| Power on              | nowhere — the one part that is still stated in config   |

So the morning above the run sheet is read, not transcribed. `deriveRehearsalTimes`
turns each rehearsal time into an entry at the name and start the plan gives it,
running until the next one starts; `deriveTimedHeaders` reads _SERVICE BRIEFING 8:05am_ and _BROADCAST
BRIEF 8:10am_, whose times exist only in their title text. Both halves meet
exactly: the last rehearsal time ends at 8:05, and the briefs hand over to the run
sheet's first item at 8:20.

This replaced a hand-entered `inferredEntries` chain, and the reason is what the
transcription had quietly become. It called the 06:55 slot _Circle Time_ — the
name from the **midweek** rehearsal, where Sunday's is _Creative Team Prayer_ — it
still said _Link Brief_ after PCO renamed it _Broadcast Brief_, it had the sync at
15:00 where the plan says 10:00 with a five minute gap after it, and it had no
idea the vocalists rehearse alongside the band. None of that was visible from
inside Ontime.

Three shapes the plan has that a rundown does not, and what happens to them:

- **Lengths that miss the next start.** The sync is booked 06:15 to 06:25 and the
  call time starts at 06:30. Start times are what the team keeps right, and the
  lengths are typed separately and routinely miss, so a rehearsal time's own length
  is not read: every step runs until the next one starts, and the morning has no
  gaps. The sync is 15:00 and links into the call time. A step booked past the next
  start is cut short to meet it in the same way (`runEnds`). The last step of a
  rehearsal day has nothing after it, and keeps the end the plan gives it.
- **Overlaps.** The band and the vocalists rehearse in different rooms from 06:35
  to 06:55. Times that **start together** run alongside each other: the first keeps
  the row; the rest go in its note. A time that starts partway through another --
  the choir's call time at 19:00 inside an 18:55 song -- is the next step instead,
  with a row of its own.
- **Staffing call times.** `other` times — kitchen, carpark, the producer's whole
  morning, a dozen more — overlap each other and both services and are never
  entries. They can still anchor a run under `preAnchor: 'plan-time'`.

`leadIn` is the last thing still stated rather than read: an hour of _Power On_
ending where the first rehearsal time starts, so the first timer has something to
run against. It moves when the plan moves. Set it to `null` for a morning that
opens on its first rehearsal time.

The prayer meeting is a 25:00 `pre` item and closes PRE — see Sectioning.

**One item list serves every time in a plan.** PCO does not hold a separate run
sheet per service. It holds the differences instead, as `ItemTime` records: an
item `exclude`d from one service, or given a `length` of its own there. So the
run sheet is laid out once per service, each time against that service's own
`PlanTime` and its own exclusions. Nothing is copied forward from the 9am.

A plan shape this makes work by itself: a single _Doors Open_ is usually two
items, one per service, each excluded from the other, and the 11am's is a minute
longer because the 9am carries an extra online message. Each service takes the one
PCO wrote for it.

**`ItemTime.length` is 0 for "no length of my own", not for zero seconds.** Every
`ItemTime` on these plans reads `length: 0, length_offset: 0`, including the ones
against items that plainly are not zero-length, so `buildExclusionLookup` reads a
zero as silence. A positive length is taken as this service's length, and
`length_offset` is added to whichever length applies.

## Output shape

```
[ PRE entries ... ]            the production morning, run once
[ block "9AM SERVICE" ]        serviceProfiles.boundaryBlockId
[ 9am entries ... ]
[ block "11AM SERVICE" ]
[ blank handover cue ]
[ 11am entries ... ]
```

Every service the plan states is written here. `serviceProfiles.mirrored` comes
back **false**, which is what stops `regenerateInstances` appending a copy of the
first service after the ones already there. The offsets are still recorded — they
are the gaps the plan states — but nothing is shifted by them.

Between one service and the next sits a blank cue covering the gap: the 9am ends
at 10:12 and the 11am's doors open at 10:45, and the morning has to run through
that rather than stop in it. It takes its timer setup from the cue it leads into
and its end action from the cue handing over.

Every entry is linked to the one above it, which is what makes the rundown move
as one when something runs long. The exceptions are the first entry of the
morning, which has nothing above it, and the head of each service after the
first — the handover cue and the cue it leads into. The 11am starts at eleven
because the plan says so, and linking into it would have a 9am that ran five
minutes long take the 11am with it. Links are only written where the times already
meet, so a link never moves an entry; the production run meets throughout, since
each step ends where the next starts.

Every event locks its **duration**, whatever the rules say. Lengthen a cue and the
cues after it move later, each keeping the length the plan gave it — the way
Planning Center lays out its own run sheet. Locking the end instead would have the
next cue absorb the change and shrink, and a change longer than that cue would put
its start past its own end and wrap it round to the next day. Whether a cue
counts down to a wall clock time (`countToEnd`) is a separate thing and still
follows the rules. A `timeStrategy` in a rules file is not read.

### Naming a service

The configured `serviceNames` come first: PCO calls them `9:00 AM` and `11:00 AM`,
the house calls them `9AM SERVICE` and `11AM SERVICE`, and the house wins on a
rundown a volunteer reads. But that list is indexed by position, so on a plan that
is not that morning the second name lands on whatever happens to be second. A
configured name **that states a time** is therefore only taken for a service
starting at that time. Past that, the plan's own name; past that, the clock —
`4pm Service`. The Christmas Spectacular's performances are unnamed service times
on days of their own, which is the case this exists for.

## Sectioning

The PRE section runs from the top of the plan up to **and including** the item
matching `preBoundaryTitleMatch`. The boundary block goes immediately after it.

The shipped value is `prayer meeting`, and the choice is load-bearing. The prayer
meeting is the last thing that happens once; doors — the item straight after it —
is the first thing each service does for itself. Putting the boundary between them
is what stops every service running its own prayer meeting while still giving each
one its own doors.

A blank pattern is a decision rather than a failure, so it does not warn: PRE is
then only the derived production run, and every PCO item is part of the master. A
pattern that matches nothing still warns.

An entry generated from the boundary item goes with it: a part it lists as
included, or the entry a `followOn` rule adds after it. The shipped pair would get
there anyway — `End Of Prayer Meeting` matches `prayer meeting` and the search
takes the last match — and this is what stops that being load-bearing, so renaming
the follow-on cannot put it on the service side, where every service would run it
again.

`preAnchor` decides where the pre-service run starts:

- `back-from-service` (default) — how PCO itself works, and what the real sheet
  matches: the run back-times to end at the service start.
- `plan-time` — anchors forward from the earliest non-service `PlanTime` on the
  chosen day. Falls back to back-timing when the day has no such time.

  With `deriveRehearsalTimes` on, rehearsal times are skipped when looking for that
  anchor: one that has become an entry of its own cannot also be what the run sheet
  hangs off, or doors would be dragged up on top of the 06:15 sync.

## Multi-day plans

A plan often carries a midweek rehearsal alongside the Sunday times. An Ontime
rundown is a single day, so the day is chosen explicitly:
`groupPlanTimesByDay` returns every date the plan touches, and
`buildRundownFromPlan` takes a `targetDate`. With no `targetDate` it picks the
first day that actually holds a service time, so the Wednesday rehearsal is never
mistaken for the service day.

### A day that holds no service

The rehearsal is a run somebody calls, so a day with no service time builds too,
through `buildRehearsalDay`. It is the plan's own rehearsal times and nothing
else: the Wednesday before a Sunday is routinely call time, band and vocals
apart, circle time, vocal soundcheck, mix changes and the worship rehearsal, all
named and timed on the plan.

The run sheet is not read. It belongs to the service, and laying it out on a
Wednesday would invent a service that is not happening. For the same reason the
lead-in and the inferred entries are left out -- both are anchored to a service
start the day does not have. One service is configured and nothing is generated
from it; a rehearsal happens once.

A day holding only staffing call times is still an error. Those overlap each
other and the whole morning, and are not a run.

### A time that spans the whole session

Plans open an evening with an umbrella time -- `*REHEARSAL REMINDER* 18:30-20:00`
-- that contains every real step. Taken at face value it swallows all of them as
overlaps and leaves a single 90-minute entry under the reminder's name, so
`rehearsalSteps` treats a time holding two or more others as the session rather
than a step of it: no row, and its name noted on the first step inside it.

Containment is strict. Two times with exactly the same span are the band and the
vocalists in different rooms, and neither of them is the session.

## Watching the plan

Once a rundown has been built from a plan, Ontime keeps reading that plan and
offers to correct the times when Planning Center moves them. A bar appears across
the top of the editor — *PCO runsheet changed, update times?* — naming what moved,
with one button that applies it.

### Finding the entry again

Every entry the builder makes carries an `importedFrom` key saying what in the
plan it was made from:

| key | what it is |
| --- | --- |
| `pco:item:<id>` | a run sheet item |
| `pco:part:<id>:<n>` | one part of an item a split rule cut in two |
| `pco:follow:<id>` | the follow-on a rule hangs off an item |
| `pco:time:<id>` | a plan time, which is what the production run is built from |
| `pco:rule:<name>` | an entry a rule states rather than the plan — the lead-in, an inferred entry |
| `pco:service:<planTimeId>` | a service block |
| `pco:handover:<key>` | the blank cue covering the gap into the service opening on `<key>` |

The key is only unique **within a service section** — the same item is laid out
once per service — so matching is scoped by the `pco:service:` block above it.
A key appearing twice in one section means somebody duplicated the entry; neither
copy is matched, and both are left alone.

An entry somebody added by hand carries no key at all, which is what makes it
invisible to the watch.

### Against the plan, not against the rundown

A rundown drifts from its plan for two quite different reasons: Planning Center
moved, or somebody moved it here. Only the first is worth offering to apply.
Comparing a fresh read against the rundown cannot tell them apart, and would answer
an operator's own correction by offering to undo it.

So the import records what the plan said at the time, in `pcoPlan.times`, and a
later read is held against **that**. An operator's edit is invisible to the watch
until Planning Center touches the same entry — at which point the plan's time wins,
which is what pressing the button asks for.

Linked entries complicate the comparison: one item growing by two minutes shifts
every start below it. So a start is only compared where the rundown entry is
**unlinked** — the top of the morning and the head of each service. Everywhere
else only the length is compared, and the links carry the rest.

### What is applied, and what is only reported

Only times. An item the plan has gained or lost is named in the bar but not
applied: it changes the shape of the run, which is a decision rather than a patch,
and the way to take it is to import the plan again.

Entries at or before the **loaded cue** are held back, so accepting the update
during a service cannot move the ground under it. Those keep their old yardstick
and are offered again once the show is no longer standing on them.

### Cost

`GET /data/pco/plan-changes`, polled by each open editor every ten seconds. The
server holds one read for those ten seconds and shares it between every client, so
the rate against Planning Center is three requests per ten seconds whatever is
open, and nothing at all when the project has no plan behind it or the connector is
off. A failed read is reported in the body rather than as an error, and is held for
the same interval so a stale token is not retried every tick.

`POST /data/pco/plan-changes` applies, from a comparison made at that moment rather
than from anything a client sent, and moves the yardstick on to the plan as it now
stands.

### Preview

The bar names at most three changes, so it has a **Preview** button listing every
entry the update would move. The list is `moves` in the same read
(`pcoPlanPreview.ts`): the patches and the link pass are run over a copy of the
rundown, the way the rundown cache runs them when the update lands, so it includes
the entries that only move because they are linked to one the plan changed. Each
keeps its own length or its end according to its time strategy, which is why the
preview calls out an entry that keeps its end: its length would change.

## Recalling a plan

The connector is a provider behind the rundown-source API, the same one that recalls
a worksheet tab from the linked Google Sheet, and both are listed at once. See
`apps/spec/rundown-sources.md` for the commands.

**Two sources per pinned service type**, named after the service type and which of
its plan's days is wanted:

```
1  Central AM
2  Central PM
3  Central AM rehearsal
4  Central PM rehearsal
```

```
/ontime/loadsource/pco "Central AM"             # this Sunday's Central AM
/ontime/loadsource/pco 1                        # the same, by position
/ontime/loadsource/pco "Central AM rehearsal"   # the midweek run that plan carries
```

A plan is more than one morning, and the only choice a recall can express is the
name it is given, so each service type contributes both of its days. The plain name
takes a day holding a service; the rehearsal name takes a day holding a rehearsal
and **no** service. A day carrying only staffing call times is neither, and a
rehearsal name is **refused** when the plan has no such day, rather than quietly
recalling the Sunday instead.

The Sunday's own production run is not a rehearsal day: it belongs to the service
and already comes with it.

Of the days that match, **the soonest from today** — the same question the recall
asks of the plans themselves, asked again inside the one it picked. An ordinary
plan has one of each and the rule never shows, but a plan can carry a whole season:
the 2026 Christmas Spectacular states nine weekly rehearsals from 21 October and
then performances on 11, 12 and 13 December. Taking the first of each would recall
an October rehearsal in December, and the opening night on the night of the second
performance. Once every matching day is past, the last of them is used — the most
recent run rather than the oldest.

Every rehearsal is listed after every service rather than beside its own, so adding
them left the existing positions where they were — a button pointing at Planning
Center source 2 still means the second service type.

Not one source per plan, which is what this used to be. A button labelled
_Central AM_ still means the right thing next Sunday; a button holding `2026-08-23`
is dead by Monday. Which plan a name resolves to, and which of that plan's days, is
decided when the recall runs: the soonest plan dated **today or later**.

That boundary is the whole question on a Sunday morning, so it does not rely on
PCO's `filter=future`, whose treatment of today's plan is undocumented. It queries
`filter=after&after=<today>` instead, which is inclusive — verified live:
`after=2026-08-23` returns the plan dated 2026-08-23. Today is read in the
configured timezone.

Two campuses can pin service types with the same name, in which case the source name
is qualified by its campus group, and by the service type id if even that collides.

A recall builds the rundown, then replaces the project's rundown and service
profiles and regenerates the 11am. It is **refused while playback is running** and
custom fields are left alone, because a plan carries no column mapping. Divergence
between the two service times is written to the log rather than flattened silently.

### Credentials

A Personal Access Token pair from
<https://api.planningcenteronline.com/oauth/applications>, needing read access to
Services. Three places it can come from, in this order:

1. **The settings panel.** Saved to `pco-credentials.json` in the Ontime data
   directory, written 0600. This is what makes the connector deployable to another
   campus: nobody has to touch a file on the machine.
2. `PCO_APP_ID` / `PCO_SECRET` in the environment.
3. A `.env` in the Ontime data directory or the working directory.

Saved credentials win over the environment, because a token typed into the panel has
to take effect — deferring to a variable somebody exported months ago would look
like the save had failed. The panel reports which source is in use, so the
precedence is visible rather than a surprise.

The secret is write-only: it is never sent back to the browser, never logged, and
what the panel shows instead is a masked application id. It is checked against
Planning Center before it is stored, because a typo in a token leaves nothing to
look at afterwards. It is kept in the data directory and **not** in the project
file, which gets exported and passed around.

### Turning it on

Credentials are the ability; the **Offer plans to Companion and OSC** switch on the
settings panel (`enabled` in `pco-rules.json`) is the decision. With both, the
pinned service types join the recallable rundown sources — _alongside_ the Google
Sheet tabs, taking nothing away from them.

Which service type a bare recall resolves to is `PCO_SERVICE_TYPE_ID`, else
`serviceTypeId`, else `serviceTypeName` (a case-insensitive substring, so
`central am` finds _Central AM Service_), else the first **pinned** service type,
else the organisation's only one. Anything ambiguous is an error listing the ids to
choose from — this organisation has 329 service types, so guessing would be worse
than failing.

## The import page

`/pco-import`, its own route rather than a settings section. Choosing a plan and
saying what each of its items becomes is an operator's task, done against a run
sheet minutes before a service and wanting the width of a screen; settings keeps
what is genuinely configuration.

Two steps. First the upcoming plans of every pinned service type, grouped by campus
heading. Then the chosen plan's **whole morning**, in order: the lead-in, the
production run read from the plan's rehearsal times, then the run sheet with its own
lengths — not a tally of the titles the next few plans share, which is what the
settings panel offers. Every row is an entry the import will make, so every row is
listed and every row is editable.

Only the build day's rehearsal times. A plan routinely carries a midweek rehearsal
alongside the Sunday one, and a rundown is a single day: the Wednesday times belong
to a morning this import is not building.

**Every row shows the clock time and length the import will give it**, laid out the
way the build lays a section out: `pre` back-times as one run ending at the service
start, `during` accumulates forward from it, `post` carries on after that. So the
page has to agree with the builder about folds, merges, holds and per-service
exclusions, not only about titles — a fold shows its whole section's length, doors
shows the online message merged into it, and an item Planning Center keeps out of
the master is marked and takes no time. `the import page and the import itself` in
`pcoSourceUtils.test.ts` asserts the two against each other row by row on the real
23 August sheet, which is what keeps them honest; it caught the pre-service run
being handed over to at the wrong end when this was written.

That makes the page worth reading before an import rather than only for editing. A
plan whose per-service exclusions have not been set in Planning Center — both
`Doors Open // 9am` and `Doors Open // 11am` still in the 9am — shows its whole
pre-service run starting minutes early, which is exactly what the import would do.

Each row says what the import will do with it and lets that be changed:

| Control        | What it does                                                    |
| -------------- | --------------------------------------------------------------- |
| Import as      | a timed event, a block, or left out                             |
| At the end     | the event's end action, named as the rundown names it           |
| Fixed duration | on holds its own length; off follows the default, which counts down to a time of day |
| Hide timer / Aux timer / Skip | the switches an event carries                    |

The heading row stays put while the sheet scrolls, so a switch three quarters of
the way down a thirty row morning is still under a column you can name.

**Every row can be asked for as a timed event**, and a choice made on a row beats
every rule that would otherwise claim the item -- a fold, a merge, the ignore list,
`headersBecome`. There is no other way for somebody reading the sheet to give a cue
to something the rules took away, so nothing is out of reach of its own row.

What that changes about how a folded section reads. The heading that opens the fold
_is_ the event -- it carries the section's time and takes every timer setting -- so
its row says **Timed event**. The songs folded into it get no cue of their own, so
theirs say **Leave out**, with a note saying which entry their time went into. Ask
for one as a timed event and it comes out of the fold with its own length, and the
block is that much shorter. Leave the heading out and the whole fold goes, songs and
all, each standing on its own.

A row that is not a timed event carries no timer settings, so those controls are
disabled -- but "Import as" never is.

A heading whose title states a time is fully editable, and is named the way the
entry will be named — _SERVICE BRIEFING_, not _SERVICE BRIEFING 8:05AM_ — because a
rule written from a row has to match the entry the build makes. `importAs` reaches
the production run as well, so a step nobody runs can be left out from its row; the
step above it runs on to the next start, so leaving one out never opens a gap.

**Choices are remembered per service type.** A run sheet item means different things
on different ones — "Message" is forty minutes on Central AM and twenty-five on
Central PM — so a change is written to `serviceTypeRules[<id>]` and applied to that
service type's next plan, leaving the others alone. The row carries a badge when the
service type holds a choice of its own, and the reset button removes it.

A rule written this way holds **only what was chosen**. The controls show the
resolved effect, which is what the import will really do, but a change is applied to
what the service type explicitly holds — otherwise toggling one switch would freeze
today's `defaultEffect` into the rule, and the row would stop following defaults it
never had an opinion about.

Importing replaces the rundown and the service profiles, and is refused while a show
is running. Unlike a recall, an import here names a specific dated plan, which is
what makes it useful for building next month's service ahead of time.

## The settings panel

Two entries under _Planning Center_ in app settings, both editing the same
`pco-rules.json`. Every control saves immediately: a dirty form on either would
have to write the whole file back, silently reverting the other.

**Import from Planning Center** — connection state, the credentials, the switch
above, the pinned service types, and the way out to the import page. Pinning exists
because of the 329: the picker is a search, and what gets used is kept. A pin
carries an optional campus heading, which groups the plan list and disambiguates a
shared service type name. The pins are also exactly what a recall can address, so
pinning is how a campus decides what its Companion buttons can reach.

**Import defaults** — three things, in the order the morning runs.

The default timing applied to every event, and what run sheet headings become.

Then _Before the run sheet_: two switches for what gets read off the plan, and the
lead-in, which is the only part of the morning still stated. Below them a table of
steps the plan does not hold, normally empty — offsets are never typed in, each
step follows the one before and the last hands over to the plan's first item. The
table owns the `pre-start` inferred entries and leaves any other anchor alone.

Then the items Planning Center actually carries, read from the next few run sheets
of a pinned service type. Each row offers timing, hide timer, aux timer and skip,
and writes a rule matching that title. A row that cannot take those settings says
why and is disabled rather than offering a control that would do nothing — it
imports as a block, or is folded in with its section, or is merged into the entry
above, or is not imported at all.

A rule written by the panel matches `titleContains`, a literal case-insensitive
substring, because a run sheet title is not a regex and nobody should have to
escape one. Panel rules are inserted **ahead** of hand-written ones, since first
match wins. Hand-written rules are listed separately, and can be removed there but
not edited.

### What the file holds

Only what differs from the shipped defaults. The file is merged over
`defaultPcoRules`, so persisting the whole object would freeze the defaults at the
version that saved it and no rule shipped later could reach the installation. The
trade-off: choosing a value that happens to equal today's default records nothing,
so a later change to that default carries.

## Rules config

`<data dir>/pco-rules.json` is merged over `defaultPcoRules`, so the file only
needs the keys it changes. Anything absent follows the shipped defaults, which do
move between versions — that is deliberate, and why the seeded file holds only
the switch and the service type rather than a snapshot of everything.

An item is claimed by the first of these that matches it:

1. `collapseSections` — a whole section folded into one event. The section runs
   from the matched item (normally its header) to the item before the next
   header, which is how PCO delimits one. The fold keeps the section's total
   length, and lists what it folded in as the event's note so the set list is not
   lost. A header claimed by a fold survives a rule that drops every other
   header.
2. `mergeIntoPrevious` — the item gives its length to the entry above it instead
   of taking a row. Not the same as ignoring: the pre-service run back-times to
   the service, so ignoring one minute of it would move the published doors time
   a minute later. Merging it does not.
3. `ignoreItems` — never reaches the rundown, and its length goes with it.

What survives becomes an entry, and the rest of the file shapes it:

- `headersBecome` — `nothing` (shipped), `block` or `event`. A header still
  delimits a section for `collapseSections` whichever this is.
- `defaultEffect` — applied to every event, then overridden by the first matching
  `timerRules` entry. A `title` here is ignored: a rename belongs to one rule,
  and in the defaults it would retitle the whole rundown.
- `fixedDurationCarriesForward` — once an entry in a section holds its own
  duration, every later entry in that section holds its own too. The message is a
  fixed-duration countdown and can overrun; anything after it counting down to a
  wall clock time would absorb that overrun and shrink, so a two minute
  announcement quietly becomes thirty seconds. Scoped per section, because a
  section starts where the run sheet says it starts.
- `timerRules` — first match wins. `titleContains` is a literal, case-insensitive
  substring and is what the settings panel writes; `titleMatch` is a regex for
  rules written by hand. An effect can set the timer type, whether it counts to
  the end, the colour, the switches, `title` to rename the event, and `importAs`
  to decide whether it becomes an event, a block, or nothing at all.
- `serviceTypeRules` — the same rules, keyed by Planning Center service type id and
  applied ahead of `timerRules`. Written by the import page and not meant to be
  edited by hand.
- `deriveRehearsalTimes` — the plan's `rehearsal` times become the production run
  ahead of the run sheet, at the names and times PCO gives them.
- `deriveTimedHeaders` — headers stating a clock time in their title become
  entries at that time, running until whatever starts next. Only headers timed
  before the service, and only lengthless ones: a header carrying length would
  shift the service if it were pulled out of the run.
- `leadIn` — `{ title, duration }` ending where the first derived entry starts, or
  `null` for none.
- `inferredEntries` — entries the plan holds nowhere at all, positioned by an
  anchor (`pre-start`, `service-start`, `service-end`) plus a signed offset. The
  settings panel owns the `pre-start` chain as a table of lengths and recomputes
  the offsets; entries on other anchors are left alone.
- `titleStrip` — patterns removed from every title: what the run sheet carries for
  the people reading it and a timer screen has no use for. The shipped pair are the
  per-service suffix, which is how `Doors Open // 9am` becomes `Doors Open`, and a
  video's own running time, which is how `Father's Day VID (1:58)` loses the
  `(1:58)`. A duration is matched as a clock inside brackets on purpose, so it
  takes `(1:58)` and leaves `(Incl. Ministry & Altar Call)` alone. A bare string is
  still read as a list of one.
- `normaliseTitleCase` — give a title the run sheet SHOUTS leading capitals, so
  `PRAISE & WORSHIP` becomes `Praise & Worship`. A printed run sheet is scanned
  across a page and a rundown is read at a glance off a timer screen; the two do
  not want the same typography. Only a title that is **entirely** upper case is
  touched, because a single lower case letter means somebody cased it on purpose
  and recasing it would spell `EOS Announcements` as `Eos Announcements`. A word
  glued to a digit is left alone for the same reason, so `8:05AM` survives.
- `splitIncluded` — an item whose title lists what it includes becomes one entry
  per thing. "Message (Incl. Ministry & Altar Call)" is three things on one row:
  the sheet has no reason to separate them and the desk very much does. The message
  keeps the item's whole length and the parts follow it at nothing, for the stage
  producer to give a time to on the day or delete when the week does not need them.
  A part is resolved by title like any entry, so a rule can reach "Altar Call".
- `followOn` — an entry added straight after a matched item, taking time the item
  is held back from. `hold` is what the item is given and the entry that follows
  takes the remainder, so the run's total is unchanged and nothing after it moves.
  The shipped rule holds the prayer meeting to ten minutes and gives the rest of
  its slot to `End Of Prayer Meeting`: the plan books the auditorium from 8:20 to
  doors, but the room is only praying for the first ten minutes and the changeover
  wants a cue of its own. An item the plan makes *shorter* than its hold keeps the
  hold and warns, because a back-timed run lengthens at its start.
- `titleWords` — how a particular word is spelled, whatever the sheet does with it.
  Casing cannot settle this on its own: `Father's Day VID` and `EOS Announcements`
  are the same shape, and one is short for "video" while the other is said out loud.
  Nothing reads that off the letters, so `VID` is named here and everything else is
  left as the sheet writes it.
- `respectMasterExclusions` — honour the per-service exclusions, so each service
  takes only the items PCO keeps in it. Off, every service takes the whole run
  sheet, both halves of a per-service pair included.
- `serviceNames` — the block names, chronologically. A name that states a time is
  only used for a service starting at that time; see "Naming a service".

`pco-rules.example.json` next to this file carries a full example.

## Verifying against a real plan

Credentials are a PCO Personal Access Token: an Application ID + Secret pair
created at <https://api.planningcenteronline.com/oauth/applications> under
_Personal Access Tokens_. They are sent as HTTP Basic and read from the
environment only — nothing is written to disk.

```sh
export PCO_APP_ID=...
export PCO_SECRET=...

cd apps/server
pnpm tsx src/services/pco-service/dev/pcoProbe.ts --service-type "Central AM"
```

The probe lists service types, upcoming plans, plan times grouped by day, and
items, then prints the generated rundown and the service profiles. Useful flags:

- `--day 2026-08-23` — build for a specific date
- `--plan 71234567` — a specific plan instead of the next upcoming one
- `--rules ./my-rules.json` — try alternative rules without touching the app
- `--raw pco-raw.json` — dump the API payloads for turning into a test fixture
- `--service-type-id 12345` — skip the name lookup (or set `PCO_SERVICE_TYPE_ID`)

There is also an offline preview that needs no credentials, driven by the
transcribed 23 August sheet:

```sh
pnpm tsx src/services/pco-service/dev/pcoPreview.ts
```

`PcoCredentials` is deliberately the only auth-shaped type in the client, so an
OAuth bearer token can replace the Basic header later without touching the
builder or any calling code.

## Not done yet

- Reaching a day of a plan from a recall **before** it comes round. A recall takes
  the soonest service or rehearsal from today, so on a run of three nights it gives
  tonight's; it cannot be asked on the 11th for the 13th. The import page can reach
  any day of the plan.
- Editing hand-written pattern rules in the panel, and reordering rules.
- A length for a timed heading. The plan states when the briefing starts and not
  how long it runs -- that is decided by whatever follows it -- so the row shows a
  start and no length.
- OAuth 2, if this ever needs to serve more than one organisation.
