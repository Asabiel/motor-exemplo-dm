import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const EXPECTED_TYPE = 'APACHE_KIE_DMN';
const EXPECTED_IMAGE_NAME = 'kie-engine-runtime';
const REQUIRED_TOPICS = ['kieRulesPublished', 'runtimeHeartbeat', 'decisionsAudit'];
const FORBIDDEN_SECRET_PATTERNS = [
  /^\s*password\s*:/im,
  /^\s*maskingSalt\s*:/im,
  /SASL_JAAS_CONFIG/i,
  /BEGIN [A-Z ]*PRIVATE KEY/,
];
const PLACEHOLDER_PATTERN = /sua-empresa\.(com|internal)|<CLIENT_ID>|<ACCOUNT_ID>|<registro>/i;

const strictEndpoints = process.env.STRICT_PROD_ENDPOINTS === 'true';
const errors = [];
const warnings = [];
const assert = (cond, msg) => {
  if (!cond) errors.push(msg);
};

function readTopScalar(text, key) {
  const m = text.match(new RegExp(`^${key}:\\s*["']?([^"'\\r\\n#]+?)["']?\\s*(?:#.*)?$`, 'm'));
  return m ? m[1].trim() : null;
}

function getSection(text, section) {
  const m = text.match(new RegExp(`^${section}:\\s*\\r?\\n((?:(?:  |\\s*#).*\\r?\\n?)*)`, 'm'));
  return m ? m[1] : '';
}

function readNestedScalar(text, section, key) {
  const block = getSection(text, section);
  if (!block) return null;
  const m = block.match(new RegExp(`^  ${key}:\\s*["']?([^"'\\r\\n#]*?)["']?\\s*(?:#.*)?$`, 'm'));
  return m ? m[1].trim() : null;
}

function readTopic(text, topicKey) {
  const m = text.match(new RegExp(`^\\s{4}${topicKey}:\\s*["']?([^"'\\r\\n#]+?)["']?\\s*(?:#.*)?$`, 'm'));
  return m ? m[1].trim() : null;
}

function readListItems(text, section) {
  const block = getSection(text, section);
  if (!block) return [];
  const items = [];
  for (const m of block.matchAll(/^\s+-\s*["']?([^"'\r\n#]+?)["']?\s*(?:#.*)?$/gm)) {
    items.push(m[1].trim());
  }
  return items;
}

let refEngineKey = null;
let refTenantId = null;

for (const env of ['dev', 'hml', 'prod']) {
  const relPath = `deploy/values-${env}.yaml`;
  const fullPath = join(ROOT, 'deploy', `values-${env}.yaml`);
  assert(existsSync(fullPath), `Arquivo obrigatório ausente: ${relPath}`);
  if (!existsSync(fullPath)) continue;

  const content = readFileSync(fullPath, 'utf-8');
  const engineKey = readTopScalar(content, 'engineKey');
  const engineType = readTopScalar(content, 'engineType');
  const tenantId = readTopScalar(content, 'tenantId');
  const repo = readNestedScalar(content, 'image', 'repository');
  const tag = readNestedScalar(content, 'image', 'tag');
  const cpUrl = readNestedScalar(content, 'controlPlane', 'url');
  const kafkaBrokers = readNestedScalar(content, 'kafka', 'bootstrapServers');
  const allowHttpLocal = readNestedScalar(content, 'connectors', 'allowHttpLocal');
  const requireSnapshot = readNestedScalar(content, 'readiness', 'requireSnapshot');
  const spread = readNestedScalar(content, 'topologySpread', 'whenUnsatisfiable');
  const hpaEnabled = readNestedScalar(content, 'hpa', 'enabled');
  const pdbEnabled = readNestedScalar(content, 'pdb', 'enabled');
  const secrets = readListItems(content, 'envFromSecrets');

  assert(engineKey && /^[a-z0-9][a-z0-9-]{2,62}$/.test(engineKey), `${relPath}: engineKey inválido (${engineKey})`);
  assert(engineType === EXPECTED_TYPE, `${relPath}: engineType deve ser ${EXPECTED_TYPE} (encontrado: ${engineType})`);
  assert(Boolean(tenantId), `${relPath}: tenantId obrigatório`);

  if (!refEngineKey) refEngineKey = engineKey;
  else assert(engineKey === refEngineKey, `${relPath}: engineKey='${engineKey}' diverge de '${refEngineKey}'`);
  if (!refTenantId) refTenantId = tenantId;
  else assert(tenantId === refTenantId, `${relPath}: tenantId='${tenantId}' diverge de '${refTenantId}'`);

  assert(Boolean(repo) && repo.includes(EXPECTED_IMAGE_NAME), `${relPath}: image.repository deve apontar para ${EXPECTED_IMAGE_NAME}`);
  assert(Boolean(tag), `${relPath}: image.tag obrigatório`);
  assert(Boolean(cpUrl) && /^https?:\/\//.test(cpUrl), `${relPath}: controlPlane.url deve começar com http:// ou https://`);
  assert(Boolean(kafkaBrokers), `${relPath}: kafka.bootstrapServers obrigatório`);

  for (const t of REQUIRED_TOPICS) {
    assert(Boolean(readTopic(content, t)), `${relPath}: kafka.topics.${t} obrigatório`);
  }

  for (const pat of FORBIDDEN_SECRET_PATTERNS) {
    assert(!pat.test(content), `${relPath}: possível segredo literal detectado (${pat})`);
  }

  if (env === 'prod') {
    assert(tag && tag.toLowerCase() !== 'latest', `${relPath}: proibido image.tag "latest" em PRD (use tag imutável)`);
    assert(requireSnapshot === 'true', `${relPath}: readiness.requireSnapshot deve ser true em PRD (RN-018)`);
    assert(allowHttpLocal === 'false', `${relPath}: connectors.allowHttpLocal deve ser false em PRD`);
    assert(spread === 'DoNotSchedule', `${relPath}: topologySpread.whenUnsatisfiable deve ser DoNotSchedule em PRD (RN-018)`);
    assert(hpaEnabled === 'true', `${relPath}: hpa.enabled deve ser true em PRD`);
    assert(pdbEnabled === 'true', `${relPath}: pdb.enabled deve ser true em PRD`);
    assert(secrets.length > 0, `${relPath}: envFromSecrets deve listar ao menos 1 Secret (ex.: APP_AUDIT_MASKING_SALT e Kafka SASL/TLS)`);
  }

  const activeLines = content.split(/\r?\n/).filter((l) => !l.trim().startsWith('#'));
  for (const line of activeLines) {
    const withoutComment = line.split('#')[0];
    if (PLACEHOLDER_PATTERN.test(withoutComment)) {
      const msg = `${relPath}: endereço/placeholder pendente de substituição -> ${withoutComment.trim()}`;
      if (strictEndpoints) errors.push(msg);
      else warnings.push(msg);
    }
  }
}

if (warnings.length > 0) {
  console.warn('⚠️  Endereços/placeholders que devem ser substituídos antes do deploy real:');
  for (const w of warnings) console.warn(`  - ${w}`);
}

if (errors.length > 0) {
  console.error('❌ Falhas na validação da configuração do motor DMN:');
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(`✅ Configuração do motor DMN '${refEngineKey}' (${EXPECTED_TYPE}, tenant='${refTenantId}') validada.`);
console.log(`   Service DNS esperado pelo decision-gateway: ${refEngineKey}-kie-runtime:8081`);
