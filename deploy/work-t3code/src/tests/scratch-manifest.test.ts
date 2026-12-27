import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

import { manifests } from "../../manifests.ts";

const render = (name: string) =>
  parseAllDocuments(
    execFileSync("kubectl", ["kustomize", `deploy/${name}/base`], {
      cwd: fileURLToPath(new URL("../../../../", import.meta.url)),
      encoding: "utf-8",
    })
  )
    .map((document) => document.toJSON())
    .find(
      (object) =>
        object?.kind === "StatefulSet" && object.metadata.name === name
    )?.spec.template.spec.containers[0];

it("mounts quota-backed scratch only in the non-desktop work template", () => {
  const container = render("work-t3code");
  expect(container.env).toEqual(
    expect.arrayContaining([
      { name: "AGENT_STATE_LOCK", value: "/data/.agent-state.lock" },
      { name: "WORK_SCRATCH_DIR", value: "/home/node/.t3/scratch" },
      { name: "TMPDIR", value: "/home/node/.t3/scratch" },
    ])
  );
  expect(container.volumeMounts).toContainEqual({
    mountPath: "/tmp",
    name: "t3state",
    subPath: "scratch",
  });
  const [typed] = manifests["statefulset.yaml"];
  expect(container.volumeMounts).toEqual(
    typed.spec.template.spec.containers[0].volumeMounts
  );
  expect(container.env).toEqual(typed.spec.template.spec.containers[0].env);

  for (const name of ["work-t3code-desktop", "t3code-desktop", "t3code"]) {
    const unchanged = render(name);
    expect(unchanged.env).not.toContainEqual(
      expect.objectContaining({ name: "WORK_SCRATCH_DIR" })
    );
    expect(unchanged.env).not.toContainEqual(
      expect.objectContaining({ name: "AGENT_STATE_LOCK" })
    );
    expect(unchanged.volumeMounts).not.toContainEqual(
      expect.objectContaining({ mountPath: "/tmp" })
    );
  }
});
