import { expect, it } from "vitest";

import { manifests as triage } from "../../email-triage/manifests.ts";
import { manifests as classifier } from "../manifests.ts";

const namespaceSelector = (name: string) => ({
  matchLabels: { "kubernetes.io/metadata.name": name },
});

it("allows agents/email-triage to reach the classifier's Service target port", () => {
  const [cron] = triage["cronjob.yaml"];
  const [service] = classifier["service.yaml"];
  const [deployment] = classifier["deployment.yaml"];
  const triagePod = cron.spec.jobTemplate.spec.template;
  const gateway = deployment.spec.template.spec.containers.find(
    (container) => "ports" in container
  );
  const [servicePort] = service.spec.ports;
  const port = gateway?.ports?.find(
    ({ name }) => name === servicePort?.targetPort
  )?.containerPort;
  const triageSelector = { matchLabels: triagePod.metadata.labels };
  const classifierSelector = { matchLabels: service.spec.selector };

  expect(triagePod.spec.containers[0].env).toContainEqual({
    name: "CLASSIFIER_URL",
    value: `http://${service.metadata.name}.${service.metadata.namespace}.svc.cluster.local/predict`,
  });
  expect(servicePort?.port).toBe(80);
  expect(port).toBe(8080);
  expect(deployment.spec.template.metadata.labels).toMatchObject(
    service.spec.selector
  );

  const [egress] = triage["netpol.yaml"];
  const ports = [{ port, protocol: "TCP" }];
  expect(egress.metadata.namespace).toBe(cron.metadata.namespace);
  expect(egress.spec.podSelector).toEqual(triageSelector);
  expect(egress.spec.egress).toContainEqual({
    ports,
    to: [
      {
        namespaceSelector: namespaceSelector(service.metadata.namespace),
        podSelector: classifierSelector,
      },
    ],
  });

  const ingress = classifier["netpol.yaml"].find(
    ({ metadata }) => metadata.name === "allow-email-triage-to-email-classifier"
  );
  expect(ingress?.metadata.namespace).toBe(service.metadata.namespace);
  expect(ingress?.spec).toEqual({
    ingress: [
      {
        from: [
          {
            namespaceSelector: namespaceSelector(cron.metadata.namespace),
            podSelector: triageSelector,
          },
        ],
        ports,
      },
    ],
    podSelector: classifierSelector,
    policyTypes: ["Ingress"],
  });
});
