#!/usr/bin/env python3
"""Configure a single tailnet GPU peer and its narrow classifier egress."""
import argparse
import ipaddress
import json
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument('--address', required=True, help='GPU node Tailscale IPv4 address')
parser.add_argument('--hostname', required=True, help='GPU node certificate DNS name')
args = parser.parse_args()
ip = ipaddress.ip_address(args.address)
if ip.version != 4 or ip not in ipaddress.ip_network('100.64.0.0/10'):
    parser.error('address must be an IPv4 Tailscale address')
if not args.hostname.isascii() or not args.hostname.endswith('.ts.net') or not all(c.isalnum() or c in '.-' for c in args.hostname):
    parser.error('hostname must be a tailnet .ts.net DNS name')
metadata = {'name': 'email-classifier-gpu-route', 'namespace': 'email-agent'}
policy_spec = {'podSelector': {'matchLabels': {'app': 'email-classifier'}},
               'policyTypes': ['Egress'],
               'egress': [{'to': [{'ipBlock': {'cidr': str(ip) + '/32'}}],
                           'ports': [{'protocol': 'TCP', 'port': 8443}]}]}
objects = [
    {'apiVersion': 'v1', 'kind': 'ConfigMap', 'metadata': metadata,
     'data': {'address': str(ip), 'hostname': args.hostname}},
    {'apiVersion': 'networking.k8s.io/v1', 'kind': 'NetworkPolicy', 'metadata': metadata,
     'spec': policy_spec}
]
subprocess.run(['kubectl', '--namespace', 'email-agent', 'apply', '--server-side',
                '--field-manager=email-gpu-route', '-f', '-'],
               input=json.dumps({'apiVersion': 'v1', 'kind': 'List', 'items': objects}),
               text=True, check=True)
for kind, expected in [('configmap', objects[0]), ('networkpolicy', objects[1])]:
    raw = subprocess.check_output(['kubectl', '-n', 'email-agent', 'get', kind,
                                   metadata['name'], '-o', 'json'], text=True)
    actual = json.loads(raw)
    if kind == 'configmap':
        assert actual['data'] == expected['data']
    else:
        assert actual['spec']['podSelector'] == policy_spec['podSelector']
        assert actual['spec']['egress'] == policy_spec['egress']
        assert actual['spec']['policyTypes'] == ['Egress']
    print('VERIFIED', kind, metadata['name'])
