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
    def test_inactive(self):
        for obj in home:
            meta = obj["metadata"]
            self.assertNotEqual(meta.get("namespace"), "photos")
            if obj["kind"] == "Namespace":
                self.assertNotEqual(meta["name"], "photos")
        self.assertCountEqual([obj["kind"] for obj in base],
                              ["Namespace", "ServiceAccount"] + ["Service"] * 3 + ["NetworkPolicy"] * 4)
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
