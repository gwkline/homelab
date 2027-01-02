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
    )?.spec.template.spec;

it("mounts quota-backed scratch only in the non-desktop work template", () => {
  const pod = render("work-t3code");
  const [container] = pod.containers;
  expect(container.env).toEqual(
    expect.arrayContaining([
      { name: "AGENT_STATE_LOCK", value: "/data/.agent-state.lock" },
      { name: "WORK_SCRATCH_DIR", value: "/home/node/.t3/scratch" },
      { name: "TMPDIR", value: "/home/node/.t3/scratch" },
    ])
  );
  expect(
    container.volumeMounts.filter(
      (mount: { mountPath: string }) => mount.mountPath === "/tmp"
    )
  ).toEqual([{ mountPath: "/tmp", name: "t3state", subPath: "scratch" }]);
  expect(pod.volumes).not.toContainEqual(
    expect.objectContaining({ name: "tmp" })
  );
  const [typed] = manifests["statefulset.yaml"];
  expect(container.volumeMounts).toEqual(
    typed.spec.template.spec.containers[0].volumeMounts
  );
  expect(container.env).toEqual(typed.spec.template.spec.containers[0].env);
  expect(container.resources).toEqual(
    typed.spec.template.spec.containers[0].resources
  );

  for (const name of ["work-t3code-desktop", "t3code-desktop", "t3code"]) {
    const other = render(name);
    const [unchanged] = other.containers;
    expect(unchanged.env).not.toContainEqual(
      expect.objectContaining({ name: "WORK_SCRATCH_DIR" })
    );
    expect(unchanged.env).not.toContainEqual(
      expect.objectContaining({ name: "AGENT_STATE_LOCK" })
    );
    expect(unchanged.volumeMounts).toContainEqual(
      expect.objectContaining({ mountPath: "/tmp", name: "tmp" })
    );
    expect(other.volumes).toContainEqual({ emptyDir: {}, name: "tmp" });
  }
});
