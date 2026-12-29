// The gallery is a design reference, so production builds leave it out to save
// bundle capacity. Browser tests that open /gallery on a built app opt back in.
export const galleryEnabled: boolean =
  import.meta.env.DEV || import.meta.env.VITE_CONSOLE_GALLERY === "true";
