import { validToken } from "../tokenRefresh/grant.js";
import { quotaAmount, quotaSignal, readQuotaSnapshot } from "./observation.js";

const BALANCE_URL = "https://api.deepseek.com/user/balance";

export async function getDeepseekUsage(apiKey, proxyOptions = null, { signal: callerSignal } = {}) {
  const key = typeof apiKey === "string" && apiKey.trim();
  if (!validToken(key)) return { message: "DeepSeek API key not available. Add a key to view usage." };
  const unavailable = { message: "Unable to fetch DeepSeek balance." };
  try {
    const { status, data } = await readQuotaSnapshot(BALANCE_URL, {
      Authorization: `Bearer ${key}`, Accept: "application/json",
    }, proxyOptions, quotaSignal(callerSignal));
    if (status === 401 || status === 403) return { plan: "DeepSeek", message: "DeepSeek authentication failed. Check the API key." };
    if (!data) return unavailable;

    // total_balance is a remaining sum, not an allowance, a spend counter,
    // or evidence that the account is entitled to use any particular model.
    const quotas = {};
    for (const item of Array.isArray(data.balance_infos) ? data.balance_infos : []) {
      if (typeof item?.currency !== "string" || !/^[a-z]{3}$/i.test(item.currency)) continue;
      const currency = item.currency.toUpperCase();
      const balance = quotaAmount(item.total_balance ?? item.totalBalance);
      if (balance === null) continue;
      const name = `Balance (${currency})`;
      if (quotas[name] && quotas[name].balance !== balance) return unavailable;
      quotas[name] = { balance, currency, unit: currency, isCreditBalance: true };
    }
    const plan = (data.is_available ?? data.isAvailable) === false ? "DeepSeek (Unavailable)" : "DeepSeek";
    return Object.keys(quotas).length ? { plan, quotas } : { plan, message: "DeepSeek returned no balance data." };
  } catch {
    callerSignal?.throwIfAborted();
    return unavailable;
  }
}
