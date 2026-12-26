import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const FORBIDDEN_SECRET_PATTERNS = [
  /^\s*password\s*:/im,
  /^\s*maskingSalt\s*:/im,
  /SASL_JAAS_CONFIG/i,
  /BEGIN [A-Z ]*PRIVATE KEY/,
];
const FORBIDDEN_XXE_PATTERNS = [
  /<!DOCTYPE/i,
  /<!ENTITY/i,
  /\bSYSTEM\s+["']/i,
  /\bPUBLIC\s+["']/i,
];

const errors = [];
const assert = (cond, msg) => {
  if (!cond) errors.push(msg);
};

function readYamlScalar(text, key) {
  const match = text.match(new RegExp(`^${key}:\\s*["']?([^"'\\r\\n#]+?)["']?\\s*(?:#.*)?$`, 'm'));
  return match ? match[1].trim() : null;
}

function readYamlNestedScalar(text, section, key) {
  const blockMatch = text.match(new RegExp(`^${section}:\\s*\\r?\\n((?:(?:  |\\s*#).*\\r?\\n?)*)`, 'm'));
  if (!blockMatch) return null;
  const match = blockMatch[1].match(new RegExp(`^\\s+${key}:\\s*["']?([^"'\\r\\n#]+?)["']?\\s*(?:#.*)?$`, 'm'));
  return match ? match[1].trim() : null;
}

// 1. engine.yaml
const engineYamlPath = join(ROOT, 'engine.yaml');
assert(existsSync(engineYamlPath), 'Arquivo obrigatório ausente: engine.yaml');
if (errors.length > 0) finish();

const engineYaml = readFileSync(engineYamlPath, 'utf-8');
const engineKey = readYamlScalar(engineYaml, 'engineKey');
const engineType = readYamlScalar(engineYaml, 'engineType');
const tenantId = readYamlScalar(engineYaml, 'tenantId');
const modelNamespace = readYamlScalar(engineYaml, 'modelNamespace');
const modelName = readYamlScalar(engineYaml, 'modelName');

assert(engineKey && /^[a-z0-9][a-z0-9-]{2,62}$/.test(engineKey), `engineKey inválido em engine.yaml: ${engineKey}`);
assert(engineType === 'APACHE_KIE_DMN', `engineType deve ser APACHE_KIE_DMN neste repositório (encontrado: ${engineType})`);
assert(Boolean(tenantId), 'tenantId obrigatório em engine.yaml');
assert(Boolean(modelNamespace), 'modelNamespace obrigatório em engine.yaml');
assert(Boolean(modelName), 'modelName obrigatório em engine.yaml');

// 2. Modelo DMN (rules/<engineKey>.dmn) + proteção anti-XXE
const dmnPath = join(ROOT, 'rules', `${engineKey}.dmn`);
assert(existsSync(dmnPath), `Arquivo DMN ausente: rules/${engineKey}.dmn`);
if (existsSync(dmnPath)) {
  const xml = readFileSync(dmnPath, 'utf-8');
  assert(xml.trim().length > 0, `Arquivo DMN vazio: rules/${engineKey}.dmn`);

  for (const pat of FORBIDDEN_XXE_PATTERNS) {
    assert(!pat.test(xml), `Bloqueio anti-XXE em rules/${engineKey}.dmn: padrão proibido (${pat})`);
  }

  assert(/<(?:[A-Za-z0-9_-]+:)?definitions\b/.test(xml), 'DMN deve conter elemento <definitions>');
  assert(xml.includes('https://www.omg.org/spec/DMN/'), 'DMN deve declarar namespace OMG DMN');
  if (modelNamespace) {
    assert(xml.includes(`namespace="${modelNamespace}"`), `namespace do DMN deve coincidir com engine.yaml (${modelNamespace})`);
  }
  if (modelName) {
    assert(xml.includes(`name="${modelName}"`), `name do DMN deve coincidir com engine.yaml (${modelName})`);
  }
  assert(/<(?:[A-Za-z0-9_-]+:)?inputData\b/.test(xml), 'DMN deve declarar ao menos 1 <inputData>');
  assert(/<(?:[A-Za-z0-9_-]+:)?decision\b/.test(xml), 'DMN deve declarar ao menos 1 <decision>');
}

// 3. Cenários de regressão
const scenariosPath = join(ROOT, 'scenarios', 'regressao.json');
assert(existsSync(scenariosPath), 'Arquivo obrigatório ausente: scenarios/regressao.json');
if (existsSync(scenariosPath)) {
  try {
    const scenarios = JSON.parse(readFileSync(scenariosPath, 'utf-8'));
    assert(Array.isArray(scenarios) && scenarios.length > 0, 'scenarios/regressao.json deve ser um array não vazio');
    for (const sc of scenarios || []) {
      assert(typeof sc.name === 'string' && sc.name.trim().length > 0, 'Cenário sem name');
      assert(sc.input && typeof sc.input === 'object', `Cenário ${sc.name}: input obrigatório`);
      assert(sc.expectedOutput && typeof sc.expectedOutput === 'object', `Cenário ${sc.name}: expectedOutput obrigatório`);
    }
  } catch (err) {
    assert(false, `JSON inválido em scenarios/regressao.json: ${err.message}`);
  }
}

// 4. Values de ambiente (consumidos pelo Helm Chart central da plataforma)
for (const env of ['dev', 'hml', 'prod']) {
  const vf = join(ROOT, 'deploy', `values-${env}.yaml`);
  assert(existsSync(vf), `Arquivo de ambiente ausente: deploy/values-${env}.yaml`);
  if (!existsSync(vf)) continue;

  const content = readFileSync(vf, 'utf-8');
  const vKey = readYamlScalar(content, 'engineKey');
  const vType = readYamlScalar(content, 'engineType');
  const repo = readYamlNestedScalar(content, 'image', 'repository');
  const tag = readYamlNestedScalar(content, 'image', 'tag');
  const cpUrl = readYamlScalar(content, 'controlPlaneUrl');
  const kafka = readYamlScalar(content, 'kafkaBootstrapServers');

  assert(vKey === engineKey, `deploy/values-${env}.yaml: engineKey='${vKey}', esperado '${engineKey}'`);
  assert(vType === 'APACHE_KIE_DMN', `deploy/values-${env}.yaml: engineType='${vType}', esperado 'APACHE_KIE_DMN'`);
  assert(Boolean(repo) && repo.includes('kie-engine-runtime'), `deploy/values-${env}.yaml: image.repository deve apontar para kie-engine-runtime`);
  assert(Boolean(tag), `deploy/values-${env}.yaml: image.tag obrigatório`);
  assert(Boolean(cpUrl), `deploy/values-${env}.yaml: controlPlaneUrl obrigatório`);
  assert(Boolean(kafka), `deploy/values-${env}.yaml: kafkaBootstrapServers obrigatório`);

  for (const pat of FORBIDDEN_SECRET_PATTERNS) {
    assert(!pat.test(content), `deploy/values-${env}.yaml contém possível segredo literal (${pat})`);
  }

  if (env === 'prod') {
    assert(tag && tag.toLowerCase() !== 'latest', 'deploy/values-prod.yaml: proibido usar image.tag "latest" em produção (use tag imutável)');
    assert(readYamlScalar(content, 'readinessRequireSnapshot') === 'true', 'deploy/values-prod.yaml: readinessRequireSnapshot deve ser true');
    assert(readYamlNestedScalar(content, 'topologySpread', 'whenUnsatisfiable') === 'DoNotSchedule', 'deploy/values-prod.yaml: topologySpread.whenUnsatisfiable deve ser DoNotSchedule');
    assert(readYamlNestedScalar(content, 'hpa', 'enabled') === 'true', 'deploy/values-prod.yaml: hpa.enabled deve ser true');
    assert(readYamlNestedScalar(content, 'pdb', 'enabled') === 'true', 'deploy/values-prod.yaml: pdb.enabled deve ser true');
  }
}

finish();

function finish() {
  if (errors.length > 0) {
    console.error('❌ Falhas na validação do motor DMN:');
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`✅ Motor DMN '${engineKey}' (${engineType}, tenant='${tenantId}') validado com sucesso.`);
  console.log(`   modelName:      ${modelName}`);
  console.log(`   modelNamespace: ${modelNamespace}`);
  console.log('   anti-XXE, values (dev/hml/prod) e guardrails de produção/segurança OK.');
}
