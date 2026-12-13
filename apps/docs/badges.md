# Public status badges

Published status pages expose an embeddable SVG:

```markdown
[![Service status](https://your-app.example/api/public/status/services/badge.svg)](https://your-app.example/status/services)
```

Replace the origin and `services` with your published page's slug. **Status pages → Badge** opens the SVG. Draft/nonexistent pages return the same non-cacheable 404. No private monitor-ID badge endpoint or customizable SVG/query parameters exist.

The badge shows the public page title (up to 40 Unicode characters) and aggregate observed state:

1. **down** if any active selected monitor is confirmed DOWN;
2. **unknown** if coverage is stale/pending/missing, timestamps are unusable, there are no selected monitors, or all are paused;
3. **maintenance** if no DOWN/unknown condition applies and any selected monitor is in maintenance;
4. **operational** only when all remaining active selected monitors are UP.

Paused monitors are excluded. Duplicate selected IDs count once; deleted-but-still-selected IDs produce unknown coverage. One-off and recurring maintenance are respected. Manual incident text is not interpreted as a health state or included in the badge.

Only the published title and aggregate state appear in the badge. It does not expose individual monitors, targets or credentials.

Badges can be cached publicly for 30 seconds. Unpublishing does not remove copies already saved by third parties.
