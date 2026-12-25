# Kitsune Router

**Your models. Your routes.**

O Kitsune Router é um gateway local de IA mantido e patrocinado pela [ByKitsune](https://bykitsune.com). Você escolhe os provedores, os modelos, as contas e a ordem das alternativas em caso de falha. Não é preciso ter conta na ByKitsune nem contratar uma API hospedada. O gateway encaminha as requisições aos provedores configurados. Rodar o gateway na sua máquina não significa que a inferência funcione offline.

[English](../README.md) · [Repositório](https://github.com/ByKitsune/kitsune-router) · [Mudanças](../CHANGELOG.md) · [Migração](../docs/MIGRATION.md)

## Provedor oficial ByKitsune

A ByKitsune aparece em destaque no painel, mas o uso é opcional. Em **Providers → Connect ByKitsune**, adicione uma chave do [painel da ByKitsune](https://bykitsune.com/dashboard?tab=keys) e escolha **Fetch Models**. Use as rotas `bykitsune/<model-id>` do catálogo disponível para essa chave. A API do provedor (`https://api.bykitsune.com/v1`, autenticação Bearer) é diferente da API local que você configura nos clientes.

## Publicação e instalação

O **Kitsune Router 1.1.2** foi publicado em 23 de dezembro de 2026 no [GitHub](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) e está disponível no [registro npm](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2). As correções posteriores da branch JavaScript `master` não fazem parte desse pacote. Não houve nova publicação nem implantação dessas correções.

### Instalação

**Já usa o gateway?** Antes de instalar ou iniciar a nova versão, pare o gateway e todos os processos que gravam no banco. Faça um backup privado de **todo** o diretório de dados. Mantenha o caminho absoluto de `DATA_DIR` e os valores em uso de `JWT_SECRET`, `API_KEY_SECRET` e `MACHINE_ID_SALT`. Siga o [guia de migração](../docs/MIGRATION.md) ou o de [atualização pelo código-fonte](../docs/audit/2026-12-22-js-router.md#updating-a-running-source-installation). Não gere novos segredos.

Para instalar e executar o gateway, use **Bun >=1.4.4** (`bun --version`), com o módulo nativo `bun:sqlite`. O npm é o registro de pacotes, não o instalador. Não há mais suporte ao Node.js. Por padrão, o inicializador pode escutar em todas as interfaces. Para restringir o acesso à própria máquina, escolha uma opção:

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1

# Ou instale o pacote globalmente:
bun add -g @bykitsune/router@1.1.2
kitsune-router --host 127.0.0.1
```

O Bun só executa scripts de instalação de pacotes confiáveis. Antes de autorizar o pacote, revise o `postinstall`: ele prepara os dados privados e o componente da bandeja do sistema.

### Instalação nova pelo código-fonte

Esta alternativa inicia o servidor de desenvolvimento da `master` na raiz do repositório (shell POSIX). A instalação usa o `bun.lock` sem alterá-lo. A integração contínua e a compilação da imagem usam Bun 1.4.5. Para produção, consulte o [guia de instalação](../docs/INSTALLATION.md#source-checkout).

O `next dev` não gera os segredos do inicializador. Sem um `JWT_SECRET` aleatório de pelo menos 32 caracteres, o login falha. O exemplo cria os segredos uma única vez no arquivo privado `kitsune-router.source.env`, fora do repositório. Se o arquivo já existir, confira a qual instalação ele pertence antes de continuar. Reutilize-o nas próximas inicializações e não o publique.

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Mantenha os segredos fora do repositório e da compilação.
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
  if (error.code !== "EEXIST") throw error; // Não sobrescreva uma instalação existente.
}
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

## Integração

Acesse `http://127.0.0.1:20128/dashboard`, conecte um provedor autorizado e crie uma **chave do gateway** para o cliente. Não use a chave do provedor no cliente. Antes de liberar acesso remoto, defina um `INITIAL_PASSWORD` forte, exija chaves de API e use HTTPS com autenticação.

**O Google pode suspender ou banir permanentemente uma conta** pelo uso do OAuth do Gemini CLI ou do Antigravity em um gateway de terceiros. Os dois perfis vêm desativados e exigem [aceitação explícita do risco](../docs/audit/2026-12-22-js-router.md#google-oauth-risk).

A URL base do cliente é `http://127.0.0.1:20128/v1`. Consulte `GET /v1/models` com a chave do gateway e use o ID exato de um modelo habilitado ou crie o combo `my-route` do exemplo. O endpoint `/api/health` não comprova acesso ao provedor. Testar um modelo pode gerar cobrança.

O executável é **`kitsune-router`** e o identificador do provedor no cliente é **`kitsunerouter`**. No Codex, incorpore o trecho abaixo a `~/.codex/config.toml` sem substituir as demais configurações:

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://127.0.0.1:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

No ambiente do Codex, atribua a chave emitida a `KITSUNE_ROUTER_API_KEY`. Para o Claude Code, informe a chave em `ANTHROPIC_AUTH_TOKEN` e defina `ANTHROPIC_BASE_URL=http://127.0.0.1:20128` **sem** `/v1`. O próprio cliente acrescenta `/v1/messages`. [Exemplos completos](../docs/INTEGRATIONS.md).

### Operação na `master` após a versão 1.1.2

- **Reservar uma conta:** em **Providers → Edit Connection → Pause routing until**, escolha um horário futuro no fuso do navegador. Limpe o campo para retomar antes do prazo. A pausa só afeta novas requisições. Não cancela as que já foram enviadas nem remove outros limites.
- **Investigar uma falha:** guarde o `x-request-id`. Se o registro de detalhes já estava ativo, procure o ID exato em **Console log** ou **Usage → Details** para conferir as tentativas e o caminho do combo. [Como rastrear uma requisição](../docs/OPERATIONS.md#trace-a-failed-request).
- **Decidir se vale repetir:** uma transmissão pode falhar mesmo após um HTTP 200. Se não souber se o provedor aceitou a geração, confira o histórico e as cobranças antes de reenviar. Não troque de conta para contornar uma restrição de acesso.

## Migração e segurança

Com o gateway antigo e os processos auxiliares parados, a inicialização pode migrar `~/.zenrouter` ou `~/.9router` para `~/.kitsune-router` (diretórios equivalentes em `%APPDATA%` no Windows). A migração verifica uma cópia consistente do SQLite e os arquivos copiados. Os originais são preservados e os dados existentes não são sobrescritos. Um `DATA_DIR` explícito tem prioridade e não é movido.

Inclua `db/data.sqlite`, `secrets.json`, `machine-id`, `auth/` e `mitm/` no backup. Não altere os sais criptográficos nem os certificados raiz confiáveis por causa da mudança de nome. A versão 1.1.2 e a `master` usam o [esquema 8](../docs/MIGRATION.md#schema-8-client-keys-in-usage-records). O histórico de uso mascara as chaves, mas os arquivos privados e backups podem conter credenciais sem criptografia. Novas variáveis usam `KITSUNE_ROUTER_*` e novos cabeçalhos usam `x-kitsune-router-*`. A porta 20128 e `/v1/*` não mudam. Atualize o identificador do cliente para `kitsunerouter` sem depender dos nomes antigos.

**Docker:** a imagem `ghcr.io/bykitsune/kitsune-router` para `linux/amd64` tem publicação independente. Verifique a tag, o digest e sua permissão para baixar a imagem. A publicação no GitHub ou no npm não garante acesso anônimo ao GHCR. Preserve o volume e monte-o no `DATA_DIR` em uso (`/app/data` por padrão ou o caminho absoluto configurado). Se o Linux impedir a verificação dos processos, pare o serviço, faça o backup e mantenha o caminho anterior com `DATA_DIR` explícito ou peça uma revisão com os privilégios necessários. Não ignore a verificação. [Docker](../DOCKER.md) · [Operação](../docs/OPERATIONS.md).

A migração não recalcula os valores já registrados. Antes de aplicar tarifas atuais ao histórico, confira **Usage → Update usage estimates → Preview changes**. Preço desconhecido não é zero. As [comparações opcionais com preços de API](../docs/audit/2026-12-22-price-history.md) do Codex e do Claude Code não são faturas. A compressão depende dos dados; não há garantia de economia fixa, cota ilimitada ou disponibilidade contínua. Respeite as condições e restrições regionais de cada provedor. Não há sincronização automática com a nuvem nem serviço hospedado por padrão.

## Versões anteriores

[GitHub Release v1.1.1](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [@bykitsune/router@1.1.1](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [ghcr.io/bykitsune/kitsune-router:1.1.1](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md#run-111)

### Histórico de novembro de 2026

**A versão 1.0.8** foi publicada no npm, no GitHub Releases e no GHCR canônico. O [registro de publicação](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) documenta a integridade, a procedência e os testes bem-sucedidos de instalação e execução do pacote público. A publicação e a execução da imagem do GHCR foram verificadas com autenticação. A solicitação de acesso anônimo retornou HTTP 401, sem comprovar a configuração de visibilidade. Testes locais não comprovam publicação.

A correção da 1.0.8 preservou as dependências do SQLite e da bandeja do sistema. No [procedimento histórico do npm 11.17](https://github.com/ByKitsune/kitsune-router/blob/v1.0.8/docs/INSTALLATION.md#npm-1117-script-review), a autorização do script da CLI valia apenas para aquela instalação global.

**A versão 1.0.7** foi publicada no npm, no GHCR e no GitHub Releases a partir de `b7f77d07`. As instalações sucessivas do SQLite e da bandeja com `--no-save` removiam dependências uma da outra. Durante o reparo, a inicialização offline observada não respondeu à verificação de integridade em 30 segundos. Isso não comprovou falha definitiva do banco. A tag e os artefatos permanecem imutáveis.

**1.0.2: contêiner privado, acesso anônimo sem confirmação e publicação no npm bloqueada naquela revisão.** Código-fonte imutável `65c8b97d`: 9.041 testes aprovados, 100 ignorados, zero falhas. A execução de recuperação `40485038668` publicou `1.0.2` e `latest` no GHCR. A leitura autenticada confirmou o digest, a procedência e o documento SPDX. A imagem publicada passou no teste independente de inicialização. O pacote continuava **private**: o proprietário selecionou Public sem confirmar e os pedidos de acesso anônimo retornaram HTTP 401. O npm retornou E403 na publicação e HTTP 404 na consulta pública; a troca do token não foi confirmada. Na época, as opções eram o código-fonte ou o acesso privado autorizado ao contêiner. Não houve GitHub Release nem implantação em produção. [Evidências 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md) · [Docker](../DOCKER.md).

As tags são imutáveis. `v1.0.1` em `74583402` passou nas verificações de SSH/CI, mas a verificação do GHCR falhou antes do login e do envio da imagem. Não houve imagem canônica nem GitHub Release. A publicação no npm falhou por motivo não determinado; a consulta pública retornou HTTP 404 em 2026-10-27. `v1.0.0` em `390a6567` não chegou ao npm ou ao GHCR após a falha no teste de migração. [Tentativa 1.0.1](../releases/RELEASE_NOTES_v1.0.1.md) · [Candidata 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md). O relógio de teste e os diagnósticos do npm não alteraram a ordem nem a recusa por falta de comprovação de propriedade em produção. As contagens anteriores não verificam a 1.0.2; o histórico 0.x foi preservado.

## Créditos e licença

Agradecemos aos autores e colaboradores de ZenRouter/9Router, incluindo Joy, e a [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman) e [Ponytail](https://github.com/DietrichGebert/ponytail). Avisos de copyright e procedência histórica são preservados. MIT: [LICENSE](../LICENSE).
