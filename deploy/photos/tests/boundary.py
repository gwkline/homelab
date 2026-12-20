"""Check the full set of grants because NetworkPolicies are additive."""
import json
from pathlib import Path
import sys
import unittest


base, home = (json.loads(Path(path).read_text()) for path in sys.argv[1:])
ports = {"immich-server": 2283, "immich-db": 5432, "immich-cache": 6379}


def selector(app):
    return {"matchLabels": {"app": app}}


class Boundary(unittest.TestCase):
    def test_log_collection(self):
        config, = (obj["data"]["config.alloy"] for obj in home
                   if obj["kind"] == "ConfigMap" and obj["metadata"]["name"] == "alloy-config")
        rules = config.split('discovery.relabel "pods" {', 1)[1].split('loki.source.kubernetes', 1)[0]
        first = rules.split("rule {", 1)[1].split("}", 1)[0]
        self.assertEqual(" ".join(first.split()),
                         'source_labels = ["__meta_kubernetes_namespace"] regex = "^photos$" action = "drop"')
        self.assertEqual(config.count("loki.source.kubernetes"), 1)
        self.assertIn('loki.source.kubernetes "pods" { targets = discovery.relabel.pods.output',
                      " ".join(config.split()))

    def test_inactive(self):
        for obj in home:
            meta = obj["metadata"]
            self.assertNotEqual(meta.get("namespace"), "photos")
            if obj["kind"] == "Namespace":
                self.assertNotEqual(meta["name"], "photos")
        self.assertCountEqual([obj["kind"] for obj in base],
                              ["Namespace", "ServiceAccount", "ConfigMap"] + ["Deployment"] * 3 + ["Service"] * 3 + ["NetworkPolicy"] * 4)
        for obj in base:
            meta = obj["metadata"]
            if obj["kind"] == "Namespace":
                self.assertEqual(meta["name"], "photos")
                self.assertEqual(meta["labels"]["pod-security.kubernetes.io/enforce"], "restricted")
                self.assertEqual(meta["labels"]["policy.sigstore.dev/include"], "true")
            else:
                self.assertEqual(meta["namespace"], "photos")
            if obj["kind"] == "ServiceAccount":
                self.assertEqual(meta["name"], "default")
                self.assertIs(obj["automountServiceAccountToken"], False)

    def test_dormant_workloads(self):
        deployments = {o["metadata"]["name"]: o["spec"] for o in base if o["kind"] == "Deployment"}
        self.assertEqual(set(deployments), set(ports))
        for name, spec in deployments.items():
            self.assertEqual(spec["replicas"], 0)
            self.assertEqual(spec["strategy"]["type"], "Recreate")
            self.assertEqual(spec["template"]["metadata"]["labels"]["app"], name)
            pod = spec["template"]["spec"]
            self.assertIs(pod["automountServiceAccountToken"], False)
            self.assertTrue(pod["securityContext"]["runAsNonRoot"])
            self.assertEqual(pod["securityContext"]["seccompProfile"]["type"], "RuntimeDefault")
            if name != "immich-server":
                self.assertNotIn("initContainers", pod)
            container, = pod["containers"]
            self.assertRegex(container["image"], r"@sha256:[0-9a-f]{64}$")
            self.assertIs(container["securityContext"]["allowPrivilegeEscalation"], False)
            self.assertEqual(container["securityContext"]["capabilities"]["drop"], ["ALL"])
            self.assertEqual(container["ports"][0]["containerPort"], ports[name])
            self.assertEqual(set(container["resources"]["limits"]), {"cpu", "memory", "ephemeral-storage"})
            volumes = {v["name"]: v for v in pod["volumes"]}
            mounts = {m["mountPath"]: volumes[m["name"]] for m in container["volumeMounts"]}
            for v in volumes.values():
                self.assertNotIn("hostPath", v)
            env = {e["name"]: e for e in container.get("env", [])}
            if name == "immich-db":
                self.assertEqual(mounts["/var/lib/postgresql"]["persistentVolumeClaim"]["claimName"], "photos-db")
                self.assertEqual(env["PGDATA"]["value"], "/var/lib/postgresql/19/docker")
                self.assertEqual(env["POSTGRES_PASSWORD"]["valueFrom"]["secretKeyRef"]["name"], "photos-db-bootstrap")
            elif name == "immich-server":
                self.assertNotIn("fsGroup", pod["securityContext"])
                guard, = pod["initContainers"]
                self.assertEqual(guard["image"], container["image"])
                self.assertEqual(guard["command"], ["node", "/etc/immich/check-media.mjs", "/volume"])
                self.assertEqual(guard["env"], [{"name": "PHOTOS_VOLUME_ID", "valueFrom": {
                    "configMapKeyRef": {"name": "photos-volume", "key": "id"}}}])
                self.assertEqual(guard["securityContext"], {"allowPrivilegeEscalation": False,
                    "readOnlyRootFilesystem": True, "capabilities": {"drop": ["ALL"]}})
                self.assertCountEqual(guard["volumeMounts"], [
                    {"name": "media", "mountPath": "/volume", "readOnly": True},
                    {"name": "settings", "mountPath": "/etc/immich", "readOnly": True}])
                self.assertEqual([m for m in container["volumeMounts"] if m["name"] == "media"],
                                 [{"name": "media", "mountPath": "/data", "subPath": "library"}])
                self.assertEqual(mounts["/data"]["persistentVolumeClaim"]["claimName"], "photos-media")
                self.assertIn("sizeLimit", mounts["/cache"]["emptyDir"])
                self.assertEqual(env["DB_USERNAME"]["value"], "immich_app")
                for password in ("DB_PASSWORD", "REDIS_PASSWORD"):
                    self.assertEqual(env[password]["valueFrom"]["secretKeyRef"]["name"], "photos-server")
                settings, = [o for o in base if o["kind"] == "ConfigMap"]
                self.assertEqual(mounts["/etc/immich"]["configMap"]["name"], settings["metadata"]["name"])
                config = json.loads(settings["data"]["config.json"])
                for feature in ("machineLearning", "map", "reverseGeocoding", "newVersionCheck"):
                    self.assertIs(config[feature]["enabled"], False)
            else:
                self.assertEqual(mounts["/data"]["persistentVolumeClaim"]["claimName"], "photos-queue")
                self.assertEqual(mounts["/etc/valkey"]["secret"]["secretName"], "photos-cache")
                self.assertIn("--aclfile", container["args"])

    def test_services(self):
        services = {obj["metadata"]["name"]: obj for obj in base if obj["kind"] == "Service"}
        self.assertEqual(set(services), set(ports))
        for app, port in ports.items():
            self.assertFalse(services[app]["metadata"].get("annotations"))
            self.assertEqual(services[app]["spec"], {
                "type": "ClusterIP", "selector": {"app": app},
                "ports": [{"name": app.removeprefix("immich-"), "protocol": "TCP",
                           "port": port, "targetPort": port}],
            })

    def test_only_server_to_dependencies(self):
        specs = [obj["spec"] for obj in base if obj["kind"] == "NetworkPolicy"]
        expected = [{"podSelector": {}, "policyTypes": ["Ingress", "Egress"]}]
        server = selector("immich-server")
        egress = []
        for app in ("immich-db", "immich-cache"):
            tcp = [{"protocol": "TCP", "port": ports[app]}]
            expected.append({"podSelector": selector(app), "policyTypes": ["Ingress"],
                             "ingress": [{"from": [{"podSelector": server}], "ports": tcp}]})
            egress.append({"to": [{"podSelector": selector(app)}], "ports": tcp})
        dns = {"namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": "kube-system"}},
               "podSelector": {"matchLabels": {"k8s-app": "kube-dns"}}}
        egress.append({"to": [dns], "ports": [{"protocol": p, "port": 53} for p in ("UDP", "TCP")]})
        expected.append({"podSelector": server, "policyTypes": ["Egress"], "egress": egress})
        self.assertCountEqual(specs, expected)


if __name__ == "__main__":
    unittest.main(argv=sys.argv[:1])
