# Claude API and Claude Code review, 22 December 2026

> For current Claude Code access and tool handling, see [authorization decisions](../OPERATIONS.md#provider-access-decisions) and [translation regressions](2026-12-28-upstream-reconciliation.md#translation-and-tools). This model review does not establish subscription access.

This review covers 18 public Claude API identifiers, including two aliases, and three verification-only Mythos identifiers. We compared the [Python SDK model list](https://github.com/anthropics/anthropic-sdk-python/blob/2cadad6b88c0abbf225e30b9ae880b1cdb776515/src/anthropic/types/model_param.py#L8-L31) with the [models overview](https://platform.claude.com/docs/en/about-claude/models/overview.md), individual model cards and [API release notes](https://platform.claude.com/docs/en/release-notes/overview.md). No account, paid call, subscription debit or invoice was checked.

## Published rates

All amounts are USD per million tokens from [Anthropic's pricing table](https://platform.claude.com/docs/en/about-claude/pricing.md), captured at 2026-12-22T16:49:17Z. The table covers standard synchronous Messages requests.

| Models | Input | Output | Cache read | 5m write | 1h write |
| --- | ---: | ---: | ---: | ---: | ---: |
| Opus 5.6, 5.5 | 4 | 20 | 0.20 | 5 | 8 |
| Sonnet 5.6, 5.5 | 2 | 10 | 0.10 | 2.5 | 4 |
| Haiku 5.5 up to 100,000 input tokens | 0.10 | 0.50 | 0.01 | 0.125 | 0.20 |
| Haiku 5.5 over 100,000 input tokens | 0.50 | 2.50 | 0.05 | 0.625 | 1 |
| Fable 5.2, Mythos 5.2 | 8 | 40 | 0.20 | 10 | 16 |
| Fable 5.1, Mythos 5.1 | 10 | 50 | 0.25 | 12.5 | 20 |
| Fable 5, Mythos 5 | 10 | 50 | 1 | 12.5 | 20 |
| Opus 5, 4.8, 4.7, 4.6, 4.5 | 5 | 25 | 0.50 | 6.25 | 10 |
| Sonnet 5 | 2 | 10 | 0.20 | 2.5 | 4 |
| Sonnet 4.6 | 3 | 15 | 0.30 | 3.75 | 6 |
| Haiku 4.5 | 1 | 5 | 0.10 | 1.25 | 2 |

- [Haiku 5.5](https://platform.claude.com/docs/en/models/haiku-5-5/overview.md) counts all prompt tokens including cache reads and writes toward the threshold. The higher rate applies to the entire request. The synchronous output ceiling is 128,000 and the total context window is 1M. The independently available input size remains unknown.
- [Sonnet 5.5 cache reads](https://platform.claude.com/docs/en/release-notes/overview.md#october-7-2026) cost $0.20 per million tokens from September 28 until October 7, 2026. Requests from October 7 onward use $0.10.
- [Fast mode](https://platform.claude.com/docs/en/build-with-claude/fast-mode.md) prices follow delivered speed. Fable and Mythos 5.2 cost $16 input and $80 output per million in Fast mode. Opus 5.6 Fast is listed for the two Google Cloud platforms only. The router leaves that tier off native Anthropic Messages.
- A model's first possible API price uses its model card's release day at 00:00 UTC. This approximates the day, without claiming the exact launch hour or the date a particular organization first had access. [Fable 5.2](https://platform.claude.com/docs/en/models/fable-5-2/overview.md) and [Mythos 5.2](https://platform.claude.com/docs/en/models/mythos-5-2/overview.md) both launched November 9. [Opus 4.5 retires](https://platform.claude.com/docs/en/about-claude/model-deprecations.md#2026-11-23-claude-opus-45-model) January 22, 2027. Its alias and snapshot expire together for API pricing.

## Route behavior

The new Claude Code selectors are `claude-haiku-5-5` and the `claude-haiku-4-5` alias. [Claude Code 2.1.293](https://github.com/anthropics/claude-code/blob/efbf289785ba5cb8c5fbfd199d41d5cab0948f4a/CHANGELOG.md#L5622-L5624) added Haiku 5.5. [Claude Code model configuration](https://code.claude.com/docs/en/model-config.md) specifies a medium default effort and requires thinking on this route. Direct API callers can disable it. [Claude Code 2.1.354](https://github.com/anthropics/claude-code/blob/efbf289785ba5cb8c5fbfd199d41d5cab0948f4a/CHANGELOG.md#L7-L21) added Opus and Sonnet 5.6. Both selectors were already registered. Existing router defaults remain unchanged given account restrictions and Opus 5.6 retention requirements.

Mythos 5.2 now has the same reviewed native tariff as Fable 5.2. Like Mythos 5 and 5.1, it requires a verified organization. The API key's live models response or an explicitly configured model can surface it. Public defaults and Claude Code omit all three.

The optional Claude Code comparison quotes the exact matching public API model. It cannot establish a subscription debit. The helper checks the release window and rejects undocumented dated variants, other providers, ambiguous family aliases and invalid timestamps. A plan-only Fable 5.2 row can receive a USD comparison while its account charge stays unknown.

## Reproduction

Run `tests/unit/claude-pricing-december.test.js` with the repository test runner. It covers all 21 native identifiers, route restrictions, cache tiers, date boundaries and price isolation. SHA-256 digests of the downloaded Markdown follow.

| Source | SHA-256 |
| --- | --- |
| API release notes | `edd1b6c0e94fcd35f3132f0f3e03f4e4b1578de65821eec1344576fc46cb6288` |
| Pricing | `04f664dbf11c8bcafb8317f951666f3b4d736c542b754cb82b47c92933d7d5c2` |
| Model overview | `1eb4d520c2aee253ca3a435bf01e12d55302697659980238385c2e110e6e439b` |
| Deprecations | `4a5b122a9ea5b3587fa1dd1af34bdeb5ef9741c3aa0aaa10249f3fd7bfcd53b3` |
| Claude Code model configuration | `98edd75bbee36199df565ef3368bd9ff7a6fff6c1e658252e2d61026a74ee6c3` |
