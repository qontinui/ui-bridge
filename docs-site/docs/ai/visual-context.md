# Visual Context

Visual Context is UI Bridge's answer to "what is on the screen right now, in a
form an LLM can read". It comes in two layers, and they are answered by
different processes:

| Layer        | What it produces                                                     | Who answers                  |
| ------------ | -------------------------------------------------------------------- | ---------------------------- |
| **Semantic** | Structured, text-only snapshots, diffs and summaries of the registry | The SDK, in-page             |
| **Pixel**    | Screenshots, OCR, VLM captions, visual baselines                     | The runner, over `/vision/*` |

Everything in the semantic layer works with no runner attached. The pixel layer
needs one — see [Pixel-level vision](#pixel-level-vision) below.

## Semantic Snapshots

`SemanticSnapshotManager` turns a control snapshot into an AI-readable
`SemanticSnapshot`: every element with a generated description and aliases,
plus form state, modal state, focus, and a prose summary.

```typescript
import { createSnapshotManager, getGlobalRegistry } from '@qontinui/ui-bridge';

const registry = getGlobalRegistry();
const snapshots = createSnapshotManager();

const snapshot = snapshots.createSnapshot(registry.createSnapshot());

console.log(snapshot.summary); // LLM-readable prose
console.log(snapshot.elementCounts); // { button: 4, input: 2, link: 7, ... }
console.log(snapshot.focusedElement); // 'email-input'
```

Over HTTP: `GET /ai/snapshot` (add `?includeForms=true` for DOM-level form
detail).

### The Snapshot Shape

```typescript
interface SemanticSnapshot {
  timestamp: number;
  snapshotId: string;
  page: PageContext;
  elements: AIDiscoveredElement[];
  forms: FormState[];
  activeModals: ModalState[];
  focusedElement?: string;
  summary: string;
  elementCounts: Record<string, number>;
  visibilityUnmeasured: string[]; // ids whose visibility is unknown, not hidden
  formsDetail?: FormsResponse; // only when includeForms is set
  networkActivity?: { inFlightCount: number /* … */ };
  contributions?: Record<string, SemanticContribution>; // see below
}
```

### Contributions

Some parts of a page are not elements the snapshot can describe — a 3D scene,
say. A producer registers a **semantic contributor** on the registry, and every
semantic snapshot carries its answer under `contributions[name]`:

```typescript
import { getGlobalRegistry, type SemanticContribution } from '@qontinui/ui-bridge';

const registry = getGlobalRegistry();
const dispose = registry.registerSemanticContributor(
  'scene:city',
  (): SemanticContribution => ({
    summary: 'Scene city: 8 of 11 entities visible.',
    digest: 'a1b2c3', // equal digests mean "nothing meaningful changed"
    facts: { visible: 8, entities: 11, frozen: false },
  })
);
```

`GET /ai/snapshot` and `GET /ai/diff` read the registry's contributors. A
manager you build yourself reads them only when given a `contributionSource`:
`createSnapshotManager({ contributionSource: () => registry.getSemanticContributions() })`.
The key is absent when no contributor answered. A contributor that throws,
whose answer throws while it is read (a getter that throws, or a revoked Proxy
of anything but a function as the answer or as `facts`), or whose answer is
malformed (a `summary` or `digest` that is not a string, `facts` that is not a
plain object, or a fact that is not a string, a finite number, a boolean or
`null`), is left out whole. A plain object is one whose prototype is this
realm's `Object.prototype` or `null`, so a `Map`, a class instance or an
object built in another realm (an iframe's) is not one. A well-formed answer
is served as a copy of its `summary`, `digest` and `facts`, made by the one
read that checked it, so a contributor that later edits the object it
answered changes no snapshot already taken; a `-0` fact is served as `0`, the
number JSON carries. The diff lists
`contributionChanges: [{ name, before, after, changedFacts }]` for each
contributor whose `digest` changed (or that appeared or disappeared), and
`hasSignificantChanges` counts them unless called with
`{ contributions: false }`. The change tracker (action settle,
`waitForChange`, the timeline) and the background observer pass `false`: a
running scene's digest moves every tick, and counting it would keep an action
from settling. Core redacts nothing a contributor answers: redacting its own
content is the contributor's job.

Transports: the in-process server (`createHandlers`, `createAIHandlers`)
and the relay carry contributions on both
routes, and every one of them computes `GET /ai/diff` through the same door
(`createSemanticDiffDoor`), so a relay client reads a contribution change from
`/ai/diff` like any other client.

### Snapshot History

The manager keeps no history: each `createSnapshot` answers a snapshot and
forgets it. Keep the snapshots you want to diff against yourself, or let
`GET /ai/diff` do it: its door keeps its own bounded history (see
[Semantic Diffs](#semantic-diffs)).

For a named point you want to come back to, the server exposes snapshot
bookmarks: `POST /ai/bookmarks`, `GET /ai/bookmarks`,
`GET /ai/bookmarks/:name`, `GET /ai/bookmarks/:name/diff`,
`DELETE /ai/bookmarks/:name`.

## Page Summary

For prompts where a full snapshot is too much, `generatePageSummary` produces a
compact prose description. It returns **a plain string** — there is no
structured summary object:

```typescript
import { generatePageSummary } from '@qontinui/ui-bridge';

const summary = generatePageSummary(elements, { title: 'Login', pageType: 'form' });
console.log(summary);
// Page: "Login"
// Type: Form
// 2 inputs, 1 button, 1 link
// …
```

Over HTTP: `GET /ai/summary`, whose `data` field is that string. The handler
falls back to a DOM scan when the registry is empty, so an unregistered page
still yields a summary.

`generateSnapshotSummary` does the same for an existing `SemanticSnapshot`, and
`serializeSnapshot` renders one to a compact transport form.

## Semantic Diffs

`SemanticDiffManager` answers "what changed" between two snapshots:

```typescript
import { createSnapshotManager, createDiffManager, getGlobalRegistry } from '@qontinui/ui-bridge';

const registry = getGlobalRegistry();
const snapshots = createSnapshotManager();
const diffs = createDiffManager();

diffs.update(snapshots.createSnapshot(registry.createSnapshot())); // seeds; returns null

await clickSomething();

const diff = diffs.update(snapshots.createSnapshot(registry.createSnapshot()));
console.log(diff?.summary); // prose description of the change
console.log(diff?.changes.appeared, diff?.changes.disappeared, diff?.changes.modified);
console.log(diff?.appearedTotal, diff?.disappearedTotal, diff?.modifiedTotal);
```

Each of `changes.appeared`, `changes.disappeared` and `changes.modified` holds
at most `maxModifications` entries (20 by default), in snapshot order. The diff
says how many there were and whether the list was cut: `appearedTotal` /
`appearedTruncated`, `disappearedTotal` / `disappearedTruncated` and
`modifiedTotal` / `modifiedTruncated`. The summary names at most that many
appeared and disappeared elements and counts the rest (`... and 2980 more`).
The probable trigger, the suggested actions and the content changes are derived
from every appeared, disappeared and modified element, not only the listed ones. A check
that must see every element passes `{ maxModifications: Infinity }` to
`computeDiff`, as the change tracker's predicates (`waitForChange`) and the
effect verifier do. Such an uncapped diff carries an empty `summary`;
`capDiff(diff, max)` cuts it to what a caller is answered and writes the
summary, as the change tracker does with its `diffConfig.maxModifications`
(`capDiff(diff, Infinity)` answers it whole).

`diffFrom(snapshot)` diffs an arbitrary earlier snapshot against the latest one,
and `reset()` clears the baseline. Two helpers make the result easy to gate on:

```typescript
import { hasSignificantChanges, describeDiff } from '@qontinui/ui-bridge';

if (hasSignificantChanges(diff)) {
  console.log(describeDiff(diff));
}
```

Over HTTP: `GET /ai/diff` (diff since the route's newest snapshot — its
last `GET /ai/diff` or `GET /ai/snapshot` — or, with `?since=`, since the
snapshot that names: a `snapshotId`, or a timestamp in milliseconds picking
the newest retained snapshot at or before it; a `since` naming no snapshot the
route still keeps is refused `UB-VALIDATION-ERROR`, naming the oldest it
keeps), `POST /ai/scoped-diff`, `POST /ai/summarize-diff`, and
`POST /ai/execute-with-diff` to perform an action and get its diff in one
round trip.

Every `GET /ai/diff` and `GET /ai/snapshot` the route answers records one
snapshot, a `since` read included, so a snapshot can be named only while the
route still keeps it: a loop that passes the same `since` is refused once that
snapshot is evicted. To poll, pass each answer's `toSnapshotId` as the next
`since`. A timestamp names the newest retained snapshot taken at or before it,
so two snapshots taken in the same millisecond resolve to the later one; pass a
`snapshotId` for an exact baseline. An empty `since` is not read as absent: it
is refused like an id the route never issued.

The route bounds what it keeps. Each retained snapshot holds every registered
element, so the route keeps its newest snapshots while they hold at most 50,000
elements in all and there are at most 10 of them, evicting the oldest first,
and it always keeps the newest one. With those defaults a page of 3,000
elements keeps 10 snapshots, a page of 20,000 elements keeps 2, and a page of
60,000 elements keeps only the newest. `createSemanticDiffDoor` takes both
bounds as `maxRetainedElements` and `maxRetainedSnapshots`. A `GET /ai/snapshot`
records its snapshot once and answers a capped copy of it, so editing an answer
in process cannot change what a later `since` diffs from.

A refused `since` answers what the route saw as `data` beside the message:
`{ since, oldestRetained, retained }`, where `oldestRetained` is
`{ snapshotId, timestamp }` of the oldest snapshot the route keeps (`null`
while it keeps none) and `retained` is how many it keeps. To recover, pass
`data.oldestRetained.snapshotId` as `since`, or drop `since`. Every door
answers it: the in-process server and the relay.

`GET /ai/categorize-last-diff`, `POST /ai/scoped-diff`,
`POST /ai/summarize-diff` and `POST /ai/structured-changes` are computed by
one module on every door, so a relayed read reports what the in-process server
reports. With a `fromBookmark` (saved by `POST /ai/bookmarks`), the scoped,
summary and structured reads diff from that bookmark; without one, the scoped
and structured reads diff from the route's newest `/ai/diff` snapshot, and
categorize and the summary read the last diff the change tracker computed (an
`execute-with-diff`, or a summary from a bookmark). With nothing to compare,
categorize and the scoped diff answer `null`, and the summary and structured
changes are refused (wire code `UB-UNKNOWN-ERROR`, internal codes `NO_DIFF` and
`NO_SNAPSHOT`, the cause in the message); an unknown bookmark answers
`null` for the scoped diff and is refused `UB-ELEM-NOT-FOUND` for the summary
and structured changes.

Over the relay, each tab's page keeps its own `/ai/diff` history. An unpinned
read goes to one tab the relay picks, normally the primary, so it need not reach the tab an earlier read reached. Two cases instead reach several tabs, each of which can record a snapshot: while every connected tab is demoted after an unanswered command, an unscoped read reaches every open SSE tab on its relay instance (a connected WebSocket tab takes it alone); and with a relay bus, an unscoped read served by an instance holding no tab reaches every tab on the other instances. A caller scoped by `X-Caller-User-Id` reaches only its own tabs. So pin `?tabId=` on a
polling diff, on a diff that passes `since`, and on the `GET /ai/snapshot`
whose id you pass.

An unpinned diff comes from whichever tab answered it, and the relay names that
tab in the response's `_meta.answeredBy` (so does `GET /ai/snapshot`): pin
`?tabId=` to that id to keep reading the same history. `answeredBy` is absent
when the relay cannot name the tab (a broadcast with no primary), which is
UNKNOWN, never the tab you asked for. The Python clients take
`ai.diff(since=..., tab_id=...)`; they return the response's `data` only, so
they cannot read `_meta.answeredBy`.

The response's `success` is the action's verdict. A failed action answers
`{ success: false, error, code, data }`, with the inner action's error and
code on the envelope and the full result — `actionSuccess: false`,
`actionResult`, and the diff around the failure — kept under `data`. Both the
in-process server and the relay path answer this way.

## Configuration

`SemanticSnapshotConfig` — merged over `DEFAULT_SNAPSHOT_CONFIG`:

```typescript
import { createSnapshotManager, getGlobalRegistry } from '@qontinui/ui-bridge';

const registry = getGlobalRegistry();
const snapshots = createSnapshotManager({
  analyzeForms: true, // detect and summarise forms
  detectModals: true, // detect blocking modals
  inferPageType: true, // classify the page (form, list, detail, …)
  generateDescriptions: true, // generate element descriptions
  useAnnotations: true, // merge in the annotation store
  includeForms: false, // attach DOM-level form discovery detail
  maxElements: 500, // hard element cap
  maxTokens: 0, // token budget; 0 = unlimited
  contributionSource: () => registry.getSemanticContributions(), // contributions
});
```

`SemanticDiffConfig` — merged over `DEFAULT_DIFF_CONFIG`:

```typescript
import { createDiffManager } from '@qontinui/ui-bridge';

const diffs = createDiffManager({
  ignoreInsignificant: true,
  trackedProperties: ['visible', 'enabled', 'focused', 'checked', 'value', 'textContent'],
  generateSuggestions: true,
  maxModifications: 20,
});
```

There is no `includePositions` / `includeBoundingBoxes` / `textFormat` option:
element geometry is already carried on each element, and the output format is
fixed.

## Pixel-Level Vision

Screenshots and anything derived from them are **runner-direct**. The route
table is the single source of truth, so the SDK ships stubs for twelve of the
thirteen `/vision/*` routes that return `RUNNER_REQUIRED` when no runner is
mounted:

| Route                            | Purpose                                                                  |
| -------------------------------- | ------------------------------------------------------------------------ |
| `POST /vision/capture`           | Capture a screenshot                                                     |
| `POST /vision/annotate`          | Capture with element overlays drawn                                      |
| `POST /vision/diff`              | Pixel diff against a previous capture                                    |
| `POST /vision/raw`               | Raw capture, no post-processing                                          |
| `POST /vision/extract`           | OCR — visible text with bounding boxes                                   |
| `POST /vision/describe`          | VLM caption of the capture                                               |
| `POST /vision/analyze`           | Declarative analyzers (layout, typography, colour, …)                    |
| `POST /vision/assert`            | The visual assertion DSL — evaluated in the tab without a runner (below) |
| `POST /vision/baseline`          | Record a visual baseline                                                 |
| `GET /vision/baselines`          | List recorded baselines                                                  |
| `POST /vision/mutation-occurred` | Frontend → runner mutation signal                                        |
| `GET /vision/cache/:sha256`      | Stream a cached capture                                                  |
| `GET /vision/health`             | Vision pipeline health                                                   |

### `POST /vision/assert` without a runner

The relay (`createRelayHandlers`) and the in-process handlers
(`createHandlers`) evaluate `/vision/assert` **in the tab**. Five kinds read
only what the page itself can measure, and they get a verdict:

| Kind                  | What the tab measures                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contrast_meets_wcag` | The text colour against the backdrop composited under its first rendered text run, with every translucent layer the hit test shows above the text (a scrim) composited over both. An ancestor of the text that the hit test lists above it (for a stretched link's positioned `::after`, or a shadow tree's overlay) adds only what it draws over the text: its own background stays beneath the text, unless a negative `z-index` sinks the text past it. WCAG large-text thresholds (AA 3:1 / AAA 4.5:1 at 24px, or 18.66px bold). A layer covering the text, or painting over it in a way the DOM cannot read (an image, a filter, its own text or generated content, or its border, a scrollbar or an inset box-shadow over the text), is `unknown`, and so is a border, scrollbar or inset box-shadow beneath the text that reaches it, or generated content positioned beneath it, where the backdrop shows through. So is a `pointer-events: none` layer the hit test cannot place that paints at the text's position: its background, its frame, its own text, or its `::before` / `::after`. Text whose own element the hit test lists twice, with layers between (its text and its own positioned `::after`, as a stretched link under a veil), is `unknown` too                                                                                                                      |
| `text_fits_container` | A block-level element's `scrollWidth`/`scrollHeight` (borders and scrollbars included) against its border box, rounded up. An inline element is measured by its own line fragments against the content box of the block it lays out in, so a sibling's overflow is not its own. Both sides are layout pixels, so a CSS transform neither causes an overflow nor hides one. An element with no text is `unknown`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `no_overlap`          | Border boxes, after the `tolerance_px` inset                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `element_above`       | Paint order from `document.elementsFromPoint` inside the pair's visible intersection (never scrolls)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `no_clipping`         | Each registered element against the padding box of its nearest ancestor with `overflow` `hidden` or `clip`, or paint containment (`contain: paint`, `content-visibility: auto` or `hidden`), moved by its `overflow-clip-margin` where the browser applies one. An outermost `<svg>` that is not `overflow: visible` clips at its content box unless its own `overflow-clip-margin` moves the edge, and one nested in another clips at its viewport when its `overflow-x` is `hidden`, `clip` or `scroll`; neither scrolls. Edges are read as drawn, so a mirrored box's left edge is its right one on screen. A scroll container (`overflow` `auto` or `scroll`) clips only past the edge it scrolls from (its block-start and inline-start edges: top and left by default; in a vertical writing mode the block-start edge is the right one under `vertical-rl` and `sideways-rl` and the left one under `vertical-lr` and `sideways-lr`, and the inline-start edge the top one, the bottom one under `sideways-lr`; `direction: rtl` moves the inline-start edge to the opposite side; swapped along a reversed flex container's reversed axes), where no scroll position reaches: what is scrolled out past its far side is reachable, and only its own box is compared further out. The page's own scroll (the viewport) is not a clip. No element inside a clipping ancestor is `unknown` |

The tab hands every box over unrounded, and each kind rounds it as vision-core
does: `text_fits_container` rounds its box's width and height up, and the
geometry kinds (`no_overlap`, `element_above`, `no_clipping`) round each edge to
the nearest pixel, so two boxes that share a fractional edge do not overlap.

The evaluator is a port of the runner's (vision-core) and is held to it by
vision-core's own conformance fixture (`rust-vision-core/tests/fixtures/
vision_assertions_conformance.json`), so both paths give the same answer for
the same snapshot once the runner builds against a vision-core that carries the
fixture's rules. Shadow DOM: covers inside open shadow roots are hit-tested at
any depth; a _defined_ custom element with no open shadow root lying over the
text, and text held directly by an OPEN shadow host (so its shadow tree paints
it), make contrast `unknown`; an element slotted into an open root is measured
through its slot, whose ancestors in the shadow tree are read beneath it.
Beneath the text nothing else of a shadow tree is read: a layer of that tree
beside the slot, painting beneath the slotted text (a background `div`
positioned behind the slot), and the shadow tree of a host that light-DOM text
is laid over (a banner component whose shadow `div` paints its backdrop) are
not seen, and such a host is read by its own box alone, so contrast is measured
against what lies under them and can pass or fail wrongly. A
closed shadow root cannot be read: a scrim inside one
attached to an undefined tag or a built-in element (such as `div`) is not seen,
unless it lies over text slotted into that same element, which the hit test
then lists above its own text, so contrast is `unknown`. Content slotted into a
closed root is measured as if it were light DOM, so it can pass on colours its
shadow tree does not paint. An outer box-shadow and an outline are read
nowhere: one cast over the text by an element whose box misses it (a spotlight
drawn with a large spread or a wide outline), and an outline that a negative
`outline-offset` pulls inside its own box, are not seen, so contrast can pass
on colours they darken. A positioned `::before` / `::after` is read where its
2D transform (`transform`, `translate`, `rotate`, `scale`) places it, turned or
scaled, as every 2D transform and `zoom` above it, and its own `zoom`, draw it.
A fixed one inside an element that holds fixed boxes (a transform, a filter,
`contain`, `content-visibility`, `transform-style: preserve-3d`, a `will-change`
naming one; `will-change: transform-origin` and the like name none) is laid
out against that element's padding box, as an absolute one is against its
containing block (which `will-change: position` makes too). A transform
applies only where the browser applies one: a plain inline box (an `<a>`, a
`<span>`), a ruby box and a `display: contents` element are drawn at their
`zoom` alone, whatever their computed `transform`, and they hold a fixed or an
absolute box only by a filter (or a `will-change` naming one), or an absolute
one by a position; a `display: contents` element holds none. An inline box
split over lines holds its absolute boxes from its first line's start (its
last line's, under `direction: rtl`). Under a 3D transform or a motion path,
on vertical lines (an inline box split over them), or where a turn or a flip
draws such an inline box, the box is not pinned down. One in
normal flow of the text's own element or of an ancestor is laid out beside the
text, so it is read only where its relative offsets or its transform move it at
least half the height of the text's run (half its width, if that is less): one
that a negative margin or a shared grid area lays over the text is not seen,
and one a 3D transform or a motion path moves is read only as far as its
offsets move it. That holds only for text in that element's flow: text
positioned out of it (`absolute`, `fixed`) or floated (a float on a flex or grid
item does not apply) may lie over it, so there it is read as one of a layer
beneath the text is; text that a relative offset or a transform of its own (or
of an element between) moves over it is not seen. One in normal flow of any
other layer beneath the text lies where its place in that layer's flow can put
it: in a block container on horizontal lines, a `::before` from the content
box's top and a `::after` after the last in-flow content, each as deep as
itself and its margins (a line, for a plain inline one), across the box's
width (a block after inline content, below that content's last line box,
leading included). Anywhere in the layer's box elsewhere: a flex or grid item,
columns, a float, vertical lines, a `<button>` or an `align-content` that lays
the content lower, and, for a `::after` or an inline `::before`, a line that an
inline-block, a replaced element or an inline box of another line-height, font
size or `vertical-align` may make taller (a block `::before` is laid out above
the lines and keeps its band). Either reaches past the box as far as the box's
content overflows a side the box does not clip, and anywhere on the screen
where a box a transform turns overflows. One that paints and can reach the text
there makes contrast `unknown`. One at `opacity: 0` paints nothing. A
transparent one of the text's own element or of
a layer beneath the text, whose box the computed style does not pin down (one
its relative offsets nudge, a 3D transform, a motion path), is taken to paint
nothing, so its glyphs and its border are not seen, over the text as well. An
ancestor whose box misses the text (text positioned out of it) paints its
background there no more, but its `::before` / `::after` may (a page backdrop
the body draws with a fixed `::before`, under a footer fixed below the body's
box), so they are read. A click-through `::before` / `::after` (one that
computes `pointer-events: none`) is looked for whatever its element computes;
one whose box is not pinned down is seen only inside its element's own box, or
as far as its offsets and transform move it. An open popover's `::backdrop` is
click-through too, and the top layer draws it over the page: one that paints
over text outside its popover makes contrast `unknown`, even when the popover
or a block holding it is at `opacity: 0`.
Content in the top layer (an open popover, a modal dialog) is read as the
browser draws it, out of its ancestors' transforms, opacity, filters and clips,
at the zoom it inherits, over its own `::backdrop` and that of every top-layer
element holding it (a popover in a modal dialog), and over all of the page. A
page element's `::before` / `::after` under it is read as unreadable, since
where among the page's layers it paints is not resolved (except one with a
negative `z-index` in an element that is a stacking context: it paints just
above that element's background, beneath its content, and is composited there
exactly), and in a modal dialog the page is inert and the hit test lists none
of it, so it is read as
unreadable too: there contrast is `unknown` unless an opaque background of a
top-layer element, or an opaque `::backdrop`, hides the page.
Every
other kind answers per result with `outcome: "unknown"` and
`code: "capability_unavailable_in_build"`. A mixed batch still answers what it
can. Apart from the shadow-tree, shadow, outline and pseudo-element limits
above, anything the page cannot decide is
`unknown` with a code, never `passed`:
a gradient or image under the text, a hit test that cannot show both elements,
an element with no box. An empty assertion list is `unknown` with
`unknownCodes: ["no_results"]`. A malformed body is refused with
`UB-VALIDATION-ERROR` before anything reaches the tab, and so is a
caller-supplied `snapshot`: the tab measures the live page.

The body crosses the relay into a user's tab, so it is bounded where the
runner's is not: at most 1000 assertions per request, 256 entries in any list
(`elements`, `palette`, `dimensions`) and 256 characters in any string. A
larger body is refused with `UB-VALIDATION-ERROR`, and a refusal quotes at most
64 characters of what was sent. Only the validated assertions and the routing
keys (`tabId`) are relayed. No other key of the body reaches the tab,
`settleTimeout` and `skipSettle` included: the tab waits at most its default
500 ms for the page to settle before it measures.

A request must answer within the relay's 8 s command timeout, and a Chromium
timing smoke holds the 1000-assertion limit to it on every run. On its
3200-node page measuring costs under a millisecond per assertion, so a full
batch takes a small part of it. A request that measures contrast also walks
the page once, reading each element's computed style, to find the layers the
hit test cannot see. Each request also takes one registry snapshot to
attribute its answer (`snapshotAttribution`), and that costs about as much as
a `/control/snapshot` of the same page: it grows with the number of
registered elements, whatever the batch size.

A capture result (`capture`, `annotate`, `diff`, `raw`) names its bytes by
`url`, whose literal value is the relative HTTP path
`/ui-bridge/vision/cache/<sha256>`, never by a host file path. `sha256` is the
hash of the route's cache key, not of the image bytes (for `capture` and
`annotate` the key is `v=1|mut=<mutation counter>|req=<request>`; `raw` and
`diff` use their own keys).

The runner contract the SDK's types target also accepts `inline: true` on
`capture`, `annotate` or `raw`, which returns the encoded image as `base64` in
the same response. Over the runner's fixed 5 MiB inline cap
(`INLINE_MAX_BYTES`) it answers HTTP 413 `INLINE_TOO_LARGE`, whose `hint`
carries `url`, `bytes` and `maxBytes`, instead of a truncated string. A runner that predates this contract ignores `inline`.

These replaced the older `/control/*screenshot*` routes. The `/ai/media/*`
routes were retired without a successor: image facts arrive on `find`'s media
rows.
`POST /vision/describe` can fail its structured-parse step and return prose with
`structured: null`; that case is reported as `UB-VLM-STRUCTURED-PARSE-FAIL`.
