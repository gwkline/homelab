import { expect } from "playwright/test";
import type { Locator, Page } from "playwright/test";

const scrollTop = (timeline: Locator) =>
  timeline.evaluate((node) => node.scrollTop);

export const pinchTimeline = async (page: Page, timeline: Locator) => {
  const bounds = await timeline.boundingBox();
  expect(bounds).not.toBeNull();
  const x = Math.round((bounds?.x ?? 0) + (bounds?.width ?? 0) / 2);
  const y = Math.round((bounds?.y ?? 0) + 140);
  const touch = (spread: number) => [
    { id: 1, x: x - spread, y },
    { id: 2, x: x + spread, y },
  ];
  const session = await page.context().newCDPSession(page);
  await session.send("Input.dispatchTouchEvent", {
    touchPoints: touch(35),
    type: "touchStart",
  });
  await session.send("Input.dispatchTouchEvent", {
    touchPoints: touch(85),
    type: "touchMove",
  });
  await session.send("Input.dispatchTouchEvent", {
    touchPoints: [],
    type: "touchEnd",
  });
  await session.detach();
  await expect(timeline).toHaveAttribute("data-zoom", "cozy");
};

export const wheelAndVirtualFocus = async (page: Page, timeline: Locator) => {
  const tiles = timeline.locator(".photos-tile");
  const first = await tiles.first().getAttribute("data-photo-id");
  const original = timeline.locator(`[data-photo-id="${first}"]`);
  await original.focus();
  await original.hover();
  await page.mouse.wheel(0, 700);
  await expect.poll(() => scrollTop(timeline)).toBeGreaterThan(500);
  await expect(timeline).toHaveAttribute("data-zoom", "days");
  await expect(original).toHaveCount(0);
  await expect(timeline).toBeFocused();
  const before = await scrollTop(timeline);
  await page.keyboard.press("PageDown");
  await expect.poll(() => scrollTop(timeline)).toBeGreaterThan(before + 100);
  await page.keyboard.press("PageUp");
  await expect.poll(() => scrollTop(timeline)).toBeLessThan(before + 100);
  await timeline.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(timeline.locator(".photos-tile:focus")).toHaveCount(1);
};

export const zoomOnMonth = async (page: Page, timeline: Locator) => {
  const month = timeline.getByRole("button", { name: /October 2026/u });
  await month.focus();
  await month.hover();
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await expect(timeline).toHaveAttribute("data-zoom", "days");
  await expect(
    timeline.locator('[data-month="2026-10-01"] .photos-tile').first()
  ).toBeVisible();
  await expect(timeline).toHaveAttribute("data-active-month", "2026-10-01");
};

export const focalWheel = async (page: Page, timeline: Locator) => {
  await timeline.focus();
  await timeline.evaluate((node) =>
    node.scrollTo({ behavior: "instant", top: 1200 })
  );
  await expect.poll(() => scrollTop(timeline)).toBeGreaterThan(1000);
  const pick = () =>
    timeline.evaluate((node) => {
      const bounds = node.getBoundingClientRect();
      const tiles = [...node.querySelectorAll<HTMLElement>("[data-photo-id]")];
      const tile = tiles.find((element) => {
        const { bottom, top } = element.getBoundingClientRect();
        return top > bounds.top + 150 && bottom < bounds.bottom - 30;
      });
      if (!tile) {
        return null;
      }
      const { height, left, top, width } = tile.getBoundingClientRect();
      const y = top + height / 2;
      return {
        id: tile.dataset.photoId,
        offset: y - bounds.top,
        x: left + width / 2,
        y,
      };
    });
  let photo: Awaited<ReturnType<typeof pick>> = null;
  await expect
    .poll(async () => {
      photo = await pick();
      return photo?.id;
    })
    .toBeTruthy();
  const { id, offset, x, y } = photo ?? { id: "", offset: 0, x: 0, y: 0 };
  await page.mouse.move(x, y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await expect(timeline).toHaveAttribute("data-zoom", "cozy");
  const tile = timeline.locator(`[data-photo-id="${id}"]`);
  const row = tile.locator("..");
  await expect(row).toHaveCSS("translate", "none");
  await expect
    .poll(async () => {
      const [bounds, viewport] = await Promise.all([
        tile.boundingBox(),
        timeline.boundingBox(),
      ]);
      return bounds === null || viewport === null
        ? Infinity
        : Math.abs(bounds.y + bounds.height / 2 - viewport.y - offset);
    })
    .toBeLessThan(12);
  const positions = () =>
    row.evaluate((node) => {
      const { left, right } = node.getBoundingClientRect();
      return [...node.children].map((child) => {
        const bounds = child.getBoundingClientRect();
        return [bounds.left - left, right - bounds.right];
      });
    });
  const before = await positions();
  expect(before.flat().every((inset) => inset >= -1)).toBe(true);
  await page.mouse.move(x + 1, y);
  await expect(row).toHaveCSS("translate", "none");
  expect(await positions()).toEqual(before);
};

export const roundTripAtPointer = async (page: Page, timeline: Locator) => {
  await expect(timeline.locator(".photos-tile").first()).toBeAttached();
  const box = await timeline.boundingBox();
  expect(box).not.toBeNull();
  if (!box) {
    return;
  }
  const point = { x: box.x + box.width / 2, y: box.y + box.height * 0.8 };
  await timeline.focus();
  await page.mouse.move(point.x, point.y);
  const month = await page.evaluate(
    ({ x, y }) =>
      document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-month]")
        ?.dataset.month,
    point
  );
  expect(month).toMatch(/^\d{4}-\d{2}-01$/u);
  await page.keyboard.down("Control");
  for (const [level, delta] of [
    ["months", 100],
    ["years", 100],
    ["months", -100],
    ["days", -100],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- Each gesture targets the committed zoom level.
    await page.mouse.wheel(0, delta);
    // oxlint-disable-next-line no-await-in-loop -- Wait for the next level before sending another gesture.
    await expect(timeline).toHaveAttribute("data-zoom", level);
  }
  await page.keyboard.up("Control");
  await expect(timeline).toHaveAttribute("data-active-month", month ?? "");
};
