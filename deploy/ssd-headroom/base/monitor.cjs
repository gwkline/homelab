"use strict";
const fs = require("node:fs");
const https = require("node:https");

const GIB = 1024 ** 3;
const WARNING = 45 * GIB;
const CRITICAL = 30 * GIB;
const CLEAR = 47 * GIB;
const REMINDER_MS = 60 * 60 * 1000;
const MAX_AGE = 180;
const MAX_BYTES = 16 * 1024;
const statePath =
  "/api/v1/namespaces/agents/configmaps/work-ssd-headroom-state";
const tokenDir = "/var/run/secrets/kubernetes.io/serviceaccount";
const queryBase = "http://victoriametrics.agents.svc:8428/api/v1/query";
const selector =
  'kubelet_volume_stats_available_bytes{job="kubelet",node="agent-1",namespace="work",persistentvolumeclaim=~"data-work-t3code-ssd|t3state-work-t3code-ssd"}';

const classify = (bytes, previous) => {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) {
    return "unknown";
  }
  if (bytes < CRITICAL) {
    return "critical";
  }
  if (
    bytes < WARNING ||
    (["warning", "critical"].includes(previous) && bytes < CLEAR)
  ) {
    return "warning";
  }
  return "healthy";
};
const shouldNotify = (current, previous, sentAt, now) => {
  if (previous !== current) {
    return current !== "healthy" || !!previous;
  }
  return current !== "healthy" && (!sentAt || now - sentAt >= REMINDER_MS);
};
const parseSamples = (valueDoc, ageDoc) => {
  const parse = (doc) => {
    if (
      doc.status !== "success" ||
      doc.data?.resultType !== "vector" ||
      !Array.isArray(doc.data.result)
    ) {
      throw new Error("invalid metric");
    }
    return doc.data.result;
  };
  const values = parse(valueDoc);
  const ages = parse(ageDoc);
  if (!values.length || values.length > 2 || ages.length !== values.length) {
    throw new Error("missing metric");
  }
  const numeric = (entry) => {
    const text = entry.value?.[1];
    if (typeof text !== "string" || text.trim() === "") {
      throw new Error("invalid numeric sample");
    }
    return Number(text);
  };
  const byClaim = new Map(
    ages.map((a) => [a.metric?.persistentvolumeclaim, numeric(a)])
  );
  const numbers = values.map((v) => {
    const claim = v.metric?.persistentvolumeclaim;
    const age = byClaim.get(claim);
    const n = numeric(v);
    if (
      !claim ||
      !Number.isFinite(age) ||
      age < 0 ||
      age > MAX_AGE ||
      !Number.isFinite(n) ||
      n < 0
    ) {
      throw new Error("stale metric");
    }
    return n;
  });
  if (
    new Set(values.map((v) => v.metric.persistentvolumeclaim)).size !==
    values.length
  ) {
    throw new Error("duplicate metric");
  }
  if (Math.max(...numbers) - Math.min(...numbers) > GIB) {
    throw new Error("mismatched metrics");
  }
  return Math.min(...numbers);
};
const fetchJson = async (url) => {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    throw new Error("metrics unavailable");
  }
  const text = await response.text();
  if (text.length > MAX_BYTES) {
    throw new Error("oversized response");
  }
  return JSON.parse(text);
};
const measure = async () => {
  const get = (q) =>
    fetchJson(`${queryBase}?${new URLSearchParams({ query: q })}`);
  const [values, ages] = await Promise.all([
    get(selector),
    get(`time() - timestamp(${selector})`),
  ]);
  return parseSamples(values, ages);
};
const kubeRequest = (method, body) => {
  const token = fs.readFileSync(`${tokenDir}/token`, "utf-8");
  const ca = fs.readFileSync(`${tokenDir}/ca.crt`);
  const host = process.env.KUBERNETES_SERVICE_HOST;
  const port = Number(process.env.KUBERNETES_SERVICE_PORT || "443");
  if (!host || !Number.isInteger(port)) {
    throw new Error("API unavailable");
  }
  // The callback-style HTTPS client is wrapped to preserve the service-account CA.
  // oxlint-disable-next-line promise/avoid-new
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        ca,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { "Content-Type": "application/merge-patch+json" } : {}),
        },
        host,
        method,
        path: statePath,
        port,
        timeout: 8000,
      },
      (res) => {
        let raw = "";
        res.on("data", (b) => {
          raw += b;
          if (raw.length > MAX_BYTES) {
            req.destroy();
          }
        });
        res.on("end", () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return reject(new Error("state unavailable"));
          }
          try {
            resolve(JSON.parse(raw));
          } catch {
            reject(new Error("state invalid"));
          }
        });
      }
    );
    req.on("error", () => reject(new Error("API unavailable")));
    req.on("timeout", () => req.destroy());
    if (body) {
      req.write(JSON.stringify(body));
    }
    req.end();
  });
};
const notify = async (state, bytes, test) => {
  const raw = fs.readFileSync("/run/disk-alert/url", "utf-8").trim();
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    url.hostname !== "ntfy.sh" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname.length < 2
  ) {
    throw new Error("notification destination invalid");
  }
  let message;
  if (test) {
    message = "TEST: cluster disk alarm end-to-end check; no action needed.";
  } else if (state === "unknown") {
    message =
      "Disk headroom could not be measured; monitoring needs attention.";
  } else if (state === "healthy") {
    message = `Disk headroom recovered to ${(bytes / GIB).toFixed(1)} GiB.`;
  } else {
    message = `Disk headroom ${state}: ${(bytes / GIB).toFixed(1)} GiB available. Check storage before new builds.`;
  }
  const response = await fetch(url, {
    body: message,
    headers: {
      Priority: state === "critical" ? "high" : "default",
      Title: test ? "Homelab disk alarm test" : "Homelab disk headroom",
    },
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    throw new Error("notification failed");
  }
  const text = await response.text();
  if (text.length > MAX_BYTES) {
    throw new Error("notification response invalid");
  }
  const result = JSON.parse(text);
  if (result.event !== "message" || !result.id) {
    throw new Error("notification response invalid");
  }
  return result.id;
};
const main = async (test = false) => {
  let bytes = null;
  try {
    bytes = await measure();
  } catch {
    /* unknown must notify, not look healthy */
  }
  if (test) {
    if (bytes === null) {
      throw new Error("test metric unavailable");
    }
    await notify("warning", bytes, true);
    console.log("TEST notification accepted; current metric available");
    return;
  }
  let state;
  try {
    state = await kubeRequest("GET");
  } catch {
    // A broken state store must not silently suppress the alarm.
    await notify("unknown", null, false);
    throw new Error("state unavailable");
  }
  const previous = ["healthy", "warning", "critical", "unknown"].includes(
    state.data?.status
  )
    ? state.data.status
    : "";
  const now = Date.now();
  const rawSentAt = Number(state.data?.lastNotifiedAt || "0");
  const sentAt =
    Number.isFinite(rawSentAt) && rawSentAt <= now && rawSentAt > 0
      ? rawSentAt
      : 0;
  const current = classify(bytes, previous);
  const send = shouldNotify(current, previous, sentAt, now);
  if (send) {
    await notify(current, bytes, false);
  }
  await kubeRequest("PATCH", {
    data: {
      availableBytes: bytes === null ? "unknown" : String(bytes),
      lastCheckedAt: String(now),
      lastNotifiedAt: String(send ? now : sentAt),
      status: current,
    },
    metadata: { resourceVersion: state.metadata.resourceVersion },
  });
  console.log(
    `headroom=${current} metric=${bytes === null ? "unknown" : "available"} notified=${send}`
  );
};
if (require.main === module) {
  // The CLI boundary reports failure without including secrets or raw errors.
  // oxlint-disable-next-line promise/prefer-await-to-then
  main(process.argv.includes("--test-alert")).catch(() => {
    console.error(
      "disk monitor failed; check connectivity and notification state"
    );
    process.exitCode = 1;
  });
}
module.exports = { GIB, classify, parseSamples, shouldNotify };
