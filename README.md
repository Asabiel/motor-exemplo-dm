# motor-exemplo-dm — Repositório de Produção de um Motor Apache KIE DMN (GitOps)

Exemplo enxuto do que **realmente deve existir** no repositório de produção de um motor **Apache KIE DMN (`APACHE_KIE_DMN`)** na **Plataforma Interna de Decisão** (**Azure AKS** ou **AWS EKS**): apenas o contrato DMN, o arquivo `.dmn` com DRD visual, os cenários de regressão, os `values` por ambiente e a esteira CI/CD — **zero código Java e zero duplicação de infraestrutura**.

- **Motor de exemplo:** `motor-credito-dmn-exemplo` (`APACHE_KIE_DMN`, `tenantId: default`)
- **Modelo DRD:** `MotorCreditoDmnExemploDRD` (`PontuacaoPerfil` + `BonusRelacionamento` → `DecisaoCreditoFinal`)
- **Descoberta automática:** o Helm Chart central da plataforma publica o `Service` `<engineKey>-kie-runtime` (`motor-credito-dmn-exemplo-kie-runtime:8081`), descoberto automaticamente pelo `decision-gateway` (`GATEWAY_K8S_DNS_ENABLED=true`).
- **Suporte opcional a ML (`US-028`):** motores `APACHE_KIE_DMN` aceitam modelos **PMML e ONNX** vinculados via Control Plane.

## Separação de responsabilidades

| Fica **neste repositório** (time dono do motor) | Fica no **repositório da plataforma / cluster** (Platform Engineering) |
| :--- | :--- |
| `engine.yaml` (identidade, namespace/nome DMN, políticas) | Helm Chart central `oci://<registry>/charts/decision-engine-runtime` |
| `rules/<engineKey>.dmn` (DRD + FEEL + DMNDI) | ArgoCD (`Application` / `ApplicationSet`) ou Flux v2 (`GitRepository` / `HelmRelease`) |
| `scenarios/regressao.json` (`US-020`) | Imagem base `kie-engine-runtime` (Java 25, Spring Boot, KIE DMN, CVEs) |
| `deploy/values-{dev,hml,prod}.yaml` | Azure Key Vault CSI / AWS External Secrets Operator + IAM/Workload Identity |
| Esteira CI (anti-XXE, XML, guardrails) + webhook GitOps (`US-030`) | `docker-compose` / tooling de ambiente local |

## Fluxo de produção

```mermaid
flowchart LR
    Dev["Time / PR no GitHub"] --> CI["GitHub Actions\n(anti-XXE, XML DMN, cenários e guardrails prod)"]
    CI -->|"Merge em main"| CP["Control Plane\nWebhook GitOps HMAC (US-030)\n→ Draft DMN / ChangeRequest"]
    Repo["GitHub Repo\n(Asabiel/motor-exemplo-dm)"] -->|"Pull contínuo"| GitOps["ArgoCD ou Flux v2\n(no AKS / EKS)"]
    Chart["Helm Chart Central (OCI)\ndecision-engine-runtime"] --> GitOps
    GitOps --> K8s["Pod Kubernetes\nmotor-credito-dmn-exemplo-kie-runtime:8081"]
    CP -->|"Kafka hot-reload"| K8s
    GW["decision-gateway"] -->|"DNS automático"| K8s
```

## Estrutura do repositório (11 arquivos)

```text
.
├── .gitignore
├── README.md
├── engine.yaml                           # Metadados DMN, tenant e políticas (4-olhos, auditoria LGPD, drift)
├── rules/
│   └── motor-credito-dmn-exemplo.dmn     # Modelo DMN 1.5 (COLLECT SUM + FEEL + DMNDI visual)
├── scenarios/
│   └── regressao.json                    # 4 cenários de regressão (VIP, APROVADO, REVISAO, NEGADO)
├── deploy/
│   ├── values-dev.yaml                   # Overrides DEV
│   ├── values-hml.yaml                   # Overrides HML
│   └── values-prod.yaml                  # Overrides PRD (tag imutável, DoNotSchedule, HPA, PDB, ServiceMonitor)
├── scripts/
│   ├── validate-engine.mjs               # Validação DMN, anti-XXE, cenários, segurança e guardrails prod
│   └── sync-gitops-webhook.mjs           # Envio assinado HMAC-SHA256 ao Control Plane (US-030)
└── .github/workflows/
    └── motor-gitops-ci.yml               # Esteira CI (Node + parse XML) + sync GitOps
```

## Como criar um novo motor DMN a partir deste template

1. Ative **Settings → Template repository** neste repositório no GitHub.
2. No novo repositório gerado, atualize `engineKey`, `modelNamespace` e `modelName` em `engine.yaml`, renomeie `rules/motor-credito-dmn-exemplo.dmn` para `rules/<novo-engine-key>.dmn` e ajuste `deploy/values-{dev,hml,prod}.yaml`.
3. Valide localmente:
   ```bash
   node scripts/validate-engine.mjs
   ```
4. Abra o PR e faça merge em `main`.

> **Para motor Nativo (Tabela de Decisão JSON):** veja o repositório irmão [Asabiel/motor-exemplo](https://github.com/Asabiel/motor-exemplo).

## Conectando ao Control Plane (Webhook GitOps — `US-030`)

1. Cadastre a integração GitOps do tenant no Control Plane:
   ```bash
   curl -X PUT "$CONTROL_PLANE_URL/api/v1/gitops/configs/default" \
     -H "Content-Type: application/json" \
     -d '{
       "repositoryUrl": "https://github.com/Asabiel/motor-exemplo-dm.git",
       "branch": "main",
       "pathPrefix": "rules/",
       "webhookSecretEnvVarName": "GITOPS_WEBHOOK_SECRET_MOTOR_DMN_EXEMPLO",
       "autoCreateChangeRequest": true,
       "enabled": true
     }'
   ```
2. Configure no GitHub (**Settings → Secrets and variables → Actions**):
   - **Variables:** `CONTROL_PLANE_URL`, `GITOPS_CONFIG_ID`
   - **Secrets:** `GITOPS_WEBHOOK_SECRET`

> Enquanto essas chaves não estiverem definidas, o job `sync-control-plane-gitops` conclui com aviso amigável no *Step Summary* sem falhar a esteira.

## Onboarding no cluster pelo time de Plataforma (AKS / EKS)

O time dono do motor não precisa de `kubeconfig` nem acesso ao cluster. O repositório de infraestrutura da plataforma aponta ArgoCD ou Flux v2 para este repositório combinando com o Helm Chart central OCI:

- **Azure AKS (Flux v2):** `GitRepository` apontando para `https://github.com/Asabiel/motor-exemplo-dm.git` + `HelmRelease` referenciando o chart OCI no ACR e `deploy/values-prod.yaml`. Segredos via **Azure Key Vault CSI** e identidade via **Workload Identity** (`serviceAccount.annotations`).
- **AWS EKS (ArgoCD):** `ApplicationSet` (SCM Provider filtrando repos `motor-*` com `deploy/values-prod.yaml`) combinando o chart OCI no ECR e `deploy/values-prod.yaml`. Segredos via **External Secrets Operator + AWS Secrets Manager** e identidade via **EKS Pod Identity / IRSA**.
