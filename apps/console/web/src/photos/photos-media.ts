import { mediaPath } from "@homelab/api/photos";
import { Button } from "@homelab/design/Button";
import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { Input } from "effect/ui/View";

const delays = [400, 1200, 0];

const retryPhoto = (status: number) =>
  status === 404 ||
  status === 408 ||
  status === 429 ||
  status === 500 ||
  status === 502 ||
  status === 503 ||
  status === 504;

// @effect-diagnostics-next-line asyncFunction:off -- native Fetch response adapter
const fetchPhoto = async (path: string, signal: AbortSignal) => {
  // slop: the browser adapter handles native fetch failures, including cancellation.
  try {
    // slop: native responses distinguish opaque redirects from retryable network failures.
    return await fetch(path, {
      mode: "same-origin",
      redirect: "manual",
      signal,
    });
  } catch {
    return null;
  }
};

// @effect-diagnostics-next-line asyncFunction:off -- shares the native media request's AbortSignal
export const loadPhoto = async (
  path: string,
  original: string,
  signal: AbortSignal,
  attempt = 0
): Promise<Response | null> => {
  if (signal.aborted) {
    return null;
  }
  const response = await fetchPhoto(path, signal);
  if (signal.aborted || (response && !retryPhoto(response.status))) {
    return response;
  }
  const delay = delays[attempt];
  if (!delay) {
    return original && response?.status === 404
      ? fetchPhoto(original, signal)
      : response;
  }
  // slop: the browser media adapter shares one abort signal between fetch and the retry clock.
  await Effect.runPromiseExit(Effect.sleep(delay), { signal });
  return loadPhoto(path, original, signal, attempt + 1);
};

const imageTarget = (host: HTMLElement) => {
  const image = host.querySelector("img");
  const video = host.querySelector("video");
  return {
    clear: () => {
      image?.removeAttribute("src");
      video?.removeAttribute("poster");
    },
    decode: (url: string) => {
      const target = image ?? new Image();
      target.src = url;
      return target.decode();
    },
    show: (url: string) => {
      if (video) {
        video.poster = url;
      }
    },
  };
};

const watchVisible = (
  host: HTMLElement,
  run: () => void,
  pause: () => void
) => {
  // A busy page can deliver several changes at once; only the newest says
  // whether the photo is on screen now.
  const observer = new IntersectionObserver((entries) => {
    if (entries.at(-1)?.isIntersecting) {
      if (!host.dataset.state) {
        run();
      }
    } else if (host.dataset.state === "pending") {
      pause();
    }
  });
  observer.observe(host);
  return observer;
};

const attach = (
  host: HTMLElement,
  path: string,
  original: string,
  lazy: boolean
) => {
  const target = imageTarget(host);
  const action = host.querySelector("button");
  const status = host.querySelector("[role=status]");
  if (!action || !status) {
    return null;
  }
  let current: AbortController | undefined;
  let url: string | undefined;
  const reset = () => {
    current?.abort();
    current = undefined;
    if (url) {
      URL.revokeObjectURL(url);
      url = undefined;
    }
    target.clear();
  };
  const state = (value: string, text = "", retry = false) => {
    host.dataset.state = value;
    status.textContent = text;
    action.hidden = !retry;
  };
  const run = () => {
    reset();
    const request = new AbortController();
    current = request;
    const { signal } = request;
    const valid = () =>
      current === request && !signal.aborted && host.isConnected;
    state("pending", "Loading photo…");
    // @effect-diagnostics-next-line asyncFunction:off -- native blob and image decoding boundary
    const finish = async () => {
      // slop: native blob reads and browser image decoding reject on invalid or cancelled media.
      try {
        const response = await loadPhoto(path, original, signal);
        if (response?.status === 401 || response?.status === 403) {
          if (valid()) {
            state("failed", "Photo access denied.");
          }
          return;
        }
        if (response?.ok) {
          const blob = await response.blob();
          if (valid()) {
            url = URL.createObjectURL(blob);
            await target.decode(url);
            if (valid()) {
              target.show(url);
              state("ready");
            }
          }
          return;
        }
      } catch {
        // Decoding a corrupt image is terminal for this attempt.
      }
      if (valid()) {
        reset();
        state("failed", "Photo unavailable.", true);
      }
    };
    void finish();
  };
  const observer = lazy
    ? watchVisible(host, run, () => {
        reset();
        state("");
      })
    : undefined;
  action.addEventListener("click", run);
  if (!lazy) {
    run();
  }
  return () => {
    observer?.disconnect();
    action.removeEventListener("click", run);
    reset();
  };
};

const ShowPhoto = Mount.make(
  "ShowPhoto",
  {
    args: {
      lazy: Schema.Boolean,
      original: Schema.String,
      path: Schema.String,
    },
  },
  (host: HTMLElement, { lazy, original, path }) =>
    Effect.callback<never>(() => {
      const dispose = attach(host, path, original, lazy);
      return Effect.sync(() => dispose?.());
    })
);

export const PhotoMedia = <M>(
  h: Html.H<M>,
  id: string,
  lazy: boolean,
  image: Input<M>,
  original = false
) => {
  const path = mediaPath(id, lazy ? "thumbnail" : "preview");
  return h.div
    .key(`${path}:${original}`)
    .class("photos-rendition")
    .onMount(
      ShowPhoto({
        lazy,
        original: original ? `${mediaPath(id, "original")}?preview=true` : "",
        path,
      })
    )
    .children(
      image,
      h.div
        .class("photos-media-feedback")
        .children(
          h.span.attr("role", "status"),
          h.div.children(Button(h, { label: "Retry photo", size: "sm" }))
        )
    );
};
