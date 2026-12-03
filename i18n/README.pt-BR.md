# Kitsune Router

**Your models. Your routes.**

Gateway de IA local-first e neutro entre provedores, mantido e patrocinado pela [ByKitsune](https://bykitsune.com). Você escolhe modelos, contas e ordem de fallback. Não exige conta ByKitsune nem compra de API hospedada. As requisições ainda chegam aos provedores configurados; local-first não significa inferência offline.

[English](../README.md) · [Repositório](https://github.com/ByKitsune/kitsune-router) · [Mudanças](../CHANGELOG.md) · [Migração](../docs/MIGRATION.md)

## Provedor oficial ByKitsune

ByKitsune aparece em destaque como provedor oficial principal. Em **Providers**, selecione **Connect ByKitsune**, adicione uma chave do [painel de chaves ByKitsune](https://bykitsune.com/dashboard?tab=keys) e escolha **Fetch Models**. A base da API é `https://api.bykitsune.com/v1`, com autenticação Bearer; use as rotas `bykitsune/<model-id>` do catálogo obtido. Você continua escolhendo as contas e a ordem do roteamento.

Esta integração se refere ao código-fonte atual.

## Publicação e instalação

**Kitsune Router 1.1.0**. Antes de instalar, confira a tag da versão, o pacote npm e a tag da imagem. [GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [ghcr.io/bykitsune/kitsune-router:1.1.0](https://github.com/orgs/ByKitsune/packages/container/package/kitsune-router)

### Histórico de novembro de 2026

**A versão 1.0.8 foi publicada no npm, GitHub Release e GHCR canônico.** O [registro de publicação](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) contém integridade, proveniência e testes bem-sucedidos de instalação/runtime do pacote público. A publicação e o runtime GHCR foram verificados com autenticação; o grant de pull anônimo retornou HTTP 401 sem comprovar a configuração de visibilidade.

Esta correção mantém as dependências de runtime SQLite/tray. No npm 11.17, revise o lifecycle exato da CLI conforme o [guia de instalação](../docs/INSTALLATION.md#npm-1117-script-review); a aprovação única vale apenas para a instalação global dessa versão.

**Histórico da 1.0.7:** npm, GHCR e GitHub Release foram publicados a partir de `b7f77d07`, mas as instalações sequenciais de SQLite/tray com `--no-save` removem dependências uma da outra. A inicialização offline observada não chegou a health em 30 segundos durante o reparo do runtime; não foi demonstrada falha definitiva do banco. O tag e os artefatos permanecem imutáveis; consulte o registro acima.

**Histórico de distribuição da versão 1.0.2 (leituras daquela data):**

**Contêiner 1.0.2 publicado em privado; acesso anônimo pendente; npm bloqueado.** Fonte imutável `65c8b97d`: 9.041 aprovados, 100 ignorados, zero falhas. Recovery `40485038668` publicou GHCR `1.0.2`/`latest`; leitura autenticada digest/proveniência/SPDX e smoke independente da imagem publicada passaram. Pacote ainda **private** na última leitura: proprietário selecionou Public, não confirmou, grants anônimos HTTP 401. npm segue E403/leitura pública HTTP 404; troca do token pelo usuário não confirmada. Comandos npm somente após publicação npm verificada; use fontes ou acesso privado autorizado ao contêiner. Sem GitHub Release ou deploy em produção. [Evidências 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md) · [Docker](../DOCKER.md).

Os tags ficam imutáveis: `v1.0.1` em `74583402` passou SSH/CI, mas a verificação GHCR falhou antes de login/push, sem imagem canônica. npm publish falhou por causa ainda desconhecida; leitura pública HTTP 404 em 2026-10-27, sem GitHub Release. `v1.0.0` em `390a6567` não publicou npm/GHCR após falha no teste de migração. [Tentativa 1.0.1](../releases/RELEASE_NOTES_v1.0.1.md) · [Candidata 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md). O relógio de teste e os diagnósticos npm não mudam a ordem nem a política fail-closed em produção. Contagens antigas não verificam 1.0.2; histórico 0.x preservado.

### Instalação

Requer **Node.js >=22.19.0**. Somente após a publicação:

```bash
npm install -g @bykitsune/router@1.1.0
kitsune-router
# Ou: npx @bykitsune/router@1.1.0
```

Pelo repositório canônico confirmado ou checkout existente, na raiz sem subdiretório `app/`:

Somente em instalação **nova**, gere o segredo uma vez no `kitsune-router.source.env` privado (shell POSIX/Bun). `next dev` não executa o gerador do launcher; sem `JWT_SECRET` aleatório com pelo menos 32 caracteres o login falha. Na migração preserve `JWT_SECRET`, `API_KEY_SECRET`, `MACHINE_ID_SALT` efetivos e `DATA_DIR` absoluto. Revise o arquivo, substitua valores de exemplo apenas em instalação nova e nunca publique/commite `kitsune-router.source.env`.

Use Bun para desenvolvimento e produção a partir do código-fonte. [Instalação com Bun](../docs/INSTALLATION.md#source-checkout)

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Keep runtime secrets outside the checkout and standalone build.
kitsune_env="$(dirname "$PWD")/kitsune-router.source.env"
bun - "$kitsune_env" "$PWD/.data" <<'BUN'
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const values = {
  JWT_SECRET: randomBytes(32).toString("hex"),
  API_KEY_SECRET: randomBytes(32).toString("hex"),
  MACHINE_ID_SALT: randomBytes(32).toString("hex"),
  INITIAL_PASSWORD: randomBytes(24).toString("hex"),
  DATA_DIR: process.argv[3],
};
try {
  writeFileSync(process.argv[2], Object.entries(values).map(([key, value]) =>
    `${key}=${JSON.stringify(value)}`).join("\n") + "\n", { flag: "wx", mode: 0o600 });
} catch (error) {
  if (error.code !== "EEXIST") throw error; // Preserve an existing installation.
}
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

Defina um `INITIAL_PASSWORD` forte antes de expor o serviço. Abra `http://localhost:20128/dashboard`, conecte um provedor autorizado e crie/copie uma chave do gateway. Base do cliente: `http://localhost:20128/v1`. Escolha um modelo realmente listado; `/api/health` não comprova acesso ao provedor.

## Integração

O executável é **`kitsune-router`**; o identificador de provedor é **`kitsunerouter`**. Codex usa `~/.codex/config.toml`:

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://localhost:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

Crie o combo de exemplo `my-route` primeiro. A variável contém uma chave emitida, não cria uma. Claude Code usa `ANTHROPIC_BASE_URL=http://localhost:20128` e acrescenta `/v1/messages`. Revise presets preservando outras configurações. [Exemplos completos](../docs/INTEGRATIONS.md).

## Migração e segurança

Pare o gateway anterior e auxiliares e faça backup de **todo** o diretório privado. A inicialização pode migrar `~/.zenrouter` ou `~/.9router` para `~/.kitsune-router` (equivalentes em `%APPDATA%` no Windows), verificando snapshot SQLite consistente e arquivos copiados. Os originais permanecem; destinos existentes não são sobrescritos. `DATA_DIR` explícito é autoritativo e não muda de lugar.

Preserve `db/data.sqlite`, `secrets.json`, `machine-id`, `auth/` e `mitm/`. Não altere sais criptográficos nem raízes de certificados confiáveis apenas pelo nome. Nem toda credencial tem garantia de criptografia em repouso. Variáveis novas: `KITSUNE_ROUTER_*`; cabeçalhos: `x-kitsune-router-*`; provedor: `kitsunerouter`. `/v1/*` e porta 20128 continuam iguais; aliases antigos não são exigidos.

Docker mantém volume/montagem no `DATA_DIR` efetivo: `/app/data` padrão ou caminho absoluto personalizado suportado; apenas linux/amd64. Em Linux restrito, pare/faça backup e mantenha o estado com `DATA_DIR` explícito sem mover, ou peça revisão privilegiada; não ignore permissões. Verifique a imagem; espelho opcional. [Instalação](../docs/INSTALLATION.md) · [Docker](../DOCKER.md) · [Operação](../docs/OPERATIONS.md).

Compressão depende da carga: não há economia fixa, cota ilimitada ou disponibilidade garantida. Estimativas não são faturas; preço desconhecido não é zero. Permissões, regiões e termos dos provedores continuam válidos. Não há serviço Kitsune hospedado padrão; a sincronização antiga foi removida. Testes de fonte/artefatos locais não comprovam publicação. [Evidências 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md).

## Créditos e licença

Agradecemos aos autores e colaboradores de ZenRouter/9Router, incluindo Joy, e a [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman) e [Ponytail](https://github.com/DietrichGebert/ponytail). Avisos de copyright e procedência histórica são preservados. MIT: [LICENSE](../LICENSE).
