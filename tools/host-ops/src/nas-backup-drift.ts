import { Schema } from "effect";
import { parseAllDocuments } from "yaml";

const SCHEDULES = [
  "nas-backup",
  "nas-backup-verify",
  "nas-restore-drill",
] as const;
const DRILL_MAX_AGE_DAYS = 14;
const DAY_MS = 86_400_000;

type Schedule = (typeof SCHEDULES)[number];
interface Finding {
  readonly level: "bad" | "ok" | "warn";
  readonly message: string;
}

const { optional } = Schema;
const Reference = Schema.Struct({
  name: Schema.String,
  uid: optional(Schema.String),
});
const Metadata = Schema.Struct({
  ...Reference.fields,
  namespace: Schema.String,
});
const JobSpec = Schema.Struct({
  activeDeadlineSeconds: optional(Schema.Int),
  template: optional(
    Schema.Struct({
      spec: Schema.Struct({
        containers: Schema.Array(
          Schema.Struct({
            args: optional(Schema.Array(Schema.String)),
            name: Schema.String,
          })
        ),
      }),
    })
  ),
});
const CronJob = Schema.Struct({
  metadata: Metadata,
  spec: Schema.Struct({
    jobTemplate: Schema.Struct({ spec: JobSpec }),
    suspend: optional(Schema.Boolean),
  }),
  status: optional(
    Schema.Struct({
      active: optional(Schema.Array(Reference)),
      lastSuccessfulTime: optional(Schema.String),
    })
  ),
});
const Job = Schema.Struct({
  metadata: Schema.Struct({
    ...Metadata.fields,
    ownerReferences: optional(
      Schema.Array(Schema.Struct({ ...Reference.fields, kind: Schema.String }))
    ),
  }),
  spec: JobSpec,
  status: optional(
    Schema.Struct({
      conditions: optional(
        Schema.Array(
          Schema.Struct({
            lastTransitionTime: optional(Schema.String),
            status: Schema.String,
            type: Schema.String,
          })
        )
      ),
    })
  ),
});

const decodeCronJob = Schema.decodeUnknownSync(CronJob);
const decodeCronJobs = Schema.decodeUnknownSync(
  Schema.Struct({ items: Schema.Array(CronJob) })
);
const decodeJobs = Schema.decodeUnknownSync(
  Schema.Struct({ items: Schema.Array(Job) })
);

const read = <T>(source: string | undefined, parse: (source: string) => T) => {
  if (source === undefined) {
    return null;
  }
  try {
    return parse(source);
  } catch {
    return null;
  }
};

const parseRender = (source: string) => {
  const docs = parseAllDocuments(source);
  if (docs.some((doc) => doc.errors.length > 0)) {
    return;
  }
  return docs
    .filter((doc) => doc.get("kind") === "CronJob")
    .filter(
      (doc) =>
        doc.getIn(["metadata", "namespace"]) === "backup" &&
        SCHEDULES.some((name) => doc.getIn(["metadata", "name"]) === name)
    )
    .map((doc) => decodeCronJob(doc.toJS()));
};

const refersTo = (ref: typeof Reference.Type, target: typeof Reference.Type) =>
  ref.name === target.name &&
  (ref.uid === undefined || target.uid === undefined || ref.uid === target.uid);

const isChild = (job: typeof Job.Type, cron: typeof CronJob.Type) =>
  job.metadata.namespace === "backup" &&
  (cron.status?.active?.some((ref) => refersTo(ref, job.metadata)) === true ||
    job.metadata.ownerReferences?.some(
      (ref) => ref.kind === "CronJob" && refersTo(ref, cron.metadata)
    ) === true);

const condition = (job: typeof Job.Type, type: "Complete" | "Failed") =>
  job.status?.conditions?.find(
    (entry) => entry.type === type && entry.status === "True"
  );

const timestamp = (value: string | undefined, nowMs: number) => {
  const ms = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isFinite(ms) && ms <= nowMs ? ms : undefined;
};

const deadlineText = (seconds: number | undefined) =>
  seconds === undefined ? "unset" : `${seconds}s`;

const uploadLimit = (spec: typeof JobSpec.Type) => {
  const args = spec.template?.spec.containers.find(
    (container) => container.name === "restic"
  )?.args;
  const match = args
    ?.join(" ")
    .match(/(?:^|\s)--limit-upload(?:\s+|=)(?<rate>\d+)(?=\s|$)/u);
  const rate = Number(match?.groups?.rate);
  return Number.isSafeInteger(rate) && rate > 0 ? rate : undefined;
};

const ceiling = (rate: number | undefined, seconds: number) =>
  rate === undefined
    ? `unknown upload cap at ${seconds}s`
    : `${rate} KiB/s × ${seconds}s = ~${((rate * 1024 * seconds) / 1024 ** 3).toFixed(1)} GiB`;

const seedRisk = (
  source: "template" | "active child",
  spec: typeof JobSpec.Type,
  expected: typeof JobSpec.Type & { readonly activeDeadlineSeconds: number }
): Finding | undefined => {
  const seconds = spec.activeDeadlineSeconds;
  if (seconds === undefined || seconds >= expected.activeDeadlineSeconds) {
    return undefined;
  }
  return {
    level: "warn",
    message: `backup/nas-backup seed budget risk (${source}, no observed success): ${ceiling(uploadLimit(spec), seconds)}; rendered template: ${ceiling(uploadLimit(expected), expected.activeDeadlineSeconds)}. Raw upload cap ceiling without deduplication or compression; previously uploaded packs may be reusable. Directory size is not upload bytes. Risk, not proof of failure.`,
  };
};

const restoreEvidence = (
  cron: typeof CronJob.Type,
  children: readonly (typeof Job.Type)[] | undefined,
  lastSuccess: number | undefined,
  nowMs: number
): Finding => {
  const label = "backup/nas-restore-drill independent restore evidence";
  if (cron.spec.suspend === true) {
    return { level: "bad", message: `${label}: drill suspended` };
  }
  if (lastSuccess === undefined) {
    return {
      level: "bad",
      message: `${label}: unknown (no observed successful drill)`,
    };
  }
  if (nowMs - lastSuccess > DRILL_MAX_AGE_DAYS * DAY_MS) {
    return {
      level: "bad",
      message: `${label}: stale (last successful drill ${new Date(lastSuccess).toISOString()}, older than ${DRILL_MAX_AGE_DAYS} days)`,
    };
  }
  const failed = children?.flatMap((job) => {
    const failure = condition(job, "Failed");
    return failure ? [timestamp(failure.lastTransitionTime, nowMs)] : [];
  });
  if (failed?.some((ms) => ms !== undefined && ms > lastSuccess)) {
    return {
      level: "bad",
      message: `${label}: a child Job failed after the last successful drill`,
    };
  }
  if (failed === undefined || failed.includes(undefined)) {
    return {
      level: "bad",
      message: `${label}: unknown (cannot rule out a newer failed child Job)`,
    };
  }
  return {
    level: "ok",
    message: `${label}: last successful drill ${new Date(lastSuccess).toISOString()} (within ${DRILL_MAX_AGE_DAYS} days)`,
  };
};

const backupCompletion = (
  label: string,
  lastSuccess: number | undefined
): Finding =>
  lastSuccess === undefined
    ? {
        level: "warn",
        message: `${label} last completion: unknown (no observed successful Job)`,
      }
    : {
        level: "ok",
        message: `${label} last successful completion: ${new Date(lastSuccess).toISOString()}`,
      };

const evaluateSchedule = (
  name: Schedule,
  cron: typeof CronJob.Type,
  expected: typeof CronJob.Type,
  jobs: readonly (typeof Job.Type)[] | null,
  nowMs: number
): readonly Finding[] => {
  const label = `backup/${name}`;
  const findings: Finding[] = [];
  const desired = expected.spec.jobTemplate.spec;
  const seconds = desired.activeDeadlineSeconds;
  if (seconds === undefined) {
    return [
      {
        level: "bad",
        message: `${label}: unknown (rendered job deadline is unset)`,
      },
    ];
  }
  const desiredSpec = { ...desired, activeDeadlineSeconds: seconds };
  const liveSpec = cron.spec.jobTemplate.spec;
  const suspended = cron.spec.suspend ?? false;
  const suspendMatches = suspended === (expected.spec.suspend ?? false);
  const deadlineMatches = liveSpec.activeDeadlineSeconds === seconds;
  findings.push({
    level: suspendMatches && deadlineMatches ? "ok" : "bad",
    message: `${label} template: suspend=${suspended}, activeDeadlineSeconds=${deadlineText(liveSpec.activeDeadlineSeconds)} (rendered suspend=${expected.spec.suspend ?? false}, ${deadlineText(seconds)})`,
  });

  const lastSuccess = timestamp(cron.status?.lastSuccessfulTime, nowMs);
  const checkSeed = (
    source: "template" | "active child",
    spec: typeof JobSpec.Type
  ) => {
    if (name === "nas-backup" && lastSuccess === undefined) {
      const risk = seedRisk(source, spec, desiredSpec);
      if (risk) {
        findings.push(risk);
      }
    }
  };
  checkSeed("template", liveSpec);

  const children = jobs?.filter((job) => isChild(job, cron));
  const missingActiveRef = cron.status?.active?.some(
    (ref) => !children?.some((job) => refersTo(ref, job.metadata))
  );
  if (children && missingActiveRef) {
    findings.push({
      level: "bad",
      message: `${label} active child deadline: unknown (referenced Job not observed)`,
    });
  }
  for (const child of children ?? []) {
    if (condition(child, "Complete") || condition(child, "Failed")) {
      continue;
    }
    if (child.spec.activeDeadlineSeconds !== seconds) {
      findings.push({
        level: "bad",
        message: `${label} active child Job activeDeadlineSeconds=${deadlineText(child.spec.activeDeadlineSeconds)} (rendered ${deadlineText(seconds)}); editing the CronJob template does not change a running child`,
      });
    }
    checkSeed("active child", child.spec);
  }

  if (name === "nas-restore-drill") {
    findings.push(
      restoreEvidence(
        cron,
        missingActiveRef ? undefined : children,
        lastSuccess,
        nowMs
      )
    );
  } else {
    findings.push(backupCompletion(label, lastSuccess));
  }
  return findings;
};

export const evaluateNasBackupDrift = (input: {
  readonly renderedYaml: string | undefined;
  readonly cronJobsJson: string | undefined;
  readonly jobsJson: string | undefined;
  readonly nowMs: number;
}): readonly Finding[] => {
  const rendered = read(input.renderedYaml, parseRender);
  const live = read(
    input.cronJobsJson,
    (source) => decodeCronJobs(JSON.parse(source)).items
  );
  const jobs = read(
    input.jobsJson,
    (source) => decodeJobs(JSON.parse(source)).items
  );
  const findings: Finding[] = [];
  if (!rendered) {
    findings.push({
      level: "bad",
      message:
        "backup/ NAS schedule drift: unknown (could not read rendered CronJobs)",
    });
  }
  if (!live) {
    findings.push({
      level: "bad",
      message:
        "backup/ NAS schedules, last completion and independent restore evidence: unknown (could not read live CronJobs)",
    });
  }
  if (!jobs) {
    findings.push({
      level: "bad",
      message:
        "backup/ NAS active child deadlines and Job history: unknown (could not read live Jobs)",
    });
  }
  if (!rendered || !live) {
    return findings;
  }
  for (const name of SCHEDULES) {
    const expected = rendered.find((cron) => cron.metadata.name === name);
    const cron = live.find(
      (item) =>
        item.metadata.namespace === "backup" && item.metadata.name === name
    );
    if (!expected) {
      findings.push({
        level: "bad",
        message: `backup/${name}: unknown (CronJob missing from render)`,
      });
    } else if (cron) {
      findings.push(
        ...evaluateSchedule(name, cron, expected, jobs, input.nowMs)
      );
    } else {
      const evidence =
        name === "nas-restore-drill"
          ? "; independent restore evidence missing"
          : "";
      findings.push({
        level: "bad",
        message: `backup/${name}: live CronJob missing${evidence}`,
      });
    }
  }
  return findings;
};
