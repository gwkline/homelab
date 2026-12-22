#!/bin/sh
set -eu

cd "$(dirname "$0")/../../.."
if KUBECONFIG='' ./scripts/failover-drill.sh census; then
  echo 'FAIL: accepted implicit kubeconfig' >&2
  exit 1
fi
if KUBECONFIG=./package.json ./scripts/failover-drill.sh pod test app=canary http://localhost; then
  echo 'FAIL: accepted pod drill without confirmation' >&2
  exit 1
fi

KUBECONFIG=./package.json PYTHONDONTWRITEBYTECODE=1 python3 - <<'PY'
import argparse
import importlib.util
from itertools import chain, repeat
import threading
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("drill", "scripts/lib/failover-drill.py")
drill = importlib.util.module_from_spec(spec)
spec.loader.exec_module(drill)


def pod(uid, node, *, terminating=False):
    return {
        "metadata": {
            "name": "canary", "namespace": "test", "uid": uid,
            "ownerReferences": [{"uid": "controller", "controller": True}],
            **({"deletionTimestamp": "2026-01-01T00:00:00Z"} if terminating else {}),
        },
        "spec": {"nodeName": node, "containers": [{"name": "canary"}]},
        "status": {
            "conditions": [{"type": t, "status": "True"} for t in ("Ready", "PodScheduled")],
            "containerStatuses": [{"state": {"running": {"startedAt": "2026-01-01T00:00:03Z"}}}],
        },
    }


def service(uid, ready=True, terminating=False):
    return {
        "metadata": {"labels": {"kubernetes.io/service-name": "canary"}},
        "endpoints": [{"targetRef": {"uid": uid}, "conditions": {"ready": ready, "terminating": terminating}}],
    }


class DrillTests(unittest.TestCase):
    def test_census_includes_admitted_tolerations_and_live_image_policy(self):
        target = pod("old", "worker")
        target["spec"]["containers"][0].update(image="example/canary:v1", imagePullPolicy="IfNotPresent")
        target["spec"]["tolerations"] = [
            {"key": "node.kubernetes.io/unreachable", "effect": "NoExecute", "tolerationSeconds": 300},
            {"operator": "Exists"},
            {"key": "node.kubernetes.io/not-ready", "effect": "NoSchedule"},
        ]
        fixtures = {
            "leases": [{"metadata": {"name": "worker"}, "spec": {"renewTime": "2026-01-01T00:00:00Z"}}],
            "nodes": [{"metadata": {"name": "worker"}, "spec": {}}],
            "pods": [target],
        }
        with patch.object(drill, "kubectl", side_effect=lambda _, resource, *args: {"items": fixtures.get(resource, [])}), \
             patch.object(drill, "emit") as emit:
            drill.census()
        record = emit.call_args.args[0]
        self.assertEqual(record["nodes"][0]["leaseRenewTime"], "2026-01-01T00:00:00Z")
        self.assertEqual(record["pods"][0]["containers"][0]["imagePullPolicy"], "IfNotPresent")
        self.assertEqual(record["pods"][0]["nodeNoExecuteTolerations"], target["spec"]["tolerations"][:2])

    def test_modes(self):
        for mode in ("pod", "node"):
            with self.subTest(mode=mode):
                self.run_mode(mode)

    def test_forbidden_optional_census_resources_are_noted(self):
        def kubectl(_, resource, *args):
            if resource in ("leases", "storageclasses"):
                raise drill.Forbidden()
            return {"items": []}

        with patch.object(drill, "kubectl", side_effect=kubectl), patch.object(drill, "emit") as emit:
            drill.census()
        self.assertEqual(emit.call_args.args[0]["skipped"], [
            {"resource": "leases", "reason": "forbidden"},
            {"resource": "storageclasses", "reason": "forbidden"},
        ])

    def test_forbidden_endpoint_reads_fall_back_to_pod_ready(self):
        for mode in ("pod", "node"):
            with self.subTest(mode=mode):
                self.run_mode(mode, forbidden=True)

    def test_kubectl_distinguishes_server_forbidden_from_connection_failure(self):
        for stderr, expected in (("Error from server (Forbidden): no access", drill.Forbidden),
                                 ("The connection to the server was refused", drill.DrillError)):
            with patch.object(drill.subprocess, "run", return_value=drill.subprocess.CompletedProcess([], 1, "", stderr)):
                with self.assertRaises(expected) as err:
                    drill.kubectl("get", "leases")
                self.assertIs(type(err.exception), expected)
                self.assertNotIn(stderr, str(err.exception))

    def test_recovery_signal_cannot_complete_with_withdrawn_endpoint(self):
        self.run_mode("pod", withdraw=True)

    def test_poll_crossing_timeout_cannot_complete(self):
        self.run_mode("pod", late_poll=True)

    def run_mode(self, mode, withdraw=False, late_poll=False, forbidden=False):
        args = argparse.Namespace(mode=mode, node="worker", namespace="test", selector="app=canary",
                                  url="http://localhost", timeout=10)
        pods = chain([[pod("old", "worker")]], repeat([pod("old", "worker", terminating=True), pod("new", "other")]))
        slices = chain([[service("old")]], repeat([service("new", ready=not withdraw)]))
        nodes = chain(
            [{"metadata": {}, "spec": {}, "status": {"conditions": [{"type": "Ready", "status": "True"}]}}],
            repeat({"spec": {"taints": [{"key": "node.kubernetes.io/unreachable", "effect": "NoExecute"}]},
                    "status": {"conditions": [{"type": "Ready", "status": "Unknown"}]}}),
        )
        sampled = threading.Event()
        now = 0

        class RecoverySignal(threading.Event):
            def clear(self):
                super().clear()
                if withdraw:
                    self.set()

        def kubectl(verb, resource, *argv, data=None):
            nonlocal now
            if verb == "delete":
                self.assertEqual(mode, "pod")
                self.assertEqual(resource, "--raw")
                self.assertEqual(argv[0], "/api/v1/namespaces/test/pods/canary")
                self.assertEqual(data["preconditions"], {"uid": "old"})
                return {}
            if resource == "node":
                return next(nodes)
            if forbidden and resource == "endpointslices":
                raise drill.Forbidden()
            if late_poll and resource == "endpointslices":
                item = next(slices)
                if item[0]["endpoints"][0]["targetRef"]["uid"] == "new":
                    now = args.timeout + 1
                return {"items": item}
            return {"items": next(pods if resource == "pods" else slices)}

        def probe(url, timeline, stop, endpoint_seen, recovered):
            if endpoint_seen.wait(0.05 if withdraw else 2):
                timeline.record("http_sustained_success")
                recovered.set()
                sampled.set()

        # Resolve the sampled HTTP success before the next API poll.
        event = threading.Event
        events = iter((event(), event(), RecoverySignal()))
        with patch.object(drill, "kubectl", side_effect=kubectl) as api, patch.object(drill, "emit") as emit, \
             patch.object(drill, "http_ok", return_value=True), patch.object(drill, "probe", side_effect=probe), \
             patch.object(drill.time, "sleep", side_effect=lambda _: self.assertTrue(sampled.wait(2))) as sleeper, \
             patch.object(drill.time, "monotonic", side_effect=lambda: now), \
             patch.object(drill.threading, "Event", side_effect=lambda: next(events, None) or event()):
            if withdraw:
                sleeper.side_effect = DrillIterationEnded
                with self.assertRaises(DrillIterationEnded):
                    drill.drill(args)
                self.assertNotIn("complete", [c.args[0]["event"] for c in emit.call_args_list])
                return
            if late_poll:
                with self.assertRaisesRegex(drill.DrillError, "timed out"):
                    drill.drill(args)
                self.assertEqual(emit.call_args.args[0]["event"], "timeout")
                return
            drill.drill(args)
        reports = [c.args[0] for c in emit.call_args_list]
        events = [r["event"] for r in reports]
        self.assertEqual(
            events,
            (["skipped"] if forbidden else []) +
            (["delete_requested", "delete_accepted"] if mode == "pod" else
             ["armed", "node_ready_unknown", "node_noexecute_unreachable"]) +
            ["old_pod_terminating", "new_pod_seen", "new_pod_scheduled", "new_pod_started",
             "new_pod_ready"] + ([] if forbidden else ["endpoint_ready"]) +
            ["http_sustained_success", "complete"],
        )
        if forbidden:
            self.assertEqual((reports[0]["milestone"], reports[0]["reason"]), ("endpoint_ready", "forbidden"))
        self.assertIs(reports[-1]["oldPodGone"], False)
        terminating = next(r for r in reports if r["event"] == "old_pod_terminating")
        self.assertEqual(terminating["graceDeadlineAt"], "2026-01-01T00:00:00Z")
        self.assertNotIn("sourceAt", terminating)
        self.assertEqual(sum(call.args[0] == "delete" for call in api.call_args_list), int(mode == "pod"))

    def test_endpoint_is_attributed_to_ready_nonterminating_pod_uid(self):
        self.assertEqual(drill.endpoints([service("old"), service("new", ready=False),
                                         service("new", terminating=True)], "new"), set())
        self.assertEqual(drill.endpoints([service("new")], "new"), {"canary"})

    def test_repeated_and_one_shot_events_share_output_lock(self):
        timeline = drill.Timeline()

        def emit(_):
            self.assertTrue(timeline.lock.locked())

        with patch.object(drill, "emit", side_effect=emit) as output:
            timeline.write("http_probe", ok=True)
            timeline.record("endpoint_ready")
            timeline.record("endpoint_ready")
        self.assertEqual(output.call_count, 2)

    def test_probe_requires_three_consecutive_successes_after_endpoint(self):
        stop, endpoint, recovered = threading.Event(), threading.Event(), threading.Event()
        samples = iter((True, True, False, True, True, True))

        def tick(_):
            result = next(samples)
            endpoint.set()
            return result

        timeline = drill.Timeline()
        with patch.object(drill, "http_ok", side_effect=tick), patch.object(drill, "emit") as emit, \
             patch.object(stop, "wait", side_effect=lambda _: stop.set() if recovered.is_set() else None):
            drill.probe("http://localhost", timeline, stop, endpoint, recovered)
        reports = [c.args[0] for c in emit.call_args_list]
        self.assertEqual([r["ok"] for r in reports[:-1]], [True, True, False, True, True, True])
        self.assertEqual(reports[-1]["event"], "http_sustained_success")
        self.assertEqual(reports[-1]["consecutiveSamples"], 3)


class DrillIterationEnded(Exception):
    pass


unittest.main()
PY
