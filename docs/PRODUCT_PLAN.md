# ARIA County Portal: from prototype to product

**Audience:** county engineers across the US.
**Bar:** refined, accurate, and quiet about how it is made.
**Inspirations:**
- Waymo: a calm 3D world that shows what the system sees.
- Autodesk / Bentley: engineering precision, plan and profile sheets, property panels.
- Cyvl: road data that is ready to act on.

Status at the start of this plan (2026-11-23): one road (Beaverton Rd, Boone County IL) runs end to end through the
full journey in the wireframes (boards 00–11), on measured LiDAR and 360° photo data, as a local prototype.

---

## Principles

1. **Two surfaces, never mixed.**
   - **The portal** is what a county sees: findings, measurements, actions. Every customer-facing word is engineer
     language.
   - **The QA console** is ours: pipeline flags, model scores, rules, noise floors, review queues, datum notes,
     measurements under review. Nothing from it appears in the portal.
2. **Publish only what has passed.** A measurement reaches the portal only after its QA gate. Anything still in
   doubt is withheld (shown as "not measured"), never shown with a caveat.
3. **Accuracy is a feature, stated once and plainly.** Each dataset has one accuracy statement, written for an
   engineer (for example "Positions ±0.5 ft, checked against USGS 3DEP"). It sits in a single "About this data"
   panel, not on every card.
4. **Every finding is defensible.** Decision rules cite a standard (MUTCD, AASHTO, FHWA, or the county's own
   standard). Those citations live in the QA console and in the methods document, not on screen.
5. **It works where engineers work:** office desktop first, tablet in the truck, printed sheets for the board
   meeting.

## Phases and steps

### Phase 1: A clean, trustworthy portal (now)

**1.1 Content policy and the QA console split.**
- Remove every internal phrase from the portal (inventory below).
- Add a QA mode (`?qa=1` locally; later a role) that shows them again for us.
- Card notes become engineer language, or go.

**1.2 Customer-facing decisions only.**
- The "Measurement to check" items are our data backlog. They move to the QA console, and the affected
  measurements are withheld from the portal until reviewed.
- Ditch low points need their rule validated before they are shown. They are shown only once validated; until
  then they live in QA.
- Decisions keep severity, a plain finding, and the action.

**1.3 Privacy: blur faces and licence plates in every 360° photo** before anything is published. This is a hard
requirement for public-agency use.

**1.4 Exports, so engineers can take the data into their own tools:**
- asset inventory as CSV, GeoJSON and GeoPackage (opens in ArcGIS, QGIS and Civil 3D);
- decisions as CSV;
- strip sheets as PDF.

**1.5 "About this data" panel:** survey date, sensor, coverage, one accuracy line per dataset, contact.

### Phase 2: Accuracy we can sign

**2.1 Vertical datum.** Tie the LiDAR elevations to NAVD88 (measured offset −3.21 ft against USGS 3DEP, σ 0.09 ft),
and confirm the datum with uGRIDD.

**2.2 IRI validation:**
- the Caledonia Rd comparison with IDOT (IRI 72);
- the Garden Prairie repeatability check across two drives;
- publish IRI only within its validated range.

**2.3 Asset review by a person.**
- Replace "AI photo check" with a review workflow in the QA console: accept, correct or reject, with an audit trail.
- The portal shows only reviewed assets, or labels unreviewed ones in one neutral word ("Detected").

**2.4 County standards.** A settings record per county:
- lane width, shoulder, edge drop-off, sign mounting height, clear zone, ditch depth;
- the rating system (CRS, PASER or PCI).

Decisions and section checks run against it. Pass/fail appears only when a standard is set.

**2.5 Distress survey (board 09):**
- the LiDAR intensity image (Colab web export, ready to run);
- crack and patch detection;
- D6433 / PASER / CRS ratings per sample unit.

**2.6 Accuracy benchmarks in CI.** Each data release must meet the stated accuracies before it publishes.

### Phase 3: Product shell

**3.1 Accounts and tenancy.** One county per tenant; roles of engineer, viewer and admin; sign-in (SSO for larger
counties).

**3.2 Multi-county, multi-road data model:**
- a manifest per county;
- a county map on its own GIS (IDOT-style inventory per state);
- the road list with coverage and survey date.

**3.3 Persistence for the workflow:**
- Send for field check, Accept, notes and assignee stored server-side (PostGIS), with history;
- a field-check list on a tablet view.

**3.4 Program builder.** Select a stretch, pick a treatment, apply the county's unit costs, add to a year's program,
export it ("Add to 2027 program", board 08).

**3.5 Performance:**
- tile the heavy layers (contours, sections, point cloud) by 500 ft;
- first view in under 2 s on a county laptop;
- the point cloud streamed (COPC).

**3.6 Reliability:** error and empty states everywhere, offline-tolerant photo viewer, monitoring.

### Phase 4: Refinement

**4.1 Design system.** Tokens and components in one library, with visual-regression tests and a written voice and
tone guide (engineer language, units, MUTCD names).

**4.2 3D quality:**
- the LiDAR intensity image on the pavement;
- a point-cloud mode;
- refined asset models from measured dimensions (pole, crossarm only when detected, sign shapes by MUTCD code);
- camera motion and transitions.

**4.3 Print:** sheets that print like Civil 3D output (title block, county logo, north arrow, scale).

**4.4 Accessibility:** WCAG 2.1 AA, keyboard paths through the journey, screen-reader labels for the 3D views.

**4.5 Onboarding:** a short first-run tour along the journey; help panel.

### Phase 5: Launch

- **5.1** A pilot with Boone County engineers: three sessions, with feedback captured.
- **5.2** A methods document (public): how each number is measured and checked.
- **5.3** Support, release notes, and a data-request process for new roads.

## Inventory: internal language now visible in the portal (to remove in 1.1)

| Where | Text |
|---|---|
| Asset card, legend | "AI photo check (Claude)", "no engineer yet", "Model score", repeatability on Caledonia Rd |
| Decision card | "Rule: …" with thresholds; "Measurement to check" items |
| Card actions | "saved in this browser" |
| Roughness | "noise floor", "noise removed", "unvalidated", "LiDAR noise" |
| Markings | "not bright to the LiDAR" |
| Section | "No county standard is loaded", "edges assumed" |
| Pavement | "crack-detection run" in the empty state |
| Profile | datum note (uGRIDD vs NAVD88) |
| County page | "Each item comes from a stated rule…", "no survey in the portal yet" |

## Decisions needed from the ARIA team (not shown in the portal)

1. The vertical datum tie (+3.21 ft to NAVD88): apply now, or wait for uGRIDD.
2. Which assets are customer-visible before a person has reviewed them.
3. Boone County's standards (lane, shoulder, drop-off, sign height, clear zone) and rating system.
4. Hosting and sign-in (where the portal runs; which counties need SSO).
5. Whether ditch low points ship in the pilot.

## Progress

| Step | Status (2026-11-23) |
|---|---|
| 1.1 Content policy and QA console | **Done.** No internal wording in the portal (automated text check finds none). `?qa=1` turns QA mode on in a browser (rules, review trail, QA-only queue items); `?qa=0` turns it off. |
| 1.2 Customer-facing decisions | **Done.** 31 portal items: low signs, faded centre lines, rough pavement. QA only: 18 measurement checks, 29 ditch low points (until their rule is validated). Out-of-range measurements are withheld (shown as not measured). The Distresses tab and the Rating menu appear only once that data exists. |
| 1.3 Privacy blurring | **Done for Beaverton.** `aria blur-photos` blurs people and vehicle plate bands in all 426 stops (2,556 faces) and serves blurred copies; raw originals untouched. 177 regions in 92 stops; spot-checked (sample, not proof). Open: the old portal's tracked photo folder is unblurred and may be public via gh-pages. |
| 1.4 Exports | **Done.** `aria export --road` writes assets (CSV, GeoJSON, GeoPackage), markings, roughness, profile, README and a zip (no internal fields; suspect values withheld). Downloadable from About this data. Survey date: March 2023 (from the datasets' `captured_on`; day not yet known). |
| 1.5 About this data | **Done.** One panel with what was surveyed and one accuracy line per dataset, plus the download. |

New decision for the team: **the survey date.** No file we hold records it; the LAS header has it, so the next Colab run will print it.
