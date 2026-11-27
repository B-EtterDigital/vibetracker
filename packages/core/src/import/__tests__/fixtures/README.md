# Import fixtures

Captured from the live source, then stripped of anything personal.

| File | What it is | Captured |
|---|---|---|
| `viberank-profile.html` | The three flight rows of a real public `viberank.app/profile/<handle>` page that carry its data, in the page's own chunked form. The handle, name and avatar are replaced, and every amount is multiplied by a different factor per day, so neither the figures nor their shape belong to a real person. Structure, escaping, dates and model names are as captured. | 2026-11-27 |
| `viberank-not-found.html` | The rows of the real page Viberank serves (HTTP 404) for a handle nobody has submitted under. | 2026-11-27 |

When a source changes its format, capture a new page, scrub it the same way and add it beside
the old one. A parser must keep reading the old capture or fail on it with `format_changed`.
