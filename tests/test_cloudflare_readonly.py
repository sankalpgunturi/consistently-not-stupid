import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_public_build_marks_the_shared_dashboard_read_only():
    subprocess.run(['python3', str(ROOT / 'cloudflare/build.py')], check=True, cwd=ROOT)
    html = (ROOT / 'cloudflare/public/index.html').read_text()
    script = (ROOT / 'cloudflare/public/static/app.js').read_text()
    local = (ROOT / 'src/cst/dashboard/index.html').read_text()
    assert 'window.CST_REMOTE = true' in html
    assert 'window.CST_READ_ONLY = true' in html
    assert 'read-only' in html
    assert 'id="pause"' in local and 'id="live"' in local
    assert 'CST_READ_ONLY' not in local
    assert 'if (readOnly()) return' in script


def test_public_worker_source_does_not_publish_a_control_token():
    source = (ROOT / 'cloudflare/worker.js').read_text()
    assert 'csrf: this.csrf' not in source
    assert 'This dashboard is read-only.' in source
    assert "url.pathname === '/api/state' && request.method === 'GET'" in source
    assert '/internal/snapshot' in source
    assert 'PUBLISH_TOKEN' in source


def test_public_worker_read_only_contract():
    result = subprocess.run(
        ['node', '--test', str(ROOT / 'tests/cloudflare_worker.test.mjs')],
        cwd=ROOT, capture_output=True, text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
