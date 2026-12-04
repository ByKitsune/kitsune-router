// Both regional SDK catalogs publish M4, M3.1 Flash, and M3. Keep older IDs
// resolvable for explicit declarations and saved configurations.
export const MINIMAX_TEXT_MODELS = [
  { id: "MiniMax-M4", name: "MiniMax M4" },
  { id: "MiniMax-M3", name: "MiniMax M3" },
  { id: "MiniMax-M3.1-Flash", name: "MiniMax M3.1 Flash" },
  ...["M2.7", "M2.7-highspeed", "M2.5", "M2.5-highspeed", "M2.1", "M2.1-highspeed", "M2"].map(version => ({
    id: "MiniMax-" + version,
    name: "MiniMax " + version.replace("-highspeed", " Highspeed"),
    deprecated: true,
    deprecationNotice: "Legacy ID omitted from MiniMax's current supported text models. Use MiniMax-M4, MiniMax-M3.1-Flash or MiniMax-M3.",
  })),
];
