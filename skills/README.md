# Kitsune Router — Agent Skills

Nine task-focused guides for connecting an AI agent to **your existing Kitsune Router installation**. Start with the entry skill, discover the routes configured on that gateway, then load only the capability needed for the user's request.

Reading a skill does not connect an account, grant provider entitlement, publish software or authorize paid inference. Examples use discovered routes rather than promising that a particular model or free tier is available.

## Skill catalog

| Guide | Use it for | Stable raw URL |
|---|---|---|
| **Entry / setup** | URL, secure gateway authentication, health, discovery and shared error policy | https://raw.githubusercontent.com/ByKitsune/kitsune-router/refs/heads/master/skills/kitsune-router/SKILL.md |
| Chat / code | OpenAI/Anthropic JSON and SSE, tools, completion and cancellation | https://raw.githubusercontent.com/ByKitsune/kitsune-router/refs/heads/master/skills/kitsune-router-chat/SKILL.md |
| Images | Generation or edits, reference-image limits and verified image output | https://raw.githubusercontent.com/ByKitsune/kitsune-router/refs/heads/master/skills/kitsune-router-image/SKILL.md |
| Video | Account-scoped asynchronous jobs and bounded polling | https://raw.githubusercontent.com/ByKitsune/kitsune-router/refs/heads/master/skills/kitsune-router-video/SKILL.md |
| Text to speech | Voice/model controls and safe binary audio output | https://raw.githubusercontent.com/ByKitsune/kitsune-router/refs/heads/master/skills/kitsune-router-tts/SKILL.md |
| Speech to text | Audio uploads, supported formats and transcription results | https://raw.githubusercontent.com/ByKitsune/kitsune-router/refs/heads/master/skills/kitsune-router-stt/SKILL.md |
| Embeddings | Batching, dimensions, input ordering and vector-index compatibility | https://raw.githubusercontent.com/ByKitsune/kitsune-router/refs/heads/master/skills/kitsune-router-embeddings/SKILL.md |
| Web search | Configured web/X routes, citations, pagination and retrieval limits | https://raw.githubusercontent.com/ByKitsune/kitsune-router/refs/heads/master/skills/kitsune-router-web-search/SKILL.md |
| Web fetch | Public URL extraction, provider selectors and normalized content | https://raw.githubusercontent.com/ByKitsune/kitsune-router/refs/heads/master/skills/kitsune-router-web-fetch/SKILL.md |

The dashboard at `/dashboard/skills` exposes the same nine guides and copyable links. The raw URLs track the JavaScript `master` branch, including changes **after** the [1.1.2 release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2). A link to these guides does not update your running gateway. Check the deployed revision before relying on newer routes such as `/v1/images/edits`. For audited automation, pin the entry and capability guides to the same reviewed commit.

## Use with an agent

Give your agent the entry link and the actual task:

```text
Read this guide, discover the models configured on my gateway, and use the relevant capability only for my request:
https://raw.githubusercontent.com/ByKitsune/kitsune-router/refs/heads/master/skills/kitsune-router/SKILL.md
```

Provide `KITSUNE_ROUTER_URL` through the environment (default loopback origin: `http://127.0.0.1:20128`, **without `/v1`**). The examples append their own paths. An OpenAI-compatible coding client instead commonly takes `http://127.0.0.1:20128/v1` as its base URL and `kitsunerouter` as its custom provider identifier. Neither that identifier nor the `kitsune-router` executable is an API key.

If API-key enforcement is enabled, securely bind `KITSUNE_ROUTER_KEY` before discovery and inference. This is a gateway key, not your dashboard password or upstream provider key. Do not paste secret values into prompts or saved examples. A local gateway may still send the task to a remote provider. Authorize the destination as well as the operation before sending documents, prompts or media.

Use HTTPS for a remote gateway. A local `/api/health` success confirms gateway/database readiness, not live-provider availability. Discover the requested service with the same gateway and key the agent will use. For example, `/v1/models/web` lists both `webSearch` and `webFetch`: choose by `kind`, then use the exact `id`. Do not reuse another installation's catalog or infer access from a display name.

Set a deadline and a cost or request budget for the task. One client call can involve multiple accounts or combo members. A timeout, partial stream or missing receipt does not prove that the provider stopped or waived charges. Preserve the request ID if present; resume an accepted video job by its **job ID**, not by submitting another POST.

## Maintaining these guides

Treat the current handlers, adapters and discovery metadata as the contract:

- HTTP surface: `src/app/api/v1/` and `src/sse/handlers/`.
- Provider normalization/transport: `open-sse/handlers/` and its adapters.
- Discovery/catalog metadata: `src/app/api/v1/models/`.
- Dashboard catalog and stable guide IDs: `src/shared/constants/skills.js`.

Check requests against those sources before documenting a new parameter or response wrapper. Keep each capability self-contained, authenticate discovery, quote shell URLs, build JSON with a serializer, preserve null/unknown values, bound batches and polling, and never claim live tests that were not run. Keep examples aligned with the public handler, not just the provider adapter: the current web-fetch handler accepts the advertised `provider/fetch` ID, the provider alias or an exact fetch-combo ID, and returns the result directly.

Run the local documentation contract suite after changes:

```bash
bun install --frozen-lockfile
bun install --cwd=tests --frozen-lockfile
bun run test tests/unit/agent-skills-contract.test.js
```

These checks validate guide/catalog links, executable example syntax and selected handler contracts without making paid provider calls. They do not certify upstream compatibility.

Source: https://github.com/ByKitsune/kitsune-router · Maintainer: https://bykitsune.com/
