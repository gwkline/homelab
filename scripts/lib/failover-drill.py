import argparse
from datetime import datetime, timezone
import json
import os
import re
import subprocess
import sys
import threading
import time
from urllib.parse import urlsplit


NODE_TAINTS = {"node.kubernetes.io/not-ready", "node.kubernetes.io/unreachable"}


class DrillError(Exception):
    pass


class Forbidden(DrillError):
    pass


def kubectl(*args, data=None):
    result = subprocess.run(
        ["kubectl", "--kubeconfig", os.environ["KUBECONFIG"], "--request-timeout=5s", *args],
        input=json.dumps(data) if data is not None else None,
        capture_output=True,
        text=True,
        timeout=8,
        check=False,
    )
    if result.returncode:
        error = Forbidden if "Error from server (Forbidden):" in result.stderr else DrillError
        raise error(f"kubectl {args[0]} failed; check cluster connectivity, context and permissions")
    return json.loads(result.stdout)


def ref(obj):
    meta = obj["metadata"]
    return {"namespace": meta.get("namespace"), "name": meta["name"]}


def condition(obj, key, status):
    return next(
        (
            cond for cond in obj.get("status", {}).get("conditions", [])
            if cond["type"] == key and cond["status"] == status
        ),
        None,
    )


def uid(obj):
    return obj["metadata"]["uid"]


def census():
    skipped = []

    def items(*args, optional=False):
        try:
            return kubectl("get", *args, "-o", "json")["items"]
        except Forbidden:
            if not optional:
                raise
            skipped.append({"resource": args[0], "reason": "forbidden"})
            return []

    leases = {
        lease["metadata"]["name"]: lease["spec"].get("renewTime")
        for lease in items("leases", "-n", "kube-node-lease", optional=True)
    }
    nodes = [
        {
            **ref(n), "leaseRenewTime": leases.get(n["metadata"]["name"]),
            "roles": sorted(k for k in n["metadata"].get("labels", {}) if k.startswith("node-role.kubernetes.io/")),
            "ready": next((condition(n, "Ready", s) for s in ("True", "False", "Unknown") if condition(n, "Ready", s)), None),
            "unschedulable": n["spec"].get("unschedulable", False),
            "allocatable": n.get("status", {}).get("allocatable"),
            "taints": [
                {k: t[k] for k in ("key", "effect", "timeAdded") if k in t}
                for t in n["spec"].get("taints", [])
            ],
        }
        for n in items("nodes")
    ]
    workloads = [
        {
            **ref(w), "kind": w["kind"], "replicas": w["spec"]["replicas"],
            "readyReplicas": w.get("status", {}).get("readyReplicas", 0),
        }
        for w in items("deployments,statefulsets", "-A")
    ]
    pods = [
        {
            **ref(p), "node": p["spec"].get("nodeName"), "phase": p.get("status", {}).get("phase"),
            "containers": [
                {k: c[k] for k in ("name", "image", "imagePullPolicy")}
                for group in ("initContainers", "containers")
                for c in p["spec"].get(group, [])
            ],
            "nodeNoExecuteTolerations": [
                t for t in p["spec"].get("tolerations", [])
                if t.get("effect", "") in ("", "NoExecute")
                and (t.get("key") in NODE_TAINTS or (not t.get("key") and t.get("operator") == "Exists"))
            ],
        }
        for p in items("pods", "-A")
    ]
    budgets = [
        {
            **ref(b), **{k: b["spec"][k] for k in ("minAvailable", "maxUnavailable") if k in b["spec"]},
            "disruptionsAllowed": b.get("status", {}).get("disruptionsAllowed"),
        }
        for b in items("poddisruptionbudgets", "-A")
    ]
    classes = [
        {
            **ref(s), "provisioner": s["provisioner"], "volumeBindingMode": s.get("volumeBindingMode"),
            "default": s["metadata"].get("annotations", {}).get("storageclass.kubernetes.io/is-default-class") == "true",
        }
        for s in items("storageclasses", optional=True)
    ]
    claims = [
        {
            **ref(c), "volumeName": c["spec"].get("volumeName"),
            "storageClassName": c["spec"].get("storageClassName"), "accessModes": c["spec"]["accessModes"],
        }
        for c in items("persistentvolumeclaims", "-A")
    ]
    volumes = [
        {
            **ref(v), "storageClassName": v["spec"].get("storageClassName"),
            "accessModes": v["spec"]["accessModes"], "nodeAffinity": v["spec"].get("nodeAffinity"),
        }
        for v in items("persistentvolumes")
    ]
    emit({
        "nodes": nodes, "workloads": workloads,
        "pods": sorted(pods, key=lambda p: (p["node"] or "", p["namespace"], p["name"])),
        "pdbs": budgets, "storageClasses": classes, "pvcs": claims, "pvs": volumes,
        "skipped": skipped,
    })


def emit(record):
    print(json.dumps(record, separators=(",", ":")), flush=True)


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def endpoints(slices, pod_uid):
    return {
        item["metadata"]["labels"]["kubernetes.io/service-name"]
        for item in slices
        if item["metadata"].get("labels", {}).get("kubernetes.io/service-name")
        for ep in item.get("endpoints", [])
        if (ep.get("targetRef") or {}).get("uid") == pod_uid
        and ep.get("conditions", {}).get("ready") is True
        and not ep.get("conditions", {}).get("terminating", False)
    }


def http_ok(url):
    result = subprocess.run(
        ["curl", "-q", "--silent", "--max-time", "0.9", "--output", "/dev/null",
         "--write-out", "%{http_code}", "--", url],
        capture_output=True,
        text=True,
        check=False,
    )
    return result.returncode == 0 and re.fullmatch(r"2[0-9]{2}", result.stdout) is not None


class Timeline:
    def __init__(self):
        self.origin = time.monotonic()
        self.events = set()
        self.lock = threading.Lock()

    def record(self, event, **fields):
        with self.lock:
            if event not in self.events:
                self.events.add(event)
                self._write(event, **fields)

    def write(self, event, **fields):
        with self.lock:
            self._write(event, **fields)

    def _write(self, event, **fields):
        emit({
            "event": event, "observedAt": timestamp(),
            "elapsedSeconds": round(time.monotonic() - self.origin, 3), **fields,
        })


def probe(url, timeline, stop, endpoint_seen, recovered):
    consecutive = 0
    first = None
    tick = time.monotonic()
    while not stop.is_set():
        eligible = endpoint_seen.is_set()
        ok = http_ok(url)
        timeline.write("http_probe", ok=ok)
        if eligible and endpoint_seen.is_set() and ok:
            if not consecutive:
                first = timestamp()
            consecutive += 1
            if consecutive == 3:
                timeline.record("http_sustained_success", firstSuccessAt=first, consecutiveSamples=3)
                recovered.set()
        else:
            consecutive = 0
            recovered.clear()
        tick = max(tick + 1, time.monotonic())
        stop.wait(max(0, tick - time.monotonic()))


def drill(args):
    def snapshot(resource, *flags):
        return kubectl("get", resource, "-n", args.namespace, *flags, "-o", "json")["items"]

    def selected():
        return snapshot("pods", "-l", args.selector)

    def slices():
        return snapshot("endpointslices")

    def node():
        return kubectl("get", "node", args.node, "-o", "json")

    pods = selected()
    if len(pods) != 1 or not condition(pods[0], "Ready", "True") or pods[0]["metadata"].get("deletionTimestamp"):
        raise DrillError("selector must match exactly one non-terminating Ready pod")
    old = pods[0]
    owner = next((r["uid"] for r in old["metadata"].get("ownerReferences", []) if r.get("controller")), None)
    if not owner:
        raise DrillError("target must be managed by a workload controller")
    try:
        services = endpoints(slices(), uid(old))
        if not services:
            raise DrillError("target pod must initially be a Ready EndpointSlice backend")
    except Forbidden:
        services = None
    if args.mode == "node":
        if old["spec"].get("nodeName") != args.node:
            raise DrillError("selected pod is not on the target node")
        initial = node()
        if not condition(initial, "Ready", "True") or lost_taints(initial):
            raise DrillError("target node must initially be Ready without failure taints")
        roles = initial["metadata"].get("labels", {})
        if any(f"node-role.kubernetes.io/{role}" in roles for role in ("control-plane", "master", "etcd")):
            raise DrillError("node mode is for worker nodes, not the control plane or datastore")
    if not http_ok(args.url):
        raise DrillError("baseline URL must return HTTP 2xx before the drill")

    timeline = Timeline()
    if services is None:
        timeline.record("skipped", milestone="endpoint_ready", reason="forbidden")
    stop, endpoint_seen, recovered = threading.Event(), threading.Event(), threading.Event()
    deadline = timeline.origin + args.timeout
    worker = threading.Thread(target=probe, args=(args.url, timeline, stop, endpoint_seen, recovered))
    worker.start()
    try:
        if args.mode == "pod":
            timeline.record("delete_requested", pod=ref(old), uid=uid(old))
            kubectl(
                "delete", "--raw", f"/api/v1/namespaces/{args.namespace}/pods/{old['metadata']['name']}",
                "-f", "-", data={"apiVersion": "v1", "kind": "DeleteOptions", "preconditions": {"uid": uid(old)}},
            )
            timeline.record("delete_accepted")
        else:
            timeline.record("armed", node=args.node, pod=ref(old), uid=uid(old))
            print("Armed: operator may now stop the approved worker node.", file=sys.stderr, flush=True)
        new_uid = None
        while time.monotonic() < deadline:
            if args.mode == "node":
                current = node()
                for state in ("Unknown", "False"):
                    ready = condition(current, "Ready", state)
                    if ready:
                        timeline.record("node_ready_" + state.lower(), sourceAt=ready.get("lastTransitionTime"))
                for taint in lost_taints(current):
                    timeline.record("node_noexecute_" + taint["key"].split("/")[-1], sourceAt=taint.get("timeAdded"))

            pods = selected()
            previous = next((pod for pod in pods if uid(pod) == uid(old)), None)
            if previous is None:
                timeline.record("old_pod_gone")
            elif previous["metadata"].get("deletionTimestamp"):
                timeline.record("old_pod_terminating", graceDeadlineAt=previous["metadata"]["deletionTimestamp"])

            candidates = [
                pod for pod in pods if uid(pod) != uid(old)
                and not pod["metadata"].get("deletionTimestamp")
                and (args.mode != "node" or pod["spec"].get("nodeName") != args.node)
                and any(r["uid"] == owner and r.get("controller") for r in pod["metadata"].get("ownerReferences", []))
            ]
            if len(candidates) > 1 or (new_uid and (not candidates or uid(candidates[0]) != new_uid)):
                raise DrillError("replacement changed or is ambiguous; rerun without a concurrent rollout")
            endpoint_ready = False
            if candidates:
                new = candidates[0]
                new_uid = uid(new)
                timeline.record("new_pod_seen", pod=ref(new), uid=new_uid, sourceAt=new["metadata"].get("creationTimestamp"))
                scheduled = condition(new, "PodScheduled", "True")
                ready = condition(new, "Ready", "True")
                running = [
                    c.get("state", {}).get("running", {}).get("startedAt")
                    for c in new.get("status", {}).get("containerStatuses", [])
                ]
                if scheduled:
                    timeline.record("new_pod_scheduled", node=new["spec"].get("nodeName"), sourceAt=scheduled.get("lastTransitionTime"))
                if len(running) == len(new["spec"]["containers"]) and all(running):
                    timeline.record("new_pod_started", sourceAt=max(running))
                if ready:
                    timeline.record("new_pod_ready", sourceAt=ready.get("lastTransitionTime"))
                if ready and services is not None:
                    try:
                        endpoint_ready = services <= endpoints(slices(), new_uid)
                    except Forbidden:
                        services = None
                        timeline.record("skipped", milestone="endpoint_ready", reason="forbidden")
                if ready and services is None:
                    endpoint_ready = True
                if endpoint_ready:
                    if services is not None:
                        timeline.record("endpoint_ready", services=sorted(services))
                    endpoint_seen.set()
                else:
                    endpoint_seen.clear()
                    recovered.clear()
            deletion_observed = previous is None or previous["metadata"].get("deletionTimestamp")
            if (time.monotonic() < deadline and endpoint_ready and recovered.is_set() and deletion_observed
                and {"new_pod_scheduled", "new_pod_started", "new_pod_ready"} <= timeline.events):
                timeline.record("complete", oldPodGone=previous is None)
                return
            time.sleep(max(0, min(1, deadline - time.monotonic())))
        timeline.record("timeout")
        raise DrillError("drill timed out; inspect the recorded milestones")
    finally:
        stop.set()
        worker.join()


def lost_taints(node):
    return [
        t for t in node["spec"].get("taints", [])
        if t["effect"] == "NoExecute" and t["key"] in NODE_TAINTS
    ]


def main():
    parser = argparse.ArgumentParser(prog="failover-drill.sh")
    modes = parser.add_subparsers(dest="mode", required=True)
    modes.add_parser("census")
    for mode in ("pod", "node"):
        sub = modes.add_parser(mode)
        if mode == "node":
            sub.add_argument("node")
        sub.add_argument("namespace")
        sub.add_argument("selector")
        sub.add_argument("url")
        sub.add_argument("--timeout", type=int, default=600, metavar="SECONDS")
        if mode == "pod":
            sub.add_argument("--confirm-delete", action="store_true", required=True)
    args = parser.parse_args()
    if args.mode == "census":
        census()
        return
    url = urlsplit(args.url)
    if url.scheme not in ("http", "https") or not url.hostname or url.username is not None:
        raise DrillError("URL must be HTTP(S) without embedded credentials")
    if args.timeout < 1 or not args.selector.strip():
        raise DrillError("timeout must be positive and selector must not be empty")
    if not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?", args.namespace):
        raise DrillError("invalid namespace")
    if args.mode == "node" and not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", args.node):
        raise DrillError("invalid node name")
    drill(args)


if __name__ == "__main__":
    try:
        main()
    except DrillError as err:
        sys.exit(f"FAIL: {err}")
    except (OSError, subprocess.TimeoutExpired, ValueError):
        sys.exit("FAIL: command unavailable, timed out or returned invalid data")
    except KeyboardInterrupt:
        sys.exit(130)
