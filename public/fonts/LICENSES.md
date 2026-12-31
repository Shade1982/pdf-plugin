# Font licences

Bundled handwriting fonts used for typed signatures:

| Font | Author | Licence |
| --- | --- | --- |
| Dancing Script | Pablo Impallari | SIL Open Font License 1.1 (see OFL.txt) |
| Caveat | Pablo Impallari | SIL Open Font License 1.1 (see OFL.txt) |
| Great Vibes | TypeSETit | SIL Open Font License 1.1 (see OFL.txt) |
| Homemade Apple | Font Diner | Apache License 2.0 |

Sources: https://github.com/google/fonts

Bundled text fonts, metric-compatible with common office fonts so that
replaced text keeps its width (used when a document's own font lacks a glyph,
and offered in the text tool):

| Font | Stands in for | Author | Licence |
| --- | --- | --- | --- |
| Liberation Sans / Serif / Mono 2.1.5 | Arial / Times New Roman / Courier New | Red Hat, Ascender | SIL Open Font License 1.1 (see OFL.txt) |
| Carlito | Calibri | Łukasz Dziedzic (tyPoland) | SIL Open Font License 1.1 |
| Caladea | Cambria | Carolina Giovagnoli, Andrés Torresi (Huerta Tipográfica) | SIL Open Font License 1.1 |
| Gelasio | Georgia | Eben Sorkin | SIL Open Font License 1.1 |

Sources: https://github.com/liberationfonts/liberation-fonts, https://github.com/google/fonts.
These files are subsets (Latin ranges, no hinting) produced with `scripts/subset-fonts.sh`;
Gelasio is instanced from the variable font at weights 400 and 700.
