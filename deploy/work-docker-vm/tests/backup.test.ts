// @effect-diagnostics asyncFunction:off
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { createInterface } from "node:readline";

import { Effect } from "effect";
import { expect, it } from "vitest";

import { backupEnvironment, captureLive } from "../backup.ts";
import { backupTimer, backupUnit } from "../render.ts";

const { join } = nodePath;

it("installs a mount- and credentials-gated systemd backup on a persistent daily timer", () => {
  const unit = backupUnit({ mount: "/srv/work" });
  expect(unit).toContain("RequiresMountsFor=/srv/work");
  expect(unit).toContain("ConditionPathIsMountPoint=/srv/work");
  expect(unit).toContain("ConditionPathExists=/etc/work-docker-vm/backup.env");
  expect(unit).toContain("ReadWritePaths=/srv/work/backup-staging");
  expect(unit).toContain(
    "ExecStart=/usr/bin/node /usr/local/lib/work-docker-vm/backup.mjs"
  );
  expect(backupTimer).toContain("OnCalendar=*-*-* 02:30:00 UTC");
  expect(backupTimer).toContain("Persistent=true");
});

it("uses only the Work B2 environment and rejects missing or personal credentials", async () => {
  const env = { B2_ACCOUNT_ID: "fixture", B2_ACCOUNT_KEY: "fixture" };
  const settings = await Effect.runPromise(
    backupEnvironment({
      ...env,
      RESTIC_PASSWORD: "ignored",
      RESTIC_REPOSITORY: "b2:work-bucket:/work",
    })
  );
  expect(settings).not.toHaveProperty("RESTIC_PASSWORD");
  expect(settings.RESTIC_PASSWORD_FILE).toBe(
    "/etc/work-docker-vm/restic-password"
  );
  for (const repository of [undefined, "b2:gwkline-homelab-nas:/restic"]) {
    await expect(
      Effect.runPromise(
        backupEnvironment({
          ...env,
          RESTIC_REPOSITORY: repository,
        })
      )
    ).rejects.toThrow("separate Work B2 repository");
  }
});

it.each(["complete", "missing", "failed", "disconnect", "vanished"] as const)(
  "handles QMP backup outcome: %s",
  async (outcome) => {
    const dir = await mkdtemp(join(tmpdir(), "work-qmp-"));
    const socket = join(dir, "qmp.sock");
    const disk = join(dir, "disk.qcow2");
    const target = join(dir, "work-docker-vm.qcow2");
    const requests: unknown[] = [];
    const polls: {
      readonly connection: number;
      readonly driveClosed: boolean;
    }[] = [];
    let connections = 0;
    let driveClosed = false;
    let jobId = "";
    const server = createServer((client) => {
      connections += 1;
      const connection = connections;
      const send = (message: unknown) =>
        client.write(`${JSON.stringify(message)}\n`);
      send({ QMP: {} });
      createInterface({ input: client }).on("line", (line) => {
        const request = JSON.parse(line) as {
          arguments?: { "job-id"?: string };
          execute: string;
          id: string;
        };
        const { execute, id } = request;
        if (execute === "query-block") {
          send({
            id,
            return: [
              { device: "seed", inserted: { file: join(dir, "seed.iso") } },
              ...(outcome === "missing"
                ? []
                : [{ device: "disk", inserted: { file: disk } }]),
            ],
          });
        } else if (execute === "drive-backup") {
          requests.push(request);
          jobId = request.arguments?.["job-id"] ?? "";
          client.once("close", () => {
            driveClosed = true;
          });
          if (outcome === "disconnect") {
            client.end();
            return;
          }
          send({ id, return: {} });
        } else if (execute === "query-jobs") {
          polls.push({ connection, driveClosed });
          const current = {
            ...(outcome === "failed" ? { error: "I/O error" } : {}),
            id: jobId,
            status:
              outcome === "complete" && polls.length === 1
                ? "running"
                : "concluded",
          };
          send({ id, return: outcome === "vanished" ? [] : [current] });
        } else {
          send({ id, return: {} });
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    try {
      const result = Effect.runPromise(captureLive(socket, disk, target));
      const errors = {
        disconnect: "disconnected",
        failed: "capture failed",
        missing: "not uniquely identified",
        vanished: "job disappeared",
      };
      await (outcome === "complete"
        ? expect(result).resolves.toBeUndefined()
        : expect(result).rejects.toThrow(errors[outcome]));
      expect(requests).toEqual(
        outcome === "missing"
          ? []
          : [
              {
                arguments: {
                  "auto-dismiss": false,
                  device: "disk",
                  format: "qcow2",
                  "job-id": expect.stringMatching(
                    /^work-docker-offsite-backup-/u
                  ),
                  mode: "existing",
                  sync: "full",
                  target,
                },
                execute: "drive-backup",
                id: "drive-backup",
              },
            ]
      );
      if (outcome === "complete") {
        expect(polls).toHaveLength(2);
        expect(polls[0]?.connection).not.toBe(polls[1]?.connection);
        expect(polls.every((poll) => poll.driveClosed)).toBe(true);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { force: true, recursive: true });
    }
  }
);
