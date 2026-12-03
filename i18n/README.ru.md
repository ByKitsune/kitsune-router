# Kitsune Router

**Your models. Your routes.**

Локальный AI-шлюз с нейтральным отношением к провайдерам; поддержка и спонсорство — [ByKitsune](https://bykitsune.com). Вы выбираете модели, аккаунты и порядок переключения. Аккаунт ByKitsune и покупка облачного API не требуются. Запросы всё равно уходят настроенным провайдерам: local-first не означает офлайн-инференс.

[English](../README.md) · [Репозиторий](https://github.com/ByKitsune/kitsune-router) · [Изменения](../CHANGELOG.md) · [Миграция](../docs/MIGRATION.md)

## Официальный провайдер ByKitsune

ByKitsune выделен как основной официальный провайдер. В **Providers** выберите **Connect ByKitsune**, добавьте ключ из [панели ключей ByKitsune](https://bykitsune.com/dashboard?tab=keys), затем выберите **Fetch Models**. Базовый URL API — `https://api.bykitsune.com/v1`, авторизация — Bearer; используйте маршруты `bykitsune/<model-id>` из полученного каталога. Аккаунты и порядок маршрутизации по-прежнему выбираете вы.

Эта интеграция относится к текущему исходному коду.

## Статус и установка

**Kitsune Router 1.1.0**. Перед установкой проверьте тег релиза, версию пакета npm и тег образа контейнера. [GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [ghcr.io/bykitsune/kitsune-router:1.1.0](https://github.com/orgs/ByKitsune/packages/container/package/kitsune-router)

### История выпусков за ноябрь 2026 года

**Версия 1.0.8 опубликована в npm, GitHub Release и каноническом GHCR.** [Запись публикации](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) содержит проверку целостности, происхождения и успешной установки/работы публичного пакета. Публикация и runtime GHCR проверены с авторизацией; анонимный pull grant вернул HTTP 401, что не устанавливает настройку видимости пакета.

Этот патч сохраняет runtime-зависимости SQLite/tray. Для npm 11.17 проверьте точный lifecycle CLI по [руководству установки](../docs/INSTALLATION.md#npm-1117-script-review); разовое разрешение относится только к глобальной установке этой версии.

**История 1.0.7:** npm, GHCR и GitHub Release опубликованы из `b7f77d07`, но последовательные установки SQLite/tray с `--no-save` удаляют зависимости друг друга. Наблюдавшийся офлайн-запуск не достиг health за 30 секунд во время восстановления runtime; окончательный отказ БД не доказан. Тег и опубликованные файлы остаются неизменными; см. запись выше.

**История распространения 1.0.2 (результаты чтения на тот момент):**

**Контейнер 1.0.2 опубликован приватно; анонимный pull ожидается, npm заблокирован.** Неизменяемый исходник `65c8b97d`: 9 041 пройден, 100 пропущены, ноль ошибок. Recovery `40485038668` опубликовал GHCR `1.0.2`/`latest`; независимые авторизованные чтения digest/provenance/SPDX и smoke опубликованного образа успешны. При последней проверке пакет **private**: владелец выбрал Public, но завершение не подтвердил; анонимный grant HTTP 401. npm остаётся E403/публичное чтение HTTP 404, замена token не подтверждена. npm-команды — только после принятой публикации npm; пока используйте исходник либо разрешённый доступ к приватному контейнеру. GitHub Release и production-развёртывания нет. [Доказательства 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md) · [Docker](../DOCKER.md).

Теги неизменяемы: `v1.0.1` на `74583402` прошёл SSH/CI, но проверка GHCR упала до login/push, канонический образ не опубликован. npm publish завершился ошибкой с пока неизвестной причиной; публичное чтение дало HTTP 404 2026-10-27, GitHub Release не создан. `v1.0.0` на `390a6567` не публиковал npm/GHCR после сбоя теста миграции. [Попытка 1.0.1](../releases/RELEASE_NOTES_v1.0.1.md) · [Кандидат 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md). Тестовые часы и диагностика npm не меняют производственную сортировку и fail-closed проверку владения. Старые результаты не проверяют 1.0.2; история 0.x сохранена.

### Установка

Требуется **Node.js >=22.19.0**. Только после публикации:

```bash
npm install -g @bykitsune/router@1.1.0
kitsune-router
# Или: npx @bykitsune/router@1.1.0
```

Из подтверждённого основного репозитория или имеющегося checkout, в корне без подкаталога `app/`:

Только для **новой** установки один раз создайте секрет в закрытом `kitsune-router.source.env` (POSIX shell/Bun). `next dev` не запускает генератор launcher; без случайного `JWT_SECRET` не короче 32 символов вход не работает. При миграции сохраните действующие `JWT_SECRET`, `API_KEY_SECRET`, `MACHINE_ID_SALT` и абсолютный `DATA_DIR`. Проверьте файл; заменяйте примерные значения только в новой установке, не публикуйте и не коммитьте `kitsune-router.source.env`.

Используйте Bun для разработки и запуска из исходного кода в production. [Установка из исходного кода с Bun](../docs/INSTALLATION.md#source-checkout)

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

До открытия доступа задайте надёжный `INITIAL_PASSWORD`. Откройте `http://localhost:20128/dashboard`, подключите разрешённого провайдера и создайте/скопируйте ключ шлюза. Базовый URL клиента: `http://localhost:20128/v1`. Выбирайте модель из реального списка; `/api/health` не подтверждает доступ к upstream.

## Интеграция

Исполняемая команда — **`kitsune-router`**, ключ провайдера — **`kitsunerouter`**. Codex использует `~/.codex/config.toml`:

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://localhost:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

Сначала создайте пример combo `my-route`. Переменная содержит выданный ключ, а не создаёт его. Для Claude Code задайте `ANTHROPIC_BASE_URL=http://localhost:20128`: клиент добавляет `/v1/messages`. Проверяйте пресеты и сохраняйте остальные настройки. [Полные примеры](../docs/INTEGRATIONS.md).

## Миграция и безопасность

Остановите старый шлюз и вспомогательные процессы, сохраните **весь** закрытый каталог данных. При запуске возможна проверенная миграция `~/.zenrouter` или `~/.9router` в `~/.kitsune-router` (аналоги в `%APPDATA%` для Windows) с согласованным SQLite-снимком и проверкой файлов. Исходники сохраняются, существующая цель не перезаписывается. Явный `DATA_DIR` имеет приоритет и не переносится.

Сохраните `db/data.sqlite`, `secrets.json`, `machine-id`, `auth/`, `mitm/`. Не меняйте криптографические соли и доверенные корневые сертификаты ради переименования. Шифрование всех ключей при хранении не гарантируется. Новые настройки: `KITSUNE_ROUTER_*`; заголовки: `x-kitsune-router-*`; провайдер: `kitsunerouter`. `/v1/*` и порт 20128 остаются; псевдонимы старой команды/ключа не обязательны.

Docker сохраняет том/mount по эффективному `DATA_DIR`: `/app/data` по умолчанию либо поддерживаемый свой абсолютный путь; только linux/amd64. В ограниченном Linux остановите/сохраните источник и используйте явный `DATA_DIR` без переноса либо запросите привилегированную проверку; не игнорируйте permission errors. Проверьте образ, зеркало необязательно. [Установка](../docs/INSTALLATION.md) · [Docker](../DOCKER.md) · [Эксплуатация](../docs/OPERATIONS.md).

Сжатие зависит от нагрузки: нет гарантированного процента экономии, безлимитной квоты или непрерывной работы. Оценки — не счета; неизвестная цена не равна нулю. Права аккаунта, регионы и условия провайдера сохраняют силу. Готового облачного сервиса Kitsune нет; старая синхронизация удалена. Проверки исходного кода и локальных артефактов не доказывают публикацию в registry. [Свидетельства 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md).

## Благодарности и лицензия

Спасибо авторам и участникам ZenRouter/9Router, включая Joy, а также [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman), [Ponytail](https://github.com/DietrichGebert/ponytail). Авторские уведомления и историческое происхождение сохраняются. MIT: [LICENSE](../LICENSE).
