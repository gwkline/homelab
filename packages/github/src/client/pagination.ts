// GitHub paginates by sending `Link: <url>; rel="next"` alongside a page.
// The URL is absolute and already carries the page cursor, so it is
// followed as given after the live layer has checked it stays on the API
// origin.
export const nextPageUrl = (linkHeader: string | null): string | null => {
  if (linkHeader === null) {
    return null;
  }
  for (const part of linkHeader.split(",")) {
    const match = /^\s*<(?<url>[^>]+)>\s*;.*rel="next"/u.exec(part);
    if (match?.groups?.url !== undefined) {
      return match.groups.url;
    }
  }
  return null;
};
