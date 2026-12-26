# motor-exemplo-dm — Configuração de Produção de um Motor Apache KIE DMN (Portal-First)

Este repositório segue exatamente a arquitetura real da **Plataforma Interna de Decisão** com o **Portal em produção**:

- **Portal + MongoDB (PRD)** são a única fonte de verdade do **modelo DMN (DRD, FEEL, DMNDI), cenários de regressão (`US-020`), modelos ML PMML/ONNX (`US-028`), versões, aprovação 4-olhos e promoções**.
- **Este repositório** serve exclusivamente para **provisionar, conectar, dimensionar e escalar o pod do motor** (`kie-engine-runtime`) no Kubernetes (**Azure AKS** ou **AWS EKS**) via ArgoCD ou Flux v2.

> Não há `engine.yaml`, `rules/*.dmn`, `scenarios/` nem código Java aqui de propósito: eles duplicariam o que já vive no banco do Portal.

## Arquitetura real de conexões

```mermaid
flowchart LR
    Portal["Portal + Control Plane (PRD)\n(Modelo DMN, Cenários, ML PMML/ONNX, 4-olhos)"]
    Kafka["Kafka\n(kie.rules.published / heartbeat / experiments / audit / async)"]
    Vault["Azure Key Vault / AWS Secrets Manager\n(APP_AUDIT_MASKING_SALT + SASL/TLS)"]
    Repo["Este Repo\n(deploy/values-*.yaml)"]
    GitOps["ArgoCD / Flux v2\n+ Helm Chart central"]
    Pod["Pod: motor-credito-dmn-exemplo-kie-runtime:8081\n(kie-engine-runtime)"]
    GW["decision-gateway\n(GATEWAY_K8S_DNS_ENABLED=true)"]

    Repo -->|"Pull contínuo"| GitOps --> Pod
    Vault -->|"Secret K8s"| Pod
    Pod -->|"1. Bootstrap HTTP inicial"| Portal
    Portal -->|"2. Hot-reload / políticas"| Kafka
    Kafka <-->|"Consume / publica eventos"| Pod
    GW -->|"DNS automático: <engineKey>-kie-runtime:8081"| Pod
```

## Estrutura do repositório (7 arquivos)

```text
.
├── .gitignore
├── README.md
├── deploy/
│   ├── values-dev.yaml     # DEV (1 réplica, readiness.requireSnapshot: false)
│   ├── values-hml.yaml     # HML (2 réplicas, HPA/PDB, tag imutável)
│   └── values-prod.yaml    # PRD (3..10 réplicas, DoNotSchedule, HPA, PDB, ServiceMonitor, Secret)
├── scripts/
│   └── validate-values.mjs # Valida conexões, tópicos KIE reais, segurança e guardrails PRD (RN-018)
└── .github/workflows/
    └── validar-config-motor.yml
```

## Checklist de valores para alterar (`[ALTERAR]`) antes de subir em PRD real

| Campo em `deploy/values-*.yaml` | Valor de exemplo no repo | O que colocar em produção |
| :--- | :--- | :--- |
| `engineKey` | `motor-credito-dmn-exemplo` | Exatamente a `engineKey` cadastrada no **Portal** |
| `tenantId` | `default` | `tenantId` dono do motor no Portal (`APP_RUNTIME_TENANT_ID`) |
| `image.repository` | `registry.sua-empresa.com/plataforma-decisao/kie-engine-runtime` | Endereço real no **Azure ACR**, **AWS ECR** ou **GHCR** |
| `image.tag` | `"0.1.0"` | Tag imutável da release oficial da imagem `kie-engine-runtime` |
| `controlPlane.url` | `http://control-plane.plataforma-decisao-prod.svc.cluster.local:8080` | URL/DNS interno real do **Control Plane** em cada ambiente |
| `kafka.bootstrapServers` | `kafka-prod.sua-empresa.internal:9092` | Endereço real dos brokers Kafka (MSK / Strimzi / Event Hubs / Confluent) |
| `envFromSecrets` | `["motor-credito-dmn-exemplo-secrets"]` | Nome da Secret sincronizada (mínimo: `APP_AUDIT_MASKING_SALT` e credenciais SASL/TLS do Kafka) |
| `serviceAccount.annotations` | *(comentado)* | `azure.workload.identity/client-id` (AKS) ou `eks.amazonaws.com/role-arn` (EKS) |
| `connectors.allowedHosts` | `""` | Allowlist anti-SSRF caso o motor use conectores externos (ex.: `api.bureau.sua-empresa.com`) |

> Os nomes dos **tópicos Kafka** em `kafka.topics` (`kie.rules.published.v1`, `kie.rules.published.v1-dlt`, `runtime.heartbeat.v1`, etc.) e o `consumerGroupPrefix` já refletem os valores padrão reais do `kie-engine-runtime` da plataforma — só altere se o seu ambiente usar prefixos diferentes.

## Como colocar o motor DMN no ar em 3 passos

1. **No Portal (PRD):** cadastre o motor DMN com a mesma `engineKey`, edite/importe o modelo `.dmn`, vincule modelos PMML/ONNX se necessário (`US-028`), crie os cenários de regressão e publique a `v1`.
2. **Neste repo:** substitua os campos `[ALTERAR]` em `deploy/values-{dev,hml,prod}.yaml`, rode `node scripts/validate-values.mjs`, ative `STRICT_PROD_ENDPOINTS: "true"` no workflow e abra Pull Request.
3. **Deploy automático:** após o merge em `main`, o ArgoCD/Flux aplica o Helm Chart central da plataforma com o `values-*.yaml` deste repo. O pod sobe, busca o snapshot DMN `v1` no Control Plane, fica `Ready` e passa a ser alcançado pelo `decision-gateway` em `motor-credito-dmn-exemplo-kie-runtime:8081`.

> **Para motor Nativo (Tabela de Decisão):** veja o repositório irmão [Asabiel/motor-exemplo](https://github.com/Asabiel/motor-exemplo).
