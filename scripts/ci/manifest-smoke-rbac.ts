import { Console, Effect } from "effect";

const managed = new Set(["agents", "sandbox", "work", "database", "tailscale"]);

const graphQueries = [
  [
    "serviceaccounts",
    "-A",
    String.raw`{range .items[*]}SA{"\t"}{.metadata.namespace}{"\t"}{.metadata.name}{"\n"}{end}`,
  ],
  [
    "roles",
    "-A",
    String.raw`{range .items[*]}ROLE{"\t"}{.metadata.namespace}{"\t"}{.metadata.name}{"\n"}{end}`,
  ],
  [
    "clusterroles",
    String.raw`{range .items[*]}CROLE{"\t"}{.metadata.name}{"\n"}{end}`,
  ],
  [
    "deployments,statefulsets,daemonsets",
    "-A",
    String.raw`{range .items[*]}SPEC{"\t"}{.metadata.namespace}{"\t"}{.spec.template.spec.serviceAccountName}{"\n"}{end}`,
  ],
  [
    "cronjobs",
    "-A",
    String.raw`{range .items[*]}SPEC{"\t"}{.metadata.namespace}{"\t"}{.spec.jobTemplate.spec.template.spec.serviceAccountName}{"\n"}{end}`,
  ],
  [
    "rolebindings",
    "-A",
    String.raw`{range .items[*]}BIND{"\t"}{.metadata.namespace}{"\t"}{.roleRef.kind}{"\t"}{.roleRef.name}{"\t"}{.metadata.name}{"\n"}{range .subjects[*]}SUBJ{"\t"}{.kind}{"\t"}{.name}{"\t"}{.namespace}{"\n"}{end}{end}`,
  ],
  [
    "clusterrolebindings",
    String.raw`{range .items[*]}CRB{"\t"}{.roleRef.kind}{"\t"}{.roleRef.name}{"\t"}{.metadata.name}{"\n"}{range .subjects[*]}SUBJ{"\t"}{.kind}{"\t"}{.name}{"\t"}{.namespace}{"\n"}{end}{end}`,
  ],
] as const;

const bindingIssue = (
  ns: string,
  kind: string,
  name: string,
  where: string,
  roles: Set<string>,
  clusterRoles: Set<string>
) => {
  if (kind === "Role") {
    return roles.has(`${ns}/${name}`)
      ? undefined
      : `BROKEN RoleBinding ${where}: roleRef Role ${name} does not exist in namespace ${ns}`;
  }
  if (kind === "ClusterRole") {
    return clusterRoles.has(name)
      ? undefined
      : `BROKEN binding ${where}: roleRef ClusterRole ${name} does not exist`;
  }
  return `BROKEN binding ${where}: roleRef kind ${kind} (want Role or ClusterRole)`;
};

interface Binding {
  readonly ns: string;
  readonly where: string;
}

const subjectIssue = (
  binding: Binding | undefined,
  kind: string,
  account: string,
  namespace: string,
  accounts: Set<string>
) => {
  if (!binding || kind !== "ServiceAccount") {
    return;
  }
  const ns = namespace || binding.ns;
  if (!ns) {
    return `BROKEN binding ${binding.where}: ServiceAccount subject ${account} has no namespace`;
  }
  if (managed.has(ns) && !accounts.has(`${ns}/${account}`)) {
    return `MISSING SA: binding ${binding.where} binds ServiceAccount ${ns}/${account} which does not exist`;
  }
};

const graphFields = (line: string) => {
  const [tag, a = "", b = "", c = "", d = ""] = line.split("\t");
  return { a, b, c, d, tag };
};

const graphIssues = (graph: string) => {
  const accounts = new Set<string>();
  const roles = new Set<string>();
  const clusterRoles = new Set<string>();
  const missingTemplates = new Set<string>();
  const issues: string[] = [];
  let binding: Binding | undefined;

  for (const line of graph.split("\n")) {
    const { tag, a, b, c, d } = graphFields(line);
    switch (tag) {
      case "SA": {
        accounts.add(`${a}/${b}`);
        break;
      }
      case "ROLE": {
        if (managed.has(a)) {
          roles.add(`${a}/${b}`);
        }
        break;
      }
      case "CROLE": {
        clusterRoles.add(a);
        break;
      }
      case "SPEC": {
        const name = b || "default";
        const key = `${a}/${name}`;
        if (
          managed.has(a) &&
          !accounts.has(key) &&
          !missingTemplates.has(key)
        ) {
          issues.push(
            `MISSING SA: pod template in ${a} wants ServiceAccount ${name}`
          );
          missingTemplates.add(key);
        }
        break;
      }
      case "BIND":
      case "CRB": {
        if (tag === "BIND" && !managed.has(a)) {
          binding = undefined;
          break;
        }
        const [ns, kind, name, where] =
          tag === "BIND" ? [a, b, c, `${a}/${d}`] : ["", a, b, `cluster/${c}`];
        binding = { ns, where };
        const issue = bindingIssue(ns, kind, name, where, roles, clusterRoles);
        if (issue) {
          issues.push(issue);
        }
        break;
      }
      case "SUBJ": {
        const issue = subjectIssue(binding, a, b, c, accounts);
        if (issue) {
          issues.push(issue);
        }
        break;
      }
      default: {
        break;
      }
    }
  }
  return issues;
};

export const checkRbacGraph = Effect.fnUntraced(function* checkRbacGraph<E>(
  kubectl: (args: readonly string[]) => Effect.Effect<string, E>
) {
  const graph: string[] = [];
  for (const query of graphQueries) {
    const [resource, ...rest] = query;
    const select = rest.at(-1);
    graph.push(
      yield* kubectl([
        "get",
        resource,
        ...rest.slice(0, -1),
        "-o",
        `jsonpath=${select}`,
      ])
    );
  }
  const issues = graphIssues(graph.join("\n"));
  for (const issue of issues) {
    yield* Console.log(`  ${issue}`);
  }
  if (issues.length === 0) {
    yield* Console.log(
      "  ok: every binding roleRef resolves; every referenced ServiceAccount exists"
    );
  }
  return issues.length === 0;
});
