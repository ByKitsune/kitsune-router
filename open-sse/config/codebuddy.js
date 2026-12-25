export const CODEBUDDY_CN = "codebuddy-cn";
export const CODEBUDDY_INTL = "codebuddy-intl";
export const isCodeBuddy = provider => provider === CODEBUDDY_CN || provider === CODEBUDDY_INTL;
export const isCodeBuddyChannelDenial = code => code === 11128 || code === "11128";
export const isCodeBuddyRateLimit = code => code === 6004 || code === "6004";
export const CODEBUDDY_DEFAULT_SYSTEM = "You are a helpful assistant.";
