import { Effect } from "effect";

import { clientRoot, requireReadable, runClient } from "./client.ts";
import { clientMain } from "./host.ts";

export const dockerDesktopClient = Effect.fnUntraced(
  function* dockerDesktopClient(
    home: string | undefined,
    args: readonly string[]
  ) {
    const root = yield* clientRoot(home);
    const tls = `${root}/tls`;
    yield* requireReadable(
      [`${tls}/ca.pem`, `${tls}/cert.pem`, `${tls}/key.pem`],
      "work desktop Docker credentials are not provisioned"
    );
    return yield* runClient("/usr/local/bin/docker", args, {
      DOCKER_CERT_PATH: tls,
      DOCKER_HOST: "tcp://10.42.1.1:2376",
      DOCKER_TLS_VERIFY: "1",
    });
  }
);

clientMain(
  import.meta.url,
  dockerDesktopClient(process.env.HOME, process.argv.slice(2))
);
