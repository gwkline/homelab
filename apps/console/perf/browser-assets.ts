import { Console } from "effect";
import type { Page } from "playwright";

export const captureAssets = (page: Page) =>
  page.evaluate(() => {
    const { origin } = location;
    const entries = performance
      .getEntriesByType("resource")
      .filter(
        (entry): entry is PerformanceResourceTiming =>
          entry instanceof PerformanceResourceTiming &&
          new URL(entry.name).origin === origin &&
          entry.transferSize > 0
      );
    const navigation = performance
      .getEntriesByType("navigation")
      .find(
        (entry): entry is PerformanceNavigationTiming =>
          entry instanceof PerformanceNavigationTiming
      );
    const sizes = [
      ...entries.map((entry) => {
        const { encodedBodySize, initiatorType, transferSize } = entry;
        return {
          encoded: encodedBodySize,
          javascript: initiatorType === "script",
          transfer: transferSize,
        };
      }),
      ...(navigation === undefined || navigation.transferSize === 0
        ? []
        : [
            {
              encoded: navigation.encodedBodySize,
              javascript: false,
              transfer: navigation.transferSize,
            },
          ]),
    ];
    return {
      assets: [
        ...entries.map((entry) => {
          const { encodedBodySize, name, transferSize } = entry;
          let category = "other";
          if (name.endsWith(".js")) {
            category = "javascript";
          } else if (name.endsWith(".css")) {
            category = "stylesheet";
          } else if (name.endsWith(".woff2")) {
            category = "font";
          }
          return {
            category,
            compressedBodyBytes: encodedBodySize,
            path: new URL(name).pathname,
            transferredBytes: transferSize,
          };
        }),
        ...(navigation === undefined || navigation.transferSize === 0
          ? []
          : [
              {
                category: "document",
                compressedBodyBytes: navigation.encodedBodySize,
                path: location.pathname,
                transferredBytes: navigation.transferSize,
              },
            ]),
      ],
      compressedBodyBytes: sizes.reduce((sum, item) => sum + item.encoded, 0),
      javascriptRequests: sizes.filter((item) => item.javascript).length,
      requests: sizes.length,
      transferredBytes: sizes.reduce((sum, item) => sum + item.transfer, 0),
      urls: entries.map((entry) => entry.name),
    };
  });

export const reportAssets = (
  label: string,
  snapshot: Awaited<ReturnType<typeof captureAssets>>
) =>
  Console.log(
    [
      `production assets ${label}: ${snapshot.requests} requests; ${snapshot.compressedBodyBytes} compressed body bytes; ${snapshot.transferredBytes} transferred bytes including headers; ${snapshot.javascriptRequests} JavaScript requests`,
      ...snapshot.assets.map(
        (asset) =>
          `  ${asset.category} ${asset.compressedBodyBytes} compressed bytes, ${asset.transferredBytes} transferred: ${asset.path}`
      ),
    ].join("\n")
  );
