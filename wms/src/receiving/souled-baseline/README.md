# Souled receiving — transfer baseline (verbatim, do not edit)

Copied unchanged from the Souled Inventory Hub technical export of 2026-11-29 (owner-authorized transfer, Derek, 2026-11-29).
- Source commit pinned in the export: `34fd1513bcb319f142f3d45859565f6967254362` (receiving code identical to the production
  publication `839df7b8a40c27f0044291b6f88cd4f85234b877`; the export states the two differ only in README.md).
- Effective production schema read 2026-11-29 20:47 UTC (PostgreSQL 17.6): kept outside the repository (it covers all of
  Souled, not only receiving); the receiving functions ported here cite it by name. Reference only.
- The Nexus host in the export was redacted by Souled (`nexus-project.invalid`); ShipBay uses its own bridge and keys.

This folder is the reference the ShipBay port is diffed against. It is not built into the WMS. The adapted ShipBay
version lives next to it; every difference must be branding, 3PL terminology or a required integration adapter
(see `claude/shipbay-souled-receiving-transfer-2026-11-29.md` in the project).
