export type Preview = (scale: number, x: number, y: number) => void;

export const zoomMotion = (node: HTMLElement): Preview => {
  let animation: Animation | undefined;
  return (scale, x, y) => {
    animation?.cancel();
    if (
      node.ownerDocument.defaultView?.matchMedia(
        "(prefers-reduced-motion: reduce)"
      ).matches
    ) {
      return;
    }
    const sheet = node.firstElementChild;
    if (sheet === null) {
      return;
    }
    const rect = node.getBoundingClientRect();
    animation = sheet.animate(
      [
        {
          opacity: 0.88,
          transform: `scale(${scale})`,
          transformOrigin: `${x - rect.left}px ${y - rect.top + node.scrollTop}px`,
        },
        { opacity: 1, transform: "none" },
      ],
      { duration: 160, easing: "ease-out" }
    );
  };
};
