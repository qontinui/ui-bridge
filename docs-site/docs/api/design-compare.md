# Design Compare & Style Fingerprint

Two endpoints measure how one page differs from another, without judging it:

| Route                            | Handler            | What it answers                                                                                                    |
| -------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `POST /design/compare`           | `compareDesigns`   | How a target page differs from a reference, dimension by dimension: layout bands, geometry, type, palette, spacing |
| `POST /design/style-fingerprint` | `styleFingerprint` | A per-component style vector of one page and, with `against`, its per-component distance to another                |

Paths are relative to the UI Bridge base path your server mounts. Both are served by the direct server handlers and the browser relay with one model (`specs/design-compare-request.ts`, over the pure `specs/design-compare-body.ts`), and by `@qontinui/ui-bridge-native` (see [React Native](#react-native)).

**Neither route returns an overall score, a total, a weighted sum, a grade or a similarity percentage.** Every number in either response is one named quantity with its unit and derivation. A consumer that has to order results may use only orderings that combine no components: Pareto fronts, per-component ranked lists, or a lexicographic order over a declared component sequence. A weight vector over the components is an overall score by another name.

`POST /design/evaluate/diff` answers a different question: two captures of the same app, joined by `elementId`. Compare joins elements across pages and sites, where ids do not survive.

## Sides: stored or live

Each side of a body is one of:

- `{ "snapshot": … }` — a stored capture: a `ui-bridge/design-snapshot@1` envelope, an array of up to 4 envelopes (one per viewport width), a bare `ElementDesignData[]` (what `/design/snapshot` returns), or `{ "elements": [...], "viewport": {...} }`. An unknown `schema` string is refused, never read best-effort.
- `{ "live": { "scope"?, "elementIds"?, "maxElements"? } }` — a capture of the open page: `scope` is `"registered"` (default) or `"document"`, `elementIds` narrows registered scope, and `maxElements` defaults to and may not exceed `MAX_COMPARE_ELEMENTS`.

At most one side of a request may be `live`, because one page is open per transport. Comparing two stored snapshots is the normal case for a reference library.

Each envelope, and each side across all its envelopes, carries at most `MAX_COMPARE_ELEMENTS` elements; more is refused with `UB-VALIDATION-ERROR` naming the cap, never truncated.

A live capture reads every element's computed styles (only the properties a dimension reads), its rect in document coordinates, its role, its nearest sampled ancestor and the backdrop painted behind it. In registered scope the element's registry label is read; in document scope a leaf element's visible text is read through the redaction-safe reader, and a `data-bridge-redact` element's text is never read as a label.

**Labels are used for matching and never returned.** Responses carry ids, roles and the pass that matched, and an echoed snapshot (`returnSnapshots`, `returnSnapshot`) has every `label` key stripped, so no page content leaves through these routes. A caller that stores a live capture for later comparison stores it without labels; the text passes then find nothing on that side, and structure matching still pairs elements.

## `POST /design/compare`

```json
{
  "reference": { "snapshot": { "schema": "ui-bridge/design-snapshot@1", "...": "..." } },
  "target": { "live": {} },
  "options": {
    "viewportWidthTolerancePx": 0,
    "maxMatchDistance": 0.25,
    "maxListed": 50,
    "bandGapPx": 1,
    "matching": "text-and-structure",
    "returnSnapshots": false
  }
}
```

The response `data` is `{ status, reason?, viewport, pairs, unpairedViewports, excluded, capture, snapshots?, timestamp, durationMs }`:

- **Viewports.** Widths must match within `viewportWidthTolerancePx`; nothing is rescaled. A mismatch answers `status: "not-comparable"`, `reason: "viewport-mismatch"`, every dimension `unknown`. With several envelopes per side, each width pairs with its counterpart (closest first) and gets its own entry in `pairs`; a width on one side only is listed in `unpairedViewports`.
- **Matching** (`pairs[].matching`). Elements pair only within one role. With `matching: "text-and-structure"` (default) pass 1 pairs an equal label with an equal structure signature, pass 2 an equal label, pass 3 an equal structure signature in the same aligned band within `maxMatchDistance`. With `"structure-only"` only pass 3 runs and labels play no part, for pairs whose text is disjoint by construction (a replica against its original). `matchedBy` counts per pass that ran; unmatched elements are listed per side with `{ distinct, listed, dropped }` truncation.
- **Dimensions** (`pairs[].dimensions`): `layout`, `geometry`, `typeScale`, `palette`, `spacing`, `surface`, `components`. Each is `{ status: "measured" | "unknown", reason?, reference, target, differences }`. Lengths are px, shares are in [0, 1], colour distances are ΔE2000.
- **Geometry is band-relative.** A matched pair's `dx` / `dy` are measured from the origin of the band each element sits in, and a band's origin is the extent of its members: the smallest `x` and the smallest `y` among them. So a band moved as a whole shifts none of its elements, but adding or removing a band's leftmost or topmost element moves that band's origin, and every other element in the band then reads as shifted by the same amount.
- **Unknown is first-class.** A dimension with nothing to compare is `unknown` with a reason (`viewport-unknown`, `viewport-mismatch`, `coordinates-not-document-relative`, `color-scheme-mismatch`, `no-elements`, `no-values`, `no-matches`), never `differences: {}`. Two empty snapshots are `unknown` / `no-elements` everywhere, not zero difference.
- **Exclusions are counted.** Hidden and zero-area elements leave every dimension and are counted in `excluded`.
- **`capture`** says where each side came from: `{ "source": "stored", "snapshots": n }` or `{ "source": "live", "scope", "elementsAvailable", "elementsSampled", "elementCapReached", "notes", … }`.

## `POST /design/style-fingerprint`

```json
{
  "side": { "live": {} },
  "against": { "snapshot": { "schema": "ui-bridge/design-snapshot@1", "...": "..." } },
  "returnSnapshot": false
}
```

`side` takes one snapshot (a fingerprint is per viewport). `against` is optional and may be a side or a stored fingerprint (`ui-bridge/style-fingerprint@1`; another version is refused).

The response `data` is `{ version, fingerprint, distance?, capture, snapshot?, timestamp, durationMs }`. `fingerprint.components` lists every component as `{ id, group, value, unit, derivation, status, reason? }`:

- **`token`** components (heading-to-body ratio, type-scale ratio, type steps, weight spread, family count, line-height ratio, palette size, lightness and chroma spread, radius family, shadow softness, border share, spacing base unit and steps) depend only on the style values in use and their counts. They are what "the same design language" means and should stay stable across layouts.
- **`composition`** components (`whitespaceShare`, `density`, `imageShare`, `accentShare`) are area shares and move with layout. They need the page area, so without a document coordinate space they answer `unknown` / `page-area-unknown`.

`distance.components` holds one entry per component, `{ id, a, b, delta, deltaUnit }`: `|ln(a/b)|` for ratios and counts (`log-ratio`), `|a − b|` for shares (`share-points`) and in the component's own unit otherwise. Unknown on either side is `unknown`. The entries are never summed.

## From code

The pure functions take stored snapshots and need no DOM:

```ts
import {
  compareDesignSnapshots,
  computeStyleFingerprint,
  fingerprintDistance,
} from '@qontinui/ui-bridge/specs';

declare const reference: unknown; // a stored ui-bridge/design-snapshot@1 envelope
declare const target: unknown;

const comparison = compareDesignSnapshots(reference, target, { matching: 'structure-only' });
const distance = fingerprintDistance(
  computeStyleFingerprint(reference),
  computeStyleFingerprint(target)
);
```

A browser host captures the open page with `captureCompareSnapshot` from the root entry, which is what a `live` side runs:

```ts
import { captureCompareSnapshot } from '@qontinui/ui-bridge';

const { snapshot, capture } = captureCompareSnapshot([], { scope: 'document' });
```

The returned snapshot carries labels for matching; strip them (`stripCompareLabels` from `@qontinui/ui-bridge/specs`) before storing it anywhere page text must not go.

## React Native

`@qontinui/ui-bridge-native` serves both routes from each registered element's flattened StyleSheet and layout, through its optional `@qontinui/ui-bridge` peer; a peer that predates these functions answers `COMPARE_NOT_AVAILABLE`. A native live capture is registered scope only (`scope: "document"` answers `INVALID_REQUEST`), takes its viewport from the host's screen dimensions, has no scroll offset (`coordinateSpace: "viewport-unknown-scroll"`) and no DOM parentage, so its structure is geometric and its area components are `unknown`.

## Errors

A malformed body — a missing side, a side with both or neither of `snapshot` and `live`, two `live` sides, an unknown schema, an over-cap element count, a `matching` other than the two modes, a fingerprint of another version — answers `UB-VALIDATION-ERROR` on both web transports and `INVALID_REQUEST` on native.
