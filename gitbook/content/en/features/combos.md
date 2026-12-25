# Combos and Fallback

A combo is a named route containing models you select. It lets clients use one stable name while the gateway applies the configured selection/fallback strategy. It does not create provider accounts, grants or extra quota.

## Create a route

1. Connect permitted upstreams and inspect currently enabled models.
2. Open **Combos & adapters** and create a distinct chat route, for example `my-route`.
3. Add exact model IDs and choose the strategy and order. Review tool, media and privacy requirements for every possible destination.
4. Save, then send this body to `POST /v1/chat/completions` with your gateway key or set `my-route` as your client's model.

```json
{
  "model": "my-route",
  "messages": [{ "role": "user", "content": "Hello" }],
  "stream": true
}
```

Create the combo first. Avoid cycles when nesting routes: a member's context size or tool support does not carry over to the others. A combo can appear in `/v1/models` even if none of its members currently has an eligible account.

## Follow a fallback

Ordered fallback tries eligible members in sequence. A Fusion panel can start several paid model calls for one request. Set **Routing Strategy → Chat attempt limits** for the appropriate provider or combo; a tighter parent rule applies to nested members too. An attempt window doesn't cancel work already in progress.

The response's `model` can still say `my-route`. On post-1.1.2 source, use the [request ID](/en/troubleshooting/) in **Usage → Request details** to inspect recorded attempts and the nested combo path.

## Skip a token saver for a route

On post-1.1.2 source, open **Token saver → Combo exclusions**, name a rule, select the chat combos and the savers to skip, then choose **Save rule**. For example, skip compression for a code-review combo while keeping it elsewhere. Rules follow combo IDs across renames and apply through nested routes. They never enable a saver that is off globally. Review which external services may receive content before enabling them.

## Choose deliberately

No provider category or sponsor has a mandatory position. A lower-priced model may not support the same media, structured output or tools. Unknown cost/limits stay unknown. The gateway may reject an unsupported request rather than remove its intent. Fallback is bounded and does not promise uninterrupted service or a monetary spending cap.

Use [smart routing](/en/features/smart-routing/) and [quota/cost tracking](/en/features/quota-tracking/) to understand errors and incurred usage. Migration preserves saved combos; do not recreate a blank database to rename the product. Read [migration](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).
