"""GPU routing must never displace the healthy CPU on bad/untrusted replies."""
import importlib.util
import json
import os
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

path = Path(__file__).resolve().parents[1] / 'base/api/main.py'
spec = importlib.util.spec_from_file_location('classifier_api', path)
assert spec and spec.loader
api = importlib.util.module_from_spec(spec)
spec.loader.exec_module(api)

VERSION = 'test-version'
GOOD = {'label': 'archive', 'probabilities': {'respond': 0.02, 'archive': 0.96, 'mark-read': 0.02}, 'model_version': VERSION, 'device': 'cuda:0'}
ENV = {'GPU_CLASSIFIER_ADDRESS': '100.100.100.100', 'GPU_CLASSIFIER_HOSTNAME': 'example.tailnet.ts.net'}  # e.g. synthetic tailnet

class Response:
    status = 200
    def __init__(self, body): self.body = json.dumps(body).encode()
    def read(self, n): return self.body[:n]

class Connection:
    body = GOOD
    status = 200
    def __init__(self, host, address, port, timeout):
        assert host == ENV['GPU_CLASSIFIER_HOSTNAME'] and address == ENV['GPU_CLASSIFIER_ADDRESS']
        assert port == 8443 and timeout == 3.0
    def request(self, method, path, body, headers):
        assert method == 'POST' and path == '/predict' and headers['Content-Type'] == 'application/json'
        assert json.loads(body)['subject'] == 'synthetic'
    def getresponse(self):
        response = Response(self.body); response.status = self.status; return response
    def close(self): pass

class ReadinessTests(unittest.TestCase):
    def test_readiness_tracks_loaded_classifier(self):
        client = TestClient(api.app)
        with patch.dict(api.STATE, {}, clear=True):
            response = client.get('/readyz')
            self.assertEqual((response.status_code, response.json()), (503, {'ok': False}))
            self.assertEqual(client.get('/healthz').status_code, 200)

            api.STATE['clf'] = object()
            response = client.get('/readyz')
            self.assertEqual((response.status_code, response.json()), (200, {'ok': True}))

class GPUProxyTests(unittest.TestCase):
    def setUp(self):
        api.STATE.clear()
        api.STATE.update({'clf': object(), 'neural': {'version': VERSION}})
        self.email = api.EmailIn(**{'from': 'fake@example.com', 'subject': 'synthetic', 'snippet': 'hello'})
        Connection.body = GOOD.copy(); Connection.status = 200

    def test_missing_config_uses_cpu(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(api, 'neural_predict', return_value=('respond', {'respond': 1.0})), patch.object(api, 'DirectHTTPSConnection') as conn:
            result = api.predict(self.email)
        self.assertEqual(result.inference_device, 'cpu'); conn.assert_not_called()

    def test_valid_gpu_reply_bypasses_cpu(self):
        with patch.dict(os.environ, ENV, clear=True), patch.object(api, 'DirectHTTPSConnection', Connection), patch.object(api, 'neural_predict') as cpu:
            result = api.predict(self.email)
        self.assertEqual((result.label, result.inference_device), ('archive', 'cuda:0')); cpu.assert_not_called()

    def test_wrong_version_device_or_bad_probabilities_falls_back(self):
        for modification in ({'model_version': 'other'}, {'device': 'cpu'}, {'label': 'bogus'}, {'probabilities': {'respond': float('nan'), 'archive': 0.5, 'mark-read': 0.5}}, {'probabilities': {'respond': 0.1, 'archive': 0.2, 'mark-read': 0.3}}):
            with self.subTest(modification=modification):
                Connection.body = dict(GOOD, **modification)
                with patch.dict(os.environ, ENV, clear=True), patch.object(api, 'DirectHTTPSConnection', Connection), patch.object(api, 'neural_predict', return_value=('respond', {'respond': 1.0})) as cpu:
                    result = api.predict(self.email)
                self.assertEqual(result.inference_device, 'cpu'); cpu.assert_called_once()

    def test_invalid_address_or_hostname_never_connects(self):
        for env in (dict(ENV, GPU_CLASSIFIER_ADDRESS='192.168.1.1'), dict(ENV, GPU_CLASSIFIER_HOSTNAME='example.com')):
            with self.subTest(env=env), patch.dict(os.environ, env, clear=True), patch.object(api, 'DirectHTTPSConnection') as conn, patch.object(api, 'neural_predict', return_value=('respond', {'respond': 1.0})):
                self.assertEqual(api.predict(self.email).inference_device, 'cpu'); conn.assert_not_called()

    def test_direct_connection_pins_ip_and_certificate_hostname(self):
        from unittest.mock import Mock
        raw = Mock(); wrapped = Mock(); context = Mock(); context.wrap_socket.return_value = wrapped
        with patch.object(api.ssl, 'create_default_context', return_value=context), patch.object(api.socket, 'create_connection', return_value=raw) as connect:
            conn = api.DirectHTTPSConnection(ENV['GPU_CLASSIFIER_HOSTNAME'], ENV['GPU_CLASSIFIER_ADDRESS'], 8443, 3.0)
            conn.connect()
        connect.assert_called_once_with((ENV['GPU_CLASSIFIER_ADDRESS'], 8443), 3.0)
        context.wrap_socket.assert_called_once_with(raw, server_hostname=ENV['GPU_CLASSIFIER_HOSTNAME'])
        self.assertIs(conn.sock, wrapped)

    def test_http_failure_and_timeout_fall_back(self):
        Connection.status = 503
        with patch.dict(os.environ, ENV, clear=True), patch.object(api, 'DirectHTTPSConnection', Connection), patch.object(api, 'neural_predict', return_value=('respond', {'respond': 1.0})):
            self.assertEqual(api.predict(self.email).inference_device, 'cpu')
        with patch.dict(os.environ, ENV, clear=True), patch.object(api, 'DirectHTTPSConnection', side_effect=TimeoutError), patch.object(api, 'neural_predict', return_value=('respond', {'respond': 1.0})):
            self.assertEqual(api.predict(self.email).inference_device, 'cpu')

if __name__ == '__main__': unittest.main()
