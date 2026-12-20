# Console review with the shared pod status

The [earlier detail](../../pods/pod-dark-390.png) leads with the process phase. In the same fixture the main container is unready and the sidecar is ready. Compare the [phone](dark-390-pod.png) and [desktop](light-1280-pod.png) views. The headline reports readiness, and inspection retains the process phase, container states and diagnostic reasons.

The [review harness](../../../../../apps/console/e2e/harness/shots.ts) covered 29 fixture states in light and dark at 320, 390, 1280 and 1920 CSS pixels with reduced motion. All 232 captures passed the heading, theme, document width, main width and axe checks. The captures use synthetic data in Chromium. These checks cannot establish live service health, physical device behavior or screen reader usability.

The [review instructions](../../review/README.md#reproduce) regenerate the full matrix. Keep large intermediate captures outside the repository.
