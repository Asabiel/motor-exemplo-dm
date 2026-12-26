import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const cpUrl = (process.env.CONTROL_PLANE_URL || '').replace(/\/$/, '');
const configId = process.env.GITOPS_CONFIG_ID || '';
const secret = process.env.GITOPS_WEBHOOK_SECRET || '';
const commitSha = process.env.GITHUB_SHA || `local-${Date.now()}`;
const branch = process.env.GITHUB_REF_NAME || 'main';
const actor = process.env.GITHUB_ACTOR || 'github-actions';

if (!cpUrl || !configId || !secret) {
  console.error('Defina CONTROL_PLANE_URL, GITOPS_CONFIG_ID e GITOPS_WEBHOOK_SECRET.');
  process.exit(1);
}

const engineYaml = readFileSync(join(process.cwd(), 'engine.yaml'), 'utf-8');
const keyMatch = engineYaml.match(/^engineKey:\s*["']?([^"'\r\n#]+?)["']?\s*(?:#.*)?$/m);
const typeMatch = engineYaml.match(/^engineType:\s*["']?([^"'\r\n#]+?)["']?\s*(?:#.*)?$/m);
if (!keyMatch || !typeMatch) {
  console.error('Não foi possível extrair engineKey/engineType de engine.yaml.');
  process.exit(1);
}

const engineKey = keyMatch[1].trim();
const engineType = typeMatch[1].trim();
const artifactPath = engineType === 'APACHE_KIE_DMN'
  ? `rules/${engineKey}.dmn`
  : `rules/${engineKey}.json`;
const content = readFileSync(join(process.cwd(), artifactPath), 'utf-8');

const payload = JSON.stringify({
  commitSha,
  branch,
  actor,
  files: [{ path: artifactPath, content }],
});

const signature = `sha256=${createHmac('sha256', secret).update(payload, 'utf-8').digest('hex')}`;
const url = `${cpUrl}/api/v1/gitops/webhooks/${encodeURIComponent(configId)}`;

const resp = await fetch(url, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Hub-Signature-256': signature,
  },
  body: payload,
});

const body = await resp.text();
if (resp.status !== 202) {
  console.error(`Webhook GitOps retornou HTTP ${resp.status}: ${body}`);
  process.exit(1);
}

console.log(`✅ GitOps webhook aceito (HTTP 202): ${body}`);
